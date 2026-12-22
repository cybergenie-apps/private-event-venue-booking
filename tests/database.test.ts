import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import type { AppRecord, Charge } from "../lib/model";

loadEnvFile(".env.local");
assert.equal(integrationsMode(),"demo","Tests require a loopback database with synthetic data.");
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;ownerEmail:string;guestEmail:string;scopedEmail:string;password:string;
  unusedAt:string;unusedEnd:string;
};
const db = admin();
const url = publicConfig();
const newClient = () => createClient(url.url,url.key,{auth:{persistSession:false,autoRefreshToken:false}});
const guest = newClient();
const staff = newClient();
const anon = newClient();
const auth = await guest.auth.signInWithPassword({email:fixture.guestEmail,password:fixture.password});
assert.equal(auth.error,null,"A synthetic customer can use Supabase Auth.");
assert.equal((await staff.auth.signInWithPassword({email:fixture.scopedEmail,password:fixture.password})).error,null);
assert.deepEqual(must(await guest.from("app_records").select("id")),[],"Customers use the filtered API, not raw sensitive records.");
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.ok((await anon.from("app_records").select("id")).error,"Anonymous callers cannot read application records.");
const unauthorized = await guest.rpc("app_save_record",{p_actor:null,p_row:{id:randomUUID(),kind:"job",title:"Guest write",status:"new"}});
assert.ok(unauthorized.error,"Authenticated customers cannot directly invoke privileged mutation.");
console.log("✓ Migrations, authentication, row access, and restricted RPCs");

{
  const phone = "+14155550116";
  const initialStop = "2026-11-27T10:00:00Z";
  const event = (active:boolean, occurredAt:string|null) => ({
    p_phone:phone, p_message_sid:"SM"+randomUUID().replaceAll("-",""), p_active:active, p_occurred_at:occurredAt,
  });
  const start = event(false,"2026-11-27T10:01:00Z");
  const olderStop = event(true,initialStop);
  const sameSecondStop = event(true,start.p_occurred_at);
  const sameSecondStart = event(false,start.p_occurred_at);
  const verifiedStart = event(false,"2026-11-27T10:02:00Z");
  const unverifiedStart = event(false,null);
  const unverifiedStop = event(true,null);
  const apply = async (value: ReturnType<typeof event>) => must(await db.rpc("app_apply_twilio_sms_consent",value));
  const active = async () => first(must(await db.from("app_sms_opt_out").select("active").eq("phone",phone).single())).active;
  try {
    must(await db.from("app_sms_opt_out").insert({phone,recorded_at:initialStop}));
    assert.equal(await active(),true,"Existing opt-outs are active.");
    assert.ok((await guest.rpc("app_apply_twilio_sms_consent",start)).error);
    assert.ok((await db.rpc("app_apply_twilio_sms_consent",unverifiedStart)).error);
    await apply(start);
    assert.equal(await active(),false,"A newer verified START lifts the Twilio block.");
    await apply(olderStop);
    assert.equal(await active(),false,"An older STOP cannot clear newer re-consent.");
    await Promise.all([apply(sameSecondStop),apply(sameSecondStart)]);
    assert.equal(await active(),true,"STOP wins a tie between events in the same second.");
    await apply(start);
    assert.equal(await active(),true,"Retrying the same START cannot undo a later STOP.");
    await apply(verifiedStart);
    await apply(sameSecondStop);
    assert.equal(await active(),false,"Retrying the same STOP preserves newer re-consent.");
    await apply(unverifiedStop);
    assert.equal(await active(),true,"STOP still blocks texts when Twilio message lookup is unavailable.");
  } finally {
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_provider_events").delete().eq("provider","twilio_sms_consent")
      .in("id",[start,olderStop,sameSecondStop,sameSecondStart,verifiedStart,unverifiedStart,unverifiedStop].map(({p_message_sid}) => p_message_sid)));
  }
  console.log("✓ Twilio consent ordering, duplicate events, and access checks");
}

const resource = first(must(await db.from("app_records").insert({kind:"resource",title:"Synthetic race room",
  status:"active",data:{capacity:1}}).select("*").single()) as AppRecord|null);
const idA = randomUUID();
const idB = randomUUID();
const body = (id:string,title:string,hold?:string) => ({
  p_actor:null,p_row:{id,kind:"test_booking",title,status:"pending",version:0,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,hold_until:hold ?? null,amount_cents:7500},p_resources:[resource.id],p_quantity:1,
});
const hold = new Date(Date.now()+1800000).toISOString();
const results = await Promise.all([
  db.rpc("app_save_record",body(idA,"Concurrent visitor A",hold)),
  db.rpc("app_save_record",body(idB,"Concurrent visitor B",hold)),
]);
try {
  assert.equal(results.filter(({error})=>error===null).length,1);
  assert.match(results.find(({error})=>error)?.error?.message ?? "",/CAPACITY:/);
  const winner = first(results.find(({error})=>!error)!.data as AppRecord|AppRecord[]);
  const charge = first(must(await db.rpc("app_begin_payment",{p_record:winner.id,p_version:winner.version,
    p_purpose:"booking",p_amount:7500,p_period:null,p_target:"confirmed"})) as Charge|Charge[]);
  const past = new Date(Date.now()-60000).toISOString();
  must(await db.from("app_records").update({hold_until:past}).eq("id",winner.id));
  must(await db.from("app_allocations").update({expires_at:past}).eq("record_id",winner.id));
  const nextId = winner.id===idA ? idB:idA;
  const next = first(must(await db.rpc("app_save_record",body(nextId,"New visitor",hold))) as AppRecord|AppRecord[]);
  const event = {p_event_id:"evt_database_"+charge.id,p_payment:charge.id,p_category:"paid",
    p_amount:7500,p_currency:"usd",p_checkout:"checkout_fixture",p_intent:"intent_fixture",p_subscription:null};
  assert.equal(must(await db.rpc("app_apply_payment",event)),"needs_review");
  assert.equal(must(await db.rpc("app_apply_payment",event)),"duplicate");
  const confirmed = first(must(await db.from("app_records").select("*").eq("id",winner.id).single()) as AppRecord|null);
  assert.equal(confirmed.status,"pending");
  assert.equal(confirmed.data.payment_status,"needs_review");
  assert.equal(next.status,"pending");
  must(await db.from("app_provider_events").delete().eq("id",event.p_event_id));
  must(await db.from("app_payments").delete().eq("id",charge.id));
} finally {
  must(await db.from("app_records").delete().in("id",[idA,idB]));
  must(await db.from("app_records").delete().eq("id",resource.id));
}
console.log("✓ Concurrent capacity, expired-hold reconciliation, and idempotent payment events");


if (definition.slug === "studio-booking") {
  const passId = randomUUID();
  const bookingId = randomUUID();
  const renewalId = "evt_renewal_" + passId;
  const failedId = "evt_failed_" + passId;
  must(await db.from("app_records").insert([{id:passId,kind:"pass",title:"Synthetic membership cycle",status:"active",
    customer_id:fixture.ids.member,data:{credits:5}},
    {id:bookingId,kind:"enrollment",title:"Synthetic previous-cycle visit",status:"checked_in",customer_id:fixture.ids.member,data:{}}]));
  const charge = first(must(await db.from("app_payments").insert({record_id:passId,purpose:"membership",amount:5000,
    currency:"usd",status:"paid",period:"month",provider_subscription:"sub_cycle_fixture"}).select("*").single()) as Charge|null);
  try {
    must(await db.from("app_credit_uses").insert({pass_id:passId,enrollment_id:bookingId,cycle:0}));
    const next = {p_event_id:renewalId,p_payment:charge.id,p_category:"renewal",p_amount:5000,p_currency:"usd",
      p_checkout:null,p_intent:null,p_subscription:"sub_cycle_fixture",p_occurred_at:10};
    assert.equal(must(await db.rpc("app_apply_payment",next)),"active");
    assert.equal(must(await db.rpc("app_apply_payment",next)),"duplicate");
    const renewed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(renewed.data.credit_cycle,1);
    assert.deepEqual(must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",passId).eq("cycle",1)),[]);
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:failedId,p_category:"renewal_failed",p_occurred_at:20})),"overdue");
    const failed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(failed.status,"overdue");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[renewalId,failedId]));
    must(await db.from("app_credit_uses").delete().eq("pass_id",passId));
    must(await db.from("app_payments").delete().eq("record_id",passId));
    must(await db.from("app_records").delete().in("id",[bookingId,passId]));
  }
  console.log("✓ Recurring membership renewal resets credits and failed billing marks the pass overdue");
}

const ownerId = (JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {owner:string}).owner;
const offlineId = randomUUID();
const invoice = first(must(await db.from("app_records").insert({kind:"invoice",title:"Synthetic offline payment test",
  status:"open",amount_cents:5000}).select("*").single()) as AppRecord|null);
const recordReceipt = (request:string,cents:number) => db.rpc("app_record_offline_payment",{
  p_actor:ownerId,p_record:invoice.id,p_key:request,p_amount:cents,p_tender:"check",p_note:"Synthetic check",
  p_received:"2026-11-27T20:00:00.000Z",p_purpose:"invoice",p_target:"paid",
});
try {
  const [one,two] = await Promise.all([recordReceipt(offlineId,1500),recordReceipt(offlineId,1500)]);
  assert.equal(one.error,null,one.error?.message);
  assert.equal(two.error,null,two.error?.message);
  const receipts = must(await db.from("app_payments").select("*").eq("record_id",invoice.id)) as Charge[];
  assert.equal(receipts.length,1,"A duplicate receipt key posts the same payment once.");
  assert.equal(receipts[0].tender,"check");
  const tooMuch = await recordReceipt(randomUUID(),3501);
  assert.match(tooMuch.error?.message ?? "",/remaining balance/);
  const changed = await db.rpc("app_reverse_offline_payment",{
    p_actor:ownerId,p_record:invoice.id,p_payment:offlineId,p_reason:"Duplicate check entry",
  });
  assert.equal(changed.error,null,changed.error?.message);
  const updated = first(must(await db.from("app_records").select("*").eq("id",invoice.id).single()) as AppRecord|null);
  assert.equal(updated.data.paid_cents,0);
  assert.equal(updated.status,"open");
  console.log("✓ Offline receipt retries, balance and reversal");
} finally {
  must(await db.from("app_payments").delete().eq("record_id",invoice.id));
  must(await db.from("app_records").delete().eq("id",invoice.id));
}

{
  const a=randomUUID(), b=randomUUID(), booking=randomUUID(), bill=randomUUID(), agreement=randomUUID();
  const key=randomUUID(), billKey=randomUUID(), invitation=randomUUID(), corrected=randomUUID();
  const expiry=new Date(Date.now()+600000).toISOString();
  const email="guest-access-a@example.test", revised="guest-access-corrected@example.test";
  const people=[{id:a,kind:"customer",status:"active",title:"Synthetic contact A",data:{email}},
    {id:b,kind:"customer",status:"active",title:"Synthetic contact B",data:{email:"guest-access-b@example.test"}}];
  const grant=(id:string,hash:string,source?:string)=>db.rpc("app_issue_guest_link",{
    p_record:id,p_version:1,p_hash:hash,p_expires:expiry,p_source:source??null,
  });
  const read=(hash:string)=>db.rpc("app_require_guest",{p_token:hash});
  try {
    must(await db.from("app_records").insert(people));
    must(await db.from("app_records").insert({id:booking,kind:"event",status:"proposed",title:"Synthetic guest access",customer_id:a}));
    must(await db.from("app_records").insert([
      {id:bill,kind:"invoice",status:"open",title:"Synthetic invoice",customer_id:a,parent_id:booking},
      {id:agreement,kind:"agreement",status:"draft",title:"Synthetic agreement",customer_id:a,parent_id:booking},
    ]));
    must(await grant(booking,key));must(await grant(bill,billKey,key));
    assert.equal(first(must(await read(key))).id,booking);
    assert.equal(first(must(await read(billKey))).id,bill);
    assert.ok((await guest.rpc("app_require_guest",{p_token:key})).error);
    must(await db.rpc("app_queue_guest_message",{p_record:booking,p_version:1,p_fields:{
      channel:"email",recipient:email,subject:"Synthetic queued update",body:"Synthetic reminder",dedup_key:key,
    }}));
    const queued=first(must(await db.from("app_messages").update({status:"sending"}).like("dedup_key",key+":%").select("id").single()));
    assert.equal(must(await db.rpc("app_message_current",{p_message:queued.id})),true);
    const issue=async(version:number,recipient:string,hash:string)=>must(await db.rpc("app_send_venue_agreement",{
      p_agreement:agreement,p_actor:ownerId,p_version:version,
      p_signers:[{email:recipient,role:"Customer",hash,url:"https://example.test/review"}],
    }));
    await issue(1,email,invitation);
    must(await db.from("app_records").update({data:{email:revised}}).eq("id",a));
    assert.ok((await read(key)).error);
    assert.equal(must(await db.rpc("app_message_current",{p_message:queued.id})),false);
    assert.equal(must(await db.rpc("app_venue_signing_code",{p_token:invitation,p_proof:"synthetic",p_text:"Synthetic"})),"unavailable");
    await issue(2,revised,corrected);
    const pending=first(must(await db.from("app_venue_signers").select("email").eq("agreement_id",agreement).single()));
    assert.equal(pending.email,revised);
    assert.equal(must(await db.rpc("app_venue_signing_code",{p_token:corrected,p_proof:"fixture",p_text:"Synthetic code"})),"queued");
    const message=first(must(await db.from("app_messages").select("recipient").eq("record_id",agreement)
      .eq("subject","Agreement verification code").single()));
    assert.equal(message.recipient,revised);
    const next=randomUUID();
    must(await grant(booking,next));
    must(await db.from("app_records").update({customer_id:b}).eq("id",booking));
    for (const hash of [next,billKey]) assert.ok((await read(hash)).error);
    assert.ok((await db.rpc("app_guest_message",{p_token:next,p_record:booking,p_version:1,p_message:"Synthetic"})).error);
    assert.equal(must(await db.rpc("app_venue_signing_code",{p_token:corrected,p_proof:"synthetic",p_text:"Synthetic"})),"unavailable");
    must(await db.from("app_records").update({customer_id:a}).eq("id",booking));
    assert.ok((await read(next)).error,"A reassignment back does not restore expired audience grants.");
    must(await grant(booking,randomUUID()));
  } finally {
    must(await db.from("app_messages").delete().in("record_id",[booking,agreement,bill]));
    must(await db.from("app_venue_signers").delete().eq("agreement_id",agreement));
    must(await db.from("app_records").delete().eq("id",bill));
    // The agreement snapshot and its referenced booking/contact are retained in the disposable test database.
  }
  console.log("✓ Guest audience lifecycle, document access, and queued recipient validation");
}

{
  const destination="synthetic-code-budget@example.test";
  const ids=Array.from({length:4},()=>randomUUID());
  const issue=(id:string,email=destination)=>db.rpc("app_request_intake_code",{
    p_key:id,p_bucket:"synthetic-code-bucket",p_payload_hash:"synthetic-payload",p_source:null,p_email:email,
    p_code_hash:"synthetic-proof",p_body:"Synthetic message",
  });
  try {
    assert.equal((await guest.rpc("app_request_intake_code",{
      p_key:ids[0],p_bucket:"fixture",p_payload_hash:"fixture",p_source:null,p_email:destination,p_code_hash:"fixture",p_body:"Fixture",
    })).error!==null,true);
    const one=must(await issue(ids[0]));
    assert.deepEqual(must(await issue(ids[0])),one);
    must(await issue(ids[1]));must(await issue(ids[2]));
    assert.match((await issue(ids[3])).error?.message??"",/RATE_LIMIT/);
    const verify=(proof:string)=>db.rpc("app_intake_code_valid",{p_key:ids[0],p_bucket:"synthetic-code-bucket",
      p_payload_hash:"synthetic-payload",p_email:destination,p_proof:proof});
    for(let attempt=0;attempt<5;attempt++) assert.equal(must(await verify("incorrect")),false);
    assert.equal(must(await verify("synthetic-proof")),false);
    must(await db.from("app_intake_challenges").update({expires_at:new Date(Date.now()-1000).toISOString()}).eq("id",ids[1]));
    assert.equal(must(await db.rpc("app_intake_code_valid",{p_key:ids[1],p_bucket:"synthetic-code-bucket",
      p_payload_hash:"synthetic-payload",p_email:destination,p_proof:"synthetic-proof"})),false);
  } finally {
    must(await db.from("app_messages").delete().in("challenge_id",ids));
    // Challenge rows are private synthetic test data. The service role retains
    // their history in normal operation.
  }
  console.log("✓ Email challenge retry, attempt limit, expiration and role boundary");
}

{
  const id=randomUUID(), firstPay=randomUUID(), nextPay=randomUUID(), openPay=randomUUID();
  const initialIntent="pi_fixture_"+firstPay, nextIntent="pi_fixture_"+nextPay;
  const paidEvent="evt_fixture_"+firstPay, refundEvent="evt_fixture_refund_"+firstPay, nextEvent="evt_fixture_"+nextPay;
  const event=(payment:string|null,category:string,amount:number,intent:string,key:string)=>({
    p_event_id:key,p_payment:payment,p_category:category,p_amount:amount,p_currency:"usd",
    p_checkout:null,p_intent:intent,p_subscription:null,
  });
  try {
    must(await db.from("app_records").insert({id,kind:"invoice",status:"open",title:"Synthetic ledger",amount_cents:10000,
      data:{due_on:"2025-01-01",timezone:"America/Los_Angeles"}}));
    must(await db.from("app_payments").insert({id:firstPay,record_id:id,purpose:"invoice",amount:10000,currency:"usd",target_status:"paid"}));
    assert.equal(must(await db.rpc("app_apply_payment",event(null,"refund",4000,initialIntent,refundEvent))),"pending");
    assert.equal(must(await db.rpc("app_apply_payment",event(firstPay,"paid",10000,initialIntent,paidEvent))),"paid");
    let bill=first(must(await db.from("app_records").select("*").eq("id",id).single()));
    assert.equal(bill.data.paid_cents,6000);assert.equal(bill.status,"overdue");
    assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...bill,status:"void"}})).error?.message??"",/PAYMENT/);
    assert.equal(must(await db.rpc("app_apply_payment",event(null,"refund",4000,initialIntent,refundEvent))),"duplicate");
    must(await db.from("app_payments").insert({id:nextPay,record_id:id,purpose:"invoice",amount:4000,currency:"usd",target_status:"paid"}));
    assert.equal(must(await db.rpc("app_apply_payment",event(null,"refund",8000,initialIntent,refundEvent+"-later"))),"refunded");
    await db.rpc("app_apply_payment",event(nextPay,"paid",4000,nextIntent,nextEvent));
    bill=first(must(await db.from("app_records").select("*").eq("id",id).single()));
    assert.equal(bill.data.paid_cents,6000);assert.equal(bill.status,"overdue");
    assert.equal(must(await db.rpc("app_apply_payment",event(null,"refund",10000,initialIntent,refundEvent+"-full"))),"refunded");
    bill=first(must(await db.from("app_records").select("*").eq("id",id).single()));
    assert.equal(bill.data.paid_cents,4000);assert.equal(bill.status,"overdue");
    assert.equal(must(await db.rpc("app_apply_payment",event(firstPay,"paid",10000,initialIntent,paidEvent+"-replay"))),"already_processed");
    assert.equal(must(await db.rpc("app_apply_payment",{
      ...event(firstPay,"paid",10000,"pi_other_"+firstPay,paidEvent+"-conflict"),p_checkout:"cs_conflict_"+firstPay,
    })),"needs_review");
    const reviewed=first(must(await db.from("app_payments").select("review_required,provider_intent,refunded").eq("id",firstPay).single()));
    assert.equal(reviewed.review_required,true);assert.equal(reviewed.provider_intent,initialIntent);assert.equal(reviewed.refunded,10000);
    must(await db.from("app_payments").insert({id:openPay,record_id:id,purpose:"invoice",amount:6000,currency:"usd",
      provider_checkout:"cs_expected_"+openPay}));
    assert.equal(must(await db.rpc("app_apply_payment",{
      ...event(openPay,"paid",6000,"pi_other_"+openPay,paidEvent+"-wrong-checkout"),p_checkout:"cs_wrong_"+openPay,
    })),"needs_review");
    const stillOpen=first(must(await db.from("app_payments").select("review_required,paid_at,provider_checkout").eq("id",openPay).single()));
    assert.equal(stillOpen.review_required,true);assert.equal(stillOpen.paid_at,null);assert.equal(stillOpen.provider_checkout,"cs_expected_"+openPay);
    bill=first(must(await db.from("app_records").select("*").eq("id",id).single()));
    assert.equal(bill.data.paid_cents,4000);assert.equal(bill.data.payment_status,"needs_review");
    assert.ok((await db.rpc("app_begin_payment",{p_record:id,p_version:bill.version,p_purpose:"invoice",p_amount:6000,p_period:null,p_target:"paid"})).error);
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[paidEvent,refundEvent,refundEvent+"-later",refundEvent+"-full",nextEvent,
      paidEvent+"-replay",paidEvent+"-conflict",paidEvent+"-wrong-checkout"]));
    must(await db.from("app_payments").delete().eq("record_id",id));
    must(await db.from("app_records").delete().eq("id",id));
  }
  console.log("✓ Reordered Stripe refunds, mixed ledger, invoice aging, and conflicting settlement review");
}

{
  const event=randomUUID(),oldInvoice=randomUUID(),existingInvoice=randomUUID(),payment=randomUUID();
  const customer=fixture.ids.member,location=fixture.ids.site;
  must(await db.from("app_records").insert({id:event,kind:"event",status:"confirmed",title:"Synthetic legacy invoice booking",
    customer_id:customer,location_id:location,amount_cents:50000,data:{deposit:10000}}));
  must(await db.from("app_records").insert([
    {id:oldInvoice,kind:"invoice",status:"void",title:"Synthetic historical void",parent_id:event,customer_id:customer,location_id:location,
      amount_cents:10000,data:{invoice_stage:"deposit"}},
    {id:existingInvoice,kind:"invoice",status:"open",title:"Synthetic later balance",parent_id:event,customer_id:customer,location_id:location,
      amount_cents:40000,data:{invoice_stage:"balance"}},
  ]));
  must(await db.from("app_payments").insert({id:payment,record_id:oldInvoice,purpose:"invoice",amount:4000,currency:"usd",
    status:"paid",paid_at:new Date().toISOString(),provider_intent:"pi_legacy_"+payment,received_amount:4000,received_currency:"usd"}));
  const history=first(must(await db.rpc("app_reconcile_invoice",{p_record:oldInvoice})) as AppRecord);
  assert.equal(history.data.paid_cents,4000);assert.equal(history.data.payment_status,"needs_review");
  assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...history,parent_id:fixture.ids.primary}})).error?.message??"",/PAYMENT/);
  assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...history,location_id:fixture.ids.remote}})).error?.message??"",/PAYMENT/);
  assert.equal(must(await db.rpc("app_invoice_checkout_ready",{p_record:existingInvoice})),false);
  const issue={p_event:event,p_actor:ownerId,p_stage:"deposit",p_key:randomUUID(),p_due:new Date().toISOString().slice(0,10),
    p_extra:0,p_description:"",p_scheduled:false};
  assert.match((await db.rpc("app_issue_venue_invoice",issue)).error?.message??"",/PAYMENT/);
  assert.equal(must(await db.rpc("app_apply_payment",{p_event_id:"evt_legacy_"+payment,p_payment:payment,p_category:"refund",p_amount:4000,
    p_currency:"usd",p_checkout:null,p_intent:"pi_legacy_"+payment,p_subscription:null})),"refunded");
  assert.equal(must(await db.rpc("app_invoice_checkout_ready",{p_record:existingInvoice})),true);
  const pending=randomUUID(),checkout="cs_legacy_"+pending;
  must(await db.from("app_payments").insert({id:pending,record_id:oldInvoice,purpose:"invoice",amount:6000,currency:"usd",provider_checkout:checkout}));
  assert.equal(first(must(await db.rpc("app_reconcile_invoice",{p_record:oldInvoice})) as AppRecord).data.payment_status,"needs_review");
  assert.equal(must(await db.rpc("app_invoice_checkout_ready",{p_record:existingInvoice})),false);
  assert.equal(must(await db.rpc("app_apply_payment",{p_event_id:"evt_expired_"+pending,p_payment:pending,p_category:"expired",p_amount:0,
    p_currency:"usd",p_checkout:checkout,p_intent:null,p_subscription:null})),"void");
  assert.equal(first(must(await db.from("app_records").select("data").eq("id",oldInvoice).single())).data.payment_status,"unpaid");
  assert.equal(must(await db.rpc("app_invoice_checkout_ready",{p_record:existingInvoice})),true);
  assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{id:randomUUID(),kind:"invoice",title:"Unposted paid invoice",
    status:"paid",version:0,amount_cents:1000}})).error?.message??"",/PAYMENT/);
  console.log("✓ Historical void with retained receipts requires reconciliation before replacement collection");
}

{
  const id=randomUUID(), payment=randomUUID(), request=randomUUID(), intent="pi_fixture_"+payment;
  must(await db.from("app_records").insert({id,kind:"invoice",status:"paid",title:"Synthetic refund request",amount_cents:10000}));
  must(await db.from("app_payments").insert({id:payment,record_id:id,purpose:"invoice",amount:10000,currency:"usd",
    status:"paid",paid_at:new Date().toISOString(),received_amount:10000,provider_intent:intent}));
  const prepare=(key:string,amount:number)=>db.rpc("app_prepare_refund",{p_actor:ownerId,p_record:id,p_payment:payment,p_key:key,p_requested:amount});
  const firstRequest=first(must(await prepare(request,2500)));
  assert.equal(firstRequest.amount,2500);
  assert.equal(first(must(await prepare(request,2500))).id,request);
  assert.ok((await prepare(request,1000)).error);
  assert.ok((await prepare(randomUUID(),2500)).error);
  must(await db.rpc("app_apply_payment",{p_event_id:"evt_fixture_"+request,p_payment:payment,p_category:"refund",p_amount:2500,
    p_currency:"usd",p_checkout:null,p_intent:intent,p_subscription:null}));
  const pending=first(must(await prepare(request,2500)));
  assert.equal(pending.status,"pending");
  assert.equal(pending.needs_lookup,true);
  must(await db.rpc("app_record_refund_result",{p_key:request,p_provider:"re_fixture_"+request,p_intent:intent,
    p_amount:2500,p_status:"succeeded"}));
  const retry=first(must(await prepare(request,2500)));
  assert.equal(retry.status,"settled");assert.equal(retry.amount,2500);
  assert.equal(first(must(await db.from("app_payments").select("refunded").eq("id",payment).single())).refunded,2500);
  assert.ok((await prepare(randomUUID(),2500)).error);
  must(await db.rpc("app_ack_refund",{p_actor:ownerId,p_record:id,p_payment:payment,p_key:request}));
  console.log("✓ Durable refund operation and replay after the provider callback");
}

{
  const room=randomUUID(), event=randomUUID(), agreement=randomUUID(), token=randomUUID(), signing=randomUUID();
  const start=new Date(Date.parse(fixture.unusedAt)+35*86400000).toISOString();
  const end=new Date(Date.parse(fixture.unusedEnd)+35*86400000).toISOString();
  const expiry=new Date(Date.now()+3600000).toISOString();
  const customer=fixture.ids.member;
  must(await db.from("app_records").insert({id:room,kind:"space",status:"active",title:"Synthetic consent room",location_id:fixture.ids.site,data:{capacity:1,guest_capacity:20}}));
  let booking=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{id:event,kind:"event",status:"proposed",
    version:0,title:"Synthetic proposal history",customer_id:customer,location_id:fixture.ids.site,starts_at:start,ends_at:end,hold_until:expiry,
    amount_cents:50000,data:{spaces:[room],deposit:10000,guests:10,timezone:"America/Los_Angeles",contract:"Fixture terms"}},p_resources:[room]})) as AppRecord);
  must(await db.rpc("app_issue_guest_link",{p_record:event,p_version:booking.version,p_hash:token,p_expires:expiry}));
  const review=(version:number)=>db.rpc("app_proposal_review",{p_record:event,p_version:version});
  let snapshot=must(await review(booking.version));
  const accept=(version:number,digest:string)=>db.rpc("app_accept_guest_proposal",{
    p_token:token,p_record:event,p_version:version,p_digest:digest,p_name:"Synthetic signer",p_consent:true,
  });
  must(await db.from("app_records").update({data:{capacity:1,guest_capacity:5}}).eq("id",room));
  assert.match((await accept(booking.version,snapshot.digest)).error?.message??"",/CAPACITY/);
  assert.equal(must(await db.from("app_proposal_acceptances").select("record_id").eq("record_id",event))?.length,0);
  must(await db.from("app_records").update({data:{capacity:1,guest_capacity:20}}).eq("id",room));

  must(await db.from("app_records").insert({id:agreement,kind:"agreement",status:"draft",title:"Synthetic proposed contract",
    parent_id:event,customer_id:customer,location_id:fixture.ids.site,data:{agreement_type:"Contract",terms:"Original terms"}}));
  const person=first(must(await db.from("app_records").select("data").eq("id",customer).single()));
  must(await db.rpc("app_send_venue_agreement",{p_agreement:agreement,p_actor:ownerId,p_version:1,p_signers:[
    {role:"Customer",email:person.data.email,hash:signing,url:"https://example.test/signing"},
  ]}));
  const document=must(await db.rpc("app_view_agreement",{p_token:signing}));
  assert.equal(document.proposal.amount_cents,50000);
  must(await db.from("app_records").update({data:{...booking.data,deposit:12000},version:booking.version+1}).eq("id",event));
  assert.equal(must(await db.rpc("app_venue_signing_code",{p_token:signing,p_proof:"fixture",p_text:"Synthetic code"})),"queued");
  assert.equal(must(await db.rpc("app_finish_venue_signing",{p_token:signing,p_proof:"fixture",p_name:"Synthetic signer",
    p_decline:false,p_digest:document.digest,p_consent:true})),"stale");
  assert.equal(must(await db.from("app_records").select("id").eq("parent_id",event).eq("kind","invoice"))?.length,0);

  booking=first(must(await db.from("app_records").select("*").eq("id",event).single()) as AppRecord|null);
  snapshot=must(await review(booking.version));
  booking=first(must(await accept(booking.version,snapshot.digest)) as AppRecord);
  assert.equal(booking.status,"accepted");
  assert.ok((await db.from("app_records").update({customer_id:fixture.ids.other}).eq("id",event)).error);
  // Reoffering the same terms retains the original immutable record.
  must(await db.from("app_records").update({status:"proposed",version:booking.version+1}).eq("id",event));
  snapshot=must(await review(booking.version+1));
  booking=first(must(await accept(booking.version+1,snapshot.digest)) as AppRecord);
  assert.equal(must(await db.from("app_proposal_acceptances").select("record_id").eq("record_id",event))?.length,2);
  const deposit=first(must(await db.from("app_records").select("*").eq("parent_id",event).eq("kind","invoice").single()) as AppRecord|null);
  assert.equal(deposit.amount_cents,12000);
  const charge=first(must(await db.rpc("app_begin_payment",{p_record:deposit.id,p_version:deposit.version,p_purpose:"invoice",
    p_amount:deposit.amount_cents,p_period:null,p_target:"paid"})) as Charge);
  must(await db.from("app_records").update({status:"cancelled",hold_until:null}).eq("id",event));
  assert.ok((await db.rpc("app_begin_payment",{p_record:deposit.id,p_version:deposit.version,p_purpose:"invoice",
    p_amount:deposit.amount_cents,p_period:null,p_target:"paid"})).error);
  const callback={p_event_id:"evt_fixture_late_"+charge.id,p_payment:charge.id,p_category:"paid",p_amount:deposit.amount_cents,
    p_currency:"usd",p_checkout:null,p_intent:"pi_fixture_late_"+charge.id,p_subscription:null};
  assert.equal(must(await db.rpc("app_apply_payment",callback)),"needs_review");
  const late=first(must(await db.from("app_records").select("data").eq("id",deposit.id).single()));
  assert.equal(late.data.payment_status,"needs_review");
  const tentativeFixtures:{id:string;guests:number}[]=[];
  for (const guests of [10,30]) {
    const tentative=randomUUID(),addendum=randomUUID(),invitation=randomUUID();
    tentativeFixtures.push({id:tentative,guests});
    const proposedStart=new Date(Date.parse(start)+86400000).toISOString();
    const proposedEnd=new Date(Date.parse(end)+86400000).toISOString();
    must(await db.from("app_records").insert({id:tentative,kind:"event",status:"tentative",title:"Synthetic tentative event",
      customer_id:customer,location_id:fixture.ids.site,starts_at:proposedStart,ends_at:proposedEnd,
      data:{spaces:[room],guests,timezone:"America/Los_Angeles",location:fixture.ids.site,customer,
        starts_at:proposedStart,ends_at:proposedEnd}}));
    must(await db.from("app_records").insert({id:addendum,kind:"agreement",status:"draft",title:"Synthetic tentative addendum",
      parent_id:tentative,customer_id:customer,location_id:fixture.ids.site,data:{agreement_type:"Addendum",terms:"Review the planned room",
        new_start:proposedStart,new_end:proposedEnd,new_spaces:[room]}}));
    must(await db.rpc("app_send_venue_agreement",{p_agreement:addendum,p_actor:ownerId,p_version:1,p_signers:[
      {role:"Customer",email:person.data.email,hash:invitation,url:"https://example.test/signing"},
    ]}));
    const reviewed=must(await db.rpc("app_view_agreement",{p_token:invitation}));
    assert.equal(must(await db.rpc("app_venue_signing_code",{p_token:invitation,p_proof:"fixture",p_text:"Synthetic code"})),"queued");
    assert.equal(must(await db.rpc("app_finish_venue_signing",{p_token:invitation,p_proof:"fixture",p_name:"Synthetic signer",
      p_decline:false,p_digest:reviewed.digest,p_consent:true})),"recorded");
    const signed=first(must(await db.from("app_records").select("status,data").eq("id",addendum).single()));
    assert.equal(signed.data.application_status,guests===10?"ready":"needs_review");
    assert.equal(must(await db.from("app_allocations").select("record_id").eq("record_id",tentative))?.length,0);
    assert.equal(first(must(await db.from("app_records").select("status").eq("id",tentative).single())).status,"tentative");
  }
  const {promoteVenueHolds}=await import("../lib/venue-schedule");
  await promoteVenueHolds();
  for(const candidate of tentativeFixtures) {
    const current=first(must(await db.from("app_records").select("status").eq("id",candidate.id).single()));
    assert.equal(current.status,candidate.guests===10?"held":"tentative");
  }
  console.log("✓ Room capacity recheck, tentative hold promotion, commercial snapshot, accepted history, and late deposit settlement");
}

{
  const existing=await db.from("app_messages").select("id",{count:"exact",head:true}).not("challenge_id","is",null)
    .gt("created_at",new Date(Date.now()-15*60000).toISOString());
  must(existing);
  const remaining=Math.max(0,60-(existing.count??0));
  const keys=Array.from({length:remaining+2},()=>randomUUID());
  const issue=(id:string,source:string|null)=>db.rpc("app_request_intake_code",{
    p_key:id,p_bucket:id,p_payload_hash:"synthetic-payload",p_source:source,p_email:id+"@example.test",
    p_code_hash:"fixture",p_body:"Synthetic verification",
  });
  try {
    let used=0;
    if (remaining>=13) {
      const sourceResults=await Promise.all(keys.slice(0,13).map(id=>issue(id,"synthetic-source-budget")));
      assert.equal(sourceResults.filter(result=>!result.error).length,12);
      assert.equal(sourceResults.filter(result=>result.error?.message.includes("RATE_LIMIT")).length,1);
      used=12;
    } else console.log("Source budget test skipped: active synthetic issuance window has fewer than 13 free slots.");
    const offset=used?13:0;
    const rest=await Promise.all(keys.slice(offset,offset+remaining-used).map(id=>issue(id,null)));
    assert.equal(rest.filter(result=>!result.error).length,remaining-used);
    assert.match((await issue(keys[offset+remaining-used],null)).error?.message??"",/RATE_LIMIT/);
  } finally {
    must(await db.from("app_messages").delete().in("challenge_id",keys));
  }
  console.log("✓ Installation issuance budget and available source-budget coverage");
}

{
  const id=randomUUID(),otherId=randomUUID(),firstPayment=randomUUID(),secondPayment=randomUUID(),intent="pi_fixture_conflict_"+id;
  for(const recordId of [id,otherId]) {
    must(await db.from("app_records").insert({id:recordId,kind:"invoice",status:"open",title:"Synthetic intent review",amount_cents:1000}));
  }
  for(const [payment,recordId] of [[firstPayment,id],[secondPayment,otherId]]) {
    must(await db.from("app_payments").insert({id:payment,record_id:recordId,purpose:"invoice",amount:1000,currency:"usd",target_status:"paid"}));
  }
  const notice=(payment:string)=>db.rpc("app_apply_payment",{p_event_id:"evt_fixture_"+payment,p_payment:payment,p_category:"paid",p_amount:1000,
    p_currency:"usd",p_checkout:null,p_intent:intent,p_subscription:null});
  assert.equal(must(await notice(firstPayment)),"paid");
  assert.equal(must(await notice(secondPayment)),"needs_review");
  const flags=must(await db.from("app_payments").select("review_required").in("id",[firstPayment,secondPayment]));
  assert.equal(flags?.every(payment=>payment.review_required),true);
  assert.ok((await db.rpc("app_prepare_refund",{p_actor:ownerId,p_record:id,p_payment:firstPayment,p_key:randomUUID(),p_requested:500})).error);
  console.log("✓ Conflicting payment intent requires reconciliation before refund");
}

{
  const contact=randomUUID(), inquiry=randomUUID(), phone="+14155550117", key=randomUUID();
  try {
    const recordedAt=new Date().toISOString();
    const confirmed=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{id:contact,kind:"customer",status:"active",
      version:0,title:"Synthetic SMS reservation",data:{phone,sms_consent:true,sms_consent_phone:phone,sms_consent_recorded_at:recordedAt,
        sms_consent_source:"operator_confirmation",sms_consent_purpose:"transactional_booking",sms_consent_notice:"fixture"}}})) as AppRecord);
    must(await db.from("app_records").insert({id:inquiry,kind:"inquiry",status:"new",title:"Synthetic SMS inquiry",customer_id:contact}));
    must(await db.rpc("app_queue_guest_message",{p_record:inquiry,p_version:1,p_hash:key,p_fields:{
      channel:"sms",recipient:phone,subject:"Synthetic update",body:"Synthetic message",provenance_required:true,
    }}));
    const job=first(must(await db.from("app_messages").update({status:"sending",attempts:1}).eq("record_id",inquiry).select("id").single()));
    assert.equal(must(await db.rpc("app_message_current",{p_message:job.id})),true);
    must(await db.from("app_sms_opt_out").insert({phone,active:true}));
    assert.equal(must(await db.rpc("app_reserve_sms",{p_message:job.id,p_attempts:1,p_note:"Synthetic"})),false);
    assert.equal(first(must(await db.from("app_messages").select("status").eq("id",job.id).single())).status,"sending");
    must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...confirmed,data:{...confirmed.data,sms_consent:false,
      sms_consent_phone:null,sms_consent_recorded_at:null}}}));
    const history=must(await db.from("app_events").select("type,detail").eq("record_id",contact)
      .in("type",["sms_consent_confirmed","sms_consent_withdrawn"]).order("id"));
    assert.ok(history);
    assert.deepEqual(history.map(event=>event.type),["sms_consent_confirmed","sms_consent_withdrawn"]);
    assert.equal(history[0].detail.phone,phone);assert.equal(history[1].detail.recorded_at,recordedAt);
    assert.equal(history[0].detail.purpose,"transactional_booking");
  } finally {
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_messages").delete().eq("record_id",inquiry));
    must(await db.from("app_records").delete().eq("id",inquiry));
    must(await db.from("app_records").delete().eq("id",contact));
  }
  console.log("✓ SMS opt-out rechecked at provider reservation");
}
