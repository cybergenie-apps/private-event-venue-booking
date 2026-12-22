import Stripe from "stripe";
import type { AppRecord, Charge, PaymentPurpose, Profile } from "./model";
import { admin, appOrigin, first, integrationsMode, must } from "./database";
import { allowedPayments } from "./payment-rules";
import { assertCustomerRecord, assertManager, assertReader, entityFor, recordById } from "./records";
import { AppError,uuid } from "./validation";
import { portalRecord,tokenHash } from "./intake";

function stripeClient() {
  const key = integrationsMode() === "demo" ? "sk_test_local" : process.env.STRIPE_SECRET_KEY;
  if (!key) throw new AppError("Stripe is not connected. See the deployment guide.",503,"PAYMENTS_DISABLED");
  return new Stripe(key,{timeout:12000,maxNetworkRetries:1});
}

function webhookSecret() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new AppError("The Stripe webhook secret is missing.",503,"CONFIG");
  return secret;
}

function identifier(input: string | {id:string} | null | undefined) {
  return typeof input === "string" ? input : input?.id ?? null;
}

async function authorizedRecord(id: string | undefined, token: string | undefined, profile: Profile | undefined) {
  const db = admin();
  if (token) return portalRecord(db,token);
  if (!id || !profile) throw new AppError("Open a customer link or sign in.",401);
  const target = await recordById(db,id);
  assertReader(profile,target);
  await assertCustomerRecord(db,profile,target);
  if (profile.role === "vendor") throw new AppError("Vendors cannot collect payments.",403);
  return target;
}

export async function beginCheckout(
  input: {id?:string;token?:string;purpose:PaymentPurpose},
  profile?: Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  const mode = integrationsMode();
  if (mode === "disabled") throw new AppError("Online payments are off for this installation.",503,"PAYMENTS_DISABLED");
  const rule = allowedPayments(entityFor(row.kind),row).find(({purpose}) => purpose === input.purpose);
  if (!rule) throw new AppError("This charge is no longer available.",409,"PAYMENT");
  const cadence = rule.period && row.data[rule.period];
  const period = cadence === "month" || cadence === "year" ? cadence : null;
  const db = admin();
  const stripe = stripeClient();
  if (mode !== "demo") webhookSecret();
  const charge = first(must(await db.rpc(input.token ? "app_begin_guest_payment" : "app_begin_payment",{
    ...(input.token ? {p_token:tokenHash(input.token)} : {}),
    p_record:row.id,p_version:row.version,p_purpose:rule.purpose,p_amount:rule.amount,
    p_period:period,p_target:rule.target ?? null,
  })) as Charge | Charge[]);
  if (mode === "demo") return {payment:charge.id,amount:charge.amount,mode:"demo" as const,url:null};
  if (charge.checkout_url) return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:charge.checkout_url};
  const returnTo = appOrigin() + (input.token ? "/portal/" + input.token : "/workspace?record=" + row.id);
  const chargeMetadata = {payment_id:charge.id,record_id:row.id};
  const session = await stripe.checkout.sessions.create({
    mode:period ? "subscription" : "payment",
    success_url:returnTo,
    cancel_url:returnTo,
    metadata:chargeMetadata,
    client_reference_id:row.id,
    ...(period ? {subscription_data:{metadata:chargeMetadata}} : {
      payment_intent_data:{metadata:chargeMetadata},
    }),
    line_items:[{quantity:1,price_data:{
      currency:"usd",unit_amount:charge.amount,product_data:{name:row.title},
      ...(period ? {recurring:{interval:period}} : {}),
    }}],
  },{idempotencyKey:"cybergenie-checkout-" + charge.id}).catch(() => {
    throw new AppError("Stripe could not start checkout. Try again shortly.",502,"PROVIDER");
  });
  if (!session.url) throw new AppError("Stripe returned no checkout link.",502,"PROVIDER");
  const attached=must(await db.from("app_payments").update({provider_checkout:session.id,checkout_url:session.url})
    .eq("id",charge.id).or("provider_checkout.is.null,provider_checkout.eq."+session.id).select("id").maybeSingle());
  if (!attached) throw new AppError("An earlier checkout needs reconciliation. Contact the venue.",409,"PAYMENT");
  return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:session.url};
}

type PaymentEvent = {
  payment: string|null;
  category: string;
  amount: number;
  currency: string;
  checkout: string | null;
  intent: string | null;
  subscription: string | null;
  timestamp: number;
};

async function applyPaymentEvent(id: string, payload: PaymentEvent, guestToken?:string) {
  const db = admin();
  return must(await db.rpc(guestToken ? "app_guest_demo_payment" : "app_apply_payment",{
    ...(guestToken ? {p_token:tokenHash(guestToken)} : {}),
    p_event_id:id,p_payment:payload.payment,p_category:payload.category,p_amount:payload.amount,
    p_currency:payload.currency,p_checkout:payload.checkout,p_intent:payload.intent,p_subscription:payload.subscription,p_occurred_at:payload.timestamp,
  })) as string;
}

export async function handleStripeWebhook(raw: string, signature: string, guestToken?:string) {
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(raw,signature,webhookSecret());
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Invalid Stripe signature.",400,"SIGNATURE");
  }
  const empty: Omit<PaymentEvent,"payment"|"category"> = {
    amount:0,currency:"usd",checkout:null,intent:null,subscription:null,timestamp:event.created ?? 0,
  };
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded" ||
    event.type === "checkout.session.expired") {
    const session = event.data.object;
    const payment = session.metadata?.payment_id;
    if (!payment || (event.type !== "checkout.session.expired" && session.payment_status !== "paid")) return "ignored";
    return applyPaymentEvent(event.id,{
      payment,category:event.type === "checkout.session.expired" ? "expired" : "paid",
      amount:session.amount_total ?? 0,currency:session.currency ?? "",checkout:session.id,
      intent:identifier(session.payment_intent),subscription:identifier(session.subscription),timestamp:event.created ?? 0,
    },guestToken);
  }
  if (event.type === "charge.refunded") {
    const charge = event.data.object;
    const intent = identifier(charge.payment_intent);
    if (!intent) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment:null,category:"refund",amount:charge.amount_refunded,
      currency:charge.currency,intent});
  }
  if (["refund.created","refund.updated","refund.failed"].includes(event.type)) {
    const refund=event.data.object as Stripe.Refund;
    const operation=refund.metadata?.refund_request;
    const intent=identifier(refund.payment_intent);
    if (!operation || !uuid.safeParse(operation).success || !intent) return "ignored";
    return must(await admin().rpc("app_record_refund_result",{p_key:operation,p_provider:refund.id,p_intent:intent,
      p_amount:refund.amount,p_status:refund.status??"pending"}));
  }
  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const invoice = event.data.object;
    const details = invoice.parent?.subscription_details;
    if (!details || invoice.billing_reason !== "subscription_cycle") return "ignored";
    const subscription = identifier(details.subscription);
    const payment = details.metadata?.payment_id;
    if (!payment || !subscription) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment,subscription,
      category:event.type === "invoice.paid" ? "renewal" : "renewal_failed",
      amount:invoice.amount_paid,currency:invoice.currency});
  }
  if (event.type === "customer.subscription.deleted") {
    const sub = event.data.object;
    if (!sub.metadata.payment_id) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment:sub.metadata.payment_id,category:"subscription_ended",subscription:sub.id});
  }
  return "ignored";
}

export async function completeDemoPayment(input: {payment:string;id?:string;token?:string},profile?:Profile) {
  if (integrationsMode() !== "demo") throw new AppError("This action is available in the local demo.",404);
  const row = await authorizedRecord(input.id,input.token,profile);
  const db = admin();
  const payment = first(must(await db.from("app_payments").select("*").eq("id",input.payment)
    .eq("record_id",row.id).maybeSingle()) as Charge|null);
  const raw = JSON.stringify({
    id:"evt_demo_"+payment.id,type:"checkout.session.completed",created:Math.floor(Date.now()/1000),
    data:{object:{id:"cs_test_"+payment.id,amount_total:payment.amount,currency:"usd",payment_status:"paid",
      payment_intent:"pi_test_"+payment.id,subscription:payment.period ? "sub_test_"+payment.id : null,
      metadata:{payment_id:payment.id}}},
  });
  const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
  return {result:await handleStripeWebhook(raw,signature,input.token)};
}

type RefundRequest={id:string;amount:number;base_refunded:number;provider_intent:string;needs_lookup:boolean;status:"pending"|"requested"|"settled"|"failed"};
export async function refundPayment(record:AppRecord,paymentId:string,requestId:string,requested:number|undefined,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  const mode=integrationsMode();
  if (mode==="disabled") throw new AppError("Payments are disabled.",503);
  const db=admin();
  const operation=first(must(await db.rpc("app_prepare_refund",{
    p_actor:profile.id,p_record:record.id,p_payment:paymentId,p_key:requestId,p_requested:requested??null,
  })) as RefundRequest|RefundRequest[]);
  if (operation.status!=="pending") {
    if (operation.needs_lookup && operation.status==="requested") throw new AppError("This refund needs provider reconciliation.",409,"PAYMENT");
    return {status:operation.status};
  }
  const report=async(provider:string,status:string)=>{
    const result=must(await db.rpc("app_record_refund_result",{p_key:operation.id,p_provider:provider,
      p_intent:operation.provider_intent,p_amount:operation.amount,p_status:status}));
    if (result==="unmatched") throw new AppError("The refund needs reconciliation.",409,"PAYMENT");
    return {status:result};
  };
  if (mode==="demo") {
    const eventId="evt_refund_"+operation.id;
    if (operation.needs_lookup) {
      const past=must(await db.from("app_provider_events").select("id").eq("provider","stripe").eq("id",eventId).maybeSingle());
      if (!past) throw new AppError("The refund needs reconciliation.",409,"PAYMENT");
    } else {
      const raw=JSON.stringify({id:eventId,type:"charge.refunded",
        data:{object:{amount_refunded:operation.base_refunded+operation.amount,currency:"usd",payment_intent:operation.provider_intent}}});
      const signature=stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
      await handleStripeWebhook(raw,signature);
    }
    return report("re_demo_"+operation.id,"succeeded");
  }
  const stripe=stripeClient();
  if (operation.needs_lookup) {
    const refunds=await stripe.refunds.list({payment_intent:operation.provider_intent,limit:100}).catch(()=>{
      throw new AppError("Stripe could not confirm the previous refund. Retry the status check.",502,"PROVIDER");
    });
    const prior=refunds.data.find(refund=>refund.metadata?.refund_request===operation.id && refund.amount===operation.amount);
    if (!prior) throw new AppError("The earlier refund needs provider reconciliation. Contact the venue manager.",409,"PAYMENT");
    return report(prior.id,prior.status??"pending");
  }
  const refund=await stripe.refunds.create({payment_intent:operation.provider_intent,amount:operation.amount,
    metadata:{refund_request:operation.id}},{idempotencyKey:"cybergenie-refund-"+operation.id}).catch(()=>{
    throw new AppError("Stripe could not confirm the refund. Retry this same request.",502,"PROVIDER");
  });
  return report(refund.id,refund.status??"pending");
}

export async function acknowledgeRefund(record:AppRecord,payment:string,request:string,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  must(await admin().rpc("app_ack_refund",{p_actor:profile.id,p_record:record.id,p_payment:payment,p_key:request}));
  return {status:"acknowledged"};
}


export async function manageSubscription(
  input:{id?:string;token?:string;command:"portal"|"pause"|"resume"|"cancel"},
  profile?:Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  if (row.kind !== "pass") throw new AppError("Select a membership.");
  if (input.command !== "portal") {
    if (!profile) throw new AppError("Staff can manage this subscription.",403);
    assertManager(profile);
  }
  const db = admin();
  const charge = first(must(await db.from("app_payments").select("*").eq("record_id",row.id)
    .not("provider_subscription","is",null).eq("status","paid")
    .order("created_at",{ascending:false}).limit(1).maybeSingle()) as Charge|null);
  const providerId = charge.provider_subscription!;
  const mode = integrationsMode();
  if (mode !== "live" && mode !== "demo") throw new AppError("Payments are disabled.",503);
  const next = {pause:"paused",resume:"active",cancel:"ended",portal:row.status}[input.command];
  if (input.command === "portal") {
    if (mode === "demo") return {status:"demo",url:null};
    const stripe = stripeClient();
    const sub = await stripe.subscriptions.retrieve(providerId);
    const customer = identifier(sub.customer);
    if (!customer) throw new AppError("The subscription has no Stripe customer.",502);
    const portal = await stripe.billingPortal.sessions.create({customer,
      return_url:appOrigin() + (input.token ? "/portal/"+input.token : "/workspace?record="+row.id)});
    return {status:"opened",url:portal.url};
  }
  if (row.status === "ended" || input.command === "pause" && row.status !== "active" ||
    input.command === "resume" && row.status !== "paused") throw new AppError("This action is unavailable in the current status.",409);
  if (mode === "live") {
    const stripe = stripeClient();
    if (input.command === "cancel") {
      await stripe.subscriptions.cancel(providerId);
    } else {
      await stripe.subscriptions.update(providerId,{pause_collection:input.command === "pause" ? {behavior:"void"} : ""},{
        idempotencyKey:"membership-"+charge.id+"-"+input.command+"-"+row.version,
      });
    }
  }
  const result = must(await db.from("app_records").update({status:next,version:row.version+1,
    data:{...row.data,payment_status:next === "ended" ? "ended" : next === "paused" ? "paused" : "paid"},
    updated_at:new Date().toISOString()}).eq("id",row.id).eq("version",row.version).select("id"));
  if (!result?.length && input.command !== "cancel") {
    throw new AppError("Stripe accepted the change. Refresh the membership before making another update.",409,"STALE");
  }
  must(await db.from("app_events").insert({record_id:row.id,actor_id:profile?.id ?? null,
    type:"subscription_"+input.command,detail:{target:next,simulated:mode === "demo"}}));
  return {status:next,url:null};
}
