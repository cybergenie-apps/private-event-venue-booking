import { createHash, createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Intake, AppRecord, Profile, ProposalAcceptance, PublicOffer, PortalView, RecordData } from "./model";
import { labelFor, numberValue, stringValue } from "./model";
import { admin, appOrigin, first, integrationsMode, must, type AdminClient } from "./database";
import { assertReader, copiedValue, definition, entityFor, prepareRecord, recordById } from "./records";
import { AppError, e164, type IntakeInput } from "./validation";
import { publicRoom,roomContext,type PublicRoom } from "./public-room";
import { privacyNoticeUrl,smsNoticeVersion,smsPurpose } from "./consent";
import { allowedPayments,bookingInvoiceTotals,venueInvoiceCheckoutAllowed } from "./payment-rules";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

function linkSecret() {
  const secret = process.env.APP_LINK_SECRET;
  if (!secret || secret.length < 32) throw new AppError("Configure APP_LINK_SECRET with at least 32 random characters.",503,"CONFIG");
  return secret;
}

export function modeFor(key: string) {
  const mode = definition.intake.find((item) => item.key === key);
  if (!mode) throw new AppError("This form is not available.",404,"NOT_FOUND");
  return mode;
}

function publicRow(row: AppRecord, mode: Intake) {
  return row.kind === mode.catalog && ["open","active"].includes(row.status) && row.data.public === true &&
    (!mode.futureOnly || !!row.starts_at && Date.parse(row.starts_at) > Date.now());
}

function packageRevision(offer:AppRecord,room:PublicRoom) {
  return createHash("sha256").update(canonicalJson({offer:offer.id,version:offer.version,room})).digest("hex");
}

export async function publicCatalog() {
  const db = admin();
  const catalog: Record<string,PublicOffer[]> = {};
  for (const mode of definition.intake) {
    if (!mode.catalog) continue;
    let query = db.from("app_records").select("*").eq("kind",mode.catalog).eq("data->>public","true")
      .in("status",["open","active"]).order("starts_at",{ascending:true,nullsFirst:false}).limit(250);
    if (mode.futureOnly) query = query.gt("starts_at",new Date().toISOString());
    const rows = must(await query) as AppRecord[];
    const contextIds=[...new Set(rows.flatMap(row=>[row.location_id,stringValue(row.data.space)]).filter((id):id is string=>!!id))];
    const contexts=new Map((contextIds.length?must(await db.from("app_records").select("*").in("id",contextIds))??[]:[])
      .map((item:AppRecord)=>[item.id,item]));
    catalog[mode.key] = rows.flatMap(row => {
      const room=mode.key==="package"?roomContext(contexts.get(stringValue(row.data.space)),contexts.get(row.location_id??"")):null;
      if (mode.key==="package" && !room) return [];
      const detail=Object.fromEntries([...mode.catalogFields ?? [],"activity","timezone"]
        .filter(key=>row.data[key]!==undefined).map(key=>[key,row.data[key]]));
      if (room) Object.assign(detail,{timezone:room.timezone,venue_name:room.venue,room_name:room.room,
        guest_capacity:Math.min(room.capacity,numberValue(row.data.guest_capacity))});
      return [{id:row.id,title:row.title,starts_at:row.starts_at,ends_at:row.ends_at,
        description:stringValue(row.data.description)||null,amount_cents:row.amount_cents,detail,
        ...(room?{revision:packageRevision(row,room)}:{})}];
    });
  }
  const options: {id:string; kind:string; activity:string; title:string; amount:number}[] = [];
  if (definition.slug === "tour-booking") {
    const rows = must(await db.from("app_records").select("*").in("kind",["ticket_tier","addon"])
      .eq("status","active").eq("data->>public","true").limit(400)) as AppRecord[];
    options.push(...rows.map((row) => ({
      id:row.id,kind:row.kind,title:row.title,activity:stringValue(row.data.activity),amount:row.amount_cents,
    })));
  }
  return {catalog,options,verificationAvailable:verificationAvailable()};
}

export async function portalRecord(db: AdminClient, token: string) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new AppError("This link is missing or expired.",404,"NOT_FOUND");
  return first(must(await db.rpc("app_require_guest",{p_token:tokenHash(token)})) as AppRecord | AppRecord[]);
}

export async function createPortalLink(profile: Profile, id: string) {
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  if (profile.role === "vendor" || profile.role === "customer") throw new AppError("A manager can share a customer link.",403,"ACCESS");
  if (!["inquiry","event","invoice"].includes(row.kind)) throw new AppError("Choose a workflow record to share.");
  if (row.kind!=="inquiry" && row.customer_id) {
    const contact=await recordById(db,row.customer_id);
    if (contact.data.identity_state==="provisional") throw new AppError("Confirm the contact’s identity and email before sharing this booking.",409,"CONSENT");
  }
  const token = newToken();
  const expires = new Date(Date.now() + 30*86400000).toISOString();
  must(await db.rpc("app_issue_guest_link",{p_record:row.id,p_version:row.version,p_hash:tokenHash(token),p_expires:expires}));
  return {url:"/portal/" + token,expires};
}

function canonicalJson(value:unknown):string {
  if (Array.isArray(value)) return "["+value.map(canonicalJson).join(",")+"]";
  if (value && typeof value==="object") return "{"+Object.entries(value).filter(([,entry])=>entry!==undefined)
    .sort(([left],[right])=>left<right?-1:left>right?1:0).map(([key,entry])=>JSON.stringify(key)+":"+canonicalJson(entry)).join(",")+"}";
  return JSON.stringify(value);
}

type IntakeAck={id:string;status:string};
type Verification={verification:"required";expiresAt:string};
function verificationAvailable() {
  const mode=integrationsMode();
  return mode==="demo" || mode==="live" && !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM;
}

export async function submitIntake(input: IntakeInput,source:string|null=null) {
  const db = admin();
  const mode = modeFor(input.mode);
  const entity = entityFor(mode.kind);
  if ((!mode.catalog && input.offer) || (mode.catalog && !input.offer)) {
    throw new AppError("Choose an available option for this form.",409,"OFFER");
  }
  const phone=input.phone ? e164(input.phone) : "";
  if (input.phone && !phone) throw new AppError("Enter a valid phone number with country code.");
  if (input.smsConsent && !phone) throw new AppError("Enter a mobile number to receive text updates.");
  const {verificationCode,...submitted}=input;
  if (verificationCode && mode.key!=="package") throw new AppError("This request does not use an email code.");
  const fingerprint=createHmac("sha256",linkSecret()).update(input.email).digest("hex");
  const payloadHash=createHmac("sha256",linkSecret()).update(canonicalJson({...submitted,phone})).digest("hex");
  const proof=(code:string)=>createHmac("sha256",linkSecret()).update("intake:"+input.requestId+":"+payloadHash+":"+code).digest("hex");
  const sourceBucket=source ? createHmac("sha256",linkSecret()).update("source:"+source).digest("hex") : null;
  const token=createHmac("sha256",linkSecret()).update(input.requestId+":"+fingerprint+":"+payloadHash).digest("base64url");
  const key={p_key:input.requestId,p_bucket:fingerprint,p_payload_hash:payloadHash,p_token_hash:tokenHash(token),p_proof:verificationCode?proof(verificationCode):null};
  const prior=must(await db.rpc("app_retry_intake",key)) as IntakeAck|null;
  if (prior) return {portal:"/portal/"+token,...prior};
  const data = Object.fromEntries(Object.entries(input.data).filter(([key]) => mode.fields.includes(key)));
  const offer=mode.catalog && input.offer ? must(await db.from("app_records").select("*").eq("id",input.offer)
    .eq("kind",mode.catalog).eq("data->>public","true").in("status",["open","active"]).maybeSingle()) as AppRecord|null : null;
  if (mode.catalog && (!offer || !publicRow(offer,mode))) {
    throw new AppError("Choose an available option from this list.",409,"OFFER");
  }
  if (offer && mode.catalogRef) data[mode.catalogRef] = offer.id;
  if (offer) {
    for (const [destination,source] of Object.entries(mode.copy ?? {})) {
      const value = offer.data[source];
      if (value !== undefined) data[destination] = copiedValue(entity,destination,value);
    }
  }

  let room:PublicRoom|null=null;
  if (mode.kind==="inquiry" && Array.isArray(data.requested_spaces) && data.requested_spaces.length) {
    if (data.requested_spaces.length!==1 || typeof data.requested_spaces[0]!=="string") throw new AppError("Choose a published room.");
    room=await publicRoom(db,data.requested_spaces[0],true);
    if (!room) throw new AppError("This room is no longer published.",409,"OFFER");
    data.location=room.locationId;
  } else if (mode.kind==="inquiry") delete data.location;
  if (mode.key==="package" && offer) {
    room=await publicRoom(db,stringValue(offer.data.space),false,offer.location_id??undefined);
    if (!room || room.locationId!==offer.location_id) throw new AppError("This package is no longer available.",409,"OFFER");
    if (input.offerRevision!==packageRevision(offer,room)) {
      throw new AppError("This package changed. Refresh and review the options.",409,"STALE");
    }
  }
  if (mode.kind === "reservation" && offer) {
    const activity = await recordById(db,stringValue(offer.data.activity));
    if (activity.status !== "active") throw new AppError("This activity is no longer available.",409);
    if (activity.data.waiver) {
      const waiver = await recordById(db,stringValue(activity.data.waiver));
      if (waiver.kind === "waiver" && waiver.status === "active") {
        data.waiver_text = waiver.data.body;
        data.waiver_required = waiver.data.required === true;
      }
    }
    if (activity.data.terms) data.guest_notes = [data.guest_notes, activity.data.terms].filter(Boolean).join("\n\n");
    const optionIds = [data.tier,...(Array.isArray(data.addons) ? data.addons : [])]
      .filter((item): item is string => typeof item === "string" && item.length > 0);
    for (const id of optionIds) {
      const item = await recordById(db,id);
      if (item.status !== "active" || item.data.public !== true || item.data.activity !== activity.id) {
        throw new AppError("A selected ticket or add-on is unavailable.");
      }
    }
  }
  if (mode.kind === "pass" && offer?.data.period === "once") {
    data.expires_on = new Date(Date.now() + numberValue(offer.data.duration) * 86400000).toISOString().slice(0,10);
  }
  if (mode.kind === "ticket" && offer?.location_id) {
    const property = await recordById(db,offer.location_id);
    if (data.priority === "Emergency" && (property.data.emergency_notes || property.data.after_hours_phone)) {
      data.public_update = stringValue(property.data.emergency_notes) + (property.data.after_hours_phone
        ? " Call " + stringValue(property.data.after_hours_phone) + "." : "");
    }
    if (!stringValue(data.description)) throw new AppError("Describe the maintenance issue.");
  }

  let status = mode.status;
  if (mode.pass && input.passToken) {
    const pass = await portalRecord(db,input.passToken);
    if (pass.kind !== "pass" || pass.status !== "active" || !pass.customer_id) throw new AppError("This pass is not active.");
    const linked = await recordById(db,pass.customer_id);
    if (stringValue(linked.data.email).toLowerCase() !== input.email) {
      throw new AppError("Use the email on the pass.",403);
    }
    data.pass = pass.id;
    data.customer = pass.customer_id;
    data.amount = "0";
  }
  if (mode.kind === "enrollment" && offer && !data.pass && offer.amount_cents > 0) status = "payment_due";
  if (mode.kind === "pass" && offer?.amount_cents === 0) status = "active";
  const rawTitle = input.title || (offer ? (mode.title ?? entity.label) + " · " + offer.title : entity.label + " from " + input.name);
  const title = rawTitle.slice(0,180);
  const prepared=await prepareRecord(db,{id:randomUUID(),kind:mode.kind,title,status,data});
  if (mode.key==="package" && room && prepared.row.data.timezone!==room.timezone) {
    throw new AppError("This package changed. Refresh and review the options.",409,"STALE");
  }
  const guestLimit=room ? Math.min(room.capacity,offer?numberValue(offer.data.guest_capacity):room.capacity):null;
  if (guestLimit!==null && numberValue(prepared.row.data.guests)>guestLimit) {
    throw new AppError("The selected room or package cannot fit that group. Send an inquiry for another room.");
  }
  if (prepared.row.starts_at && Date.parse(prepared.row.starts_at)<=Date.now()) {
    throw new AppError("Choose a future date for your event.");
  }
  if (mode.key==="package") {
    if (!verificationAvailable()) throw new AppError("Email verification is unavailable. Send an inquiry for the venue to help.",503,"VERIFY_UNAVAILABLE");
    if (!verificationCode) {
      const code=String(randomInt(0,1000000)).padStart(6,"0");
      return must(await db.rpc("app_request_intake_code",{
        p_key:key.p_key,p_bucket:key.p_bucket,p_payload_hash:key.p_payload_hash,p_source:sourceBucket,p_email:input.email,
        p_code_hash:proof(code),p_body:"Your venue booking verification code is "+code+". It expires in 15 minutes.",
      })) as Verification;
    }
  }
  const row=must(await db.rpc("app_create_intake",{
    ...key,p_source:sourceBucket,p_contact:{name:input.name,email:input.email,phone,
      sms_consent_requested:input.smsConsent,sms_consent_source:"public_form",sms_consent_purpose:smsPurpose,
      sms_consent_notice:smsNoticeVersion,sms_consent_privacy_url:privacyNoticeUrl(),recorded_at:new Date().toISOString()},
    p_row:prepared.row,p_resources:prepared.resources,p_quantity:prepared.quantity,p_credit:prepared.credit,
    p_token_expires:new Date(Date.now()+30*86400000).toISOString(),p_portal_url:appOrigin()+"/portal/"+token,
    p_offer:offer?.id??null,p_offer_version:offer?.version??null,
    p_room_version:room?.roomVersion??null,p_venue_version:room?.venueVersion??null,
  })) as IntakeAck|{verification:"invalid"};
  if ("verification" in row) throw new AppError("The email code is incorrect or expired. Request a new code and try again.",409,"VERIFY_CODE");
  return {portal:"/portal/"+token,status:row.status,id:row.id};
}

export async function portalView(db: AdminClient, row: AppRecord): Promise<PortalView> {
  const entity = entityFor(row.kind);
  const expired = row.hold_until && Date.parse(row.hold_until) <= Date.now();
  let data: RecordData = {};
  for (const key of entity.expose ?? []) {
    let value = row.data[key];
    const field = entity.fields.find((item) => item.key === key);
    if (field?.type === "reference" && typeof value === "string") {
      const record = await recordById(db,value).catch(() => null);
      value = record?.title ?? null;
    }
    if (field?.type === "references" && Array.isArray(value)) {
      const titles = await Promise.all(value.filter((id):id is string => typeof id === "string")
        .map((id) => recordById(db,id).then((link) => link.title).catch(() => "")));
      value = titles.filter(Boolean);
    }
    data[key] = value ?? null;
  }
  const reviewed = row.kind==="event" && row.status==="proposed" && !expired
    ? must(await db.rpc("app_proposal_review",{p_record:row.id,p_version:row.version})) as
      {version:number;digest:string;snapshot:{data:RecordData;venue:string|null}} : null;
  if (reviewed) data=reviewed.snapshot.data;
  data.timezone = row.data.timezone ?? null;
  data.payment_status = row.data.payment_status ?? null;
  const invoices = row.kind==="event" && row.customer_id ? (must(await db.from("app_records")
    .select("id,title,kind,status,amount_cents,data,customer_id,parent_id,location_id").eq("parent_id",row.id).eq("kind","invoice").eq("customer_id",row.customer_id)
    .in("status",["open","overdue","paid","void"]).order("created_at"))??[]).filter(invoice=>invoice.location_id===row.location_id) as AppRecord[] : [];
  const acceptedProposal=row.kind==="event" && ["accepted","confirmed","completed"].includes(row.status)
    ? must(await db.rpc("app_current_proposal_acceptance",{p_record:row.id})) as ProposalAcceptance|null : null;
  const venueName=reviewed?.snapshot.venue??(row.location_id?await recordById(db,row.location_id)
    .then(location=>location.kind==="location"?location.title:null).catch(()=>null):null);
  const totals=row.kind==="event"?bookingInvoiceTotals(row,invoices):null;
  const parent=row.kind==="invoice" && row.parent_id ? await recordById(db,row.parent_id).catch(()=>undefined) : undefined;
  const eligible=venueInvoiceCheckoutAllowed(row,parent) && (row.kind!=="invoice" || must(await db.rpc("app_invoice_checkout_ready",{p_record:row.id})));
  const bookingReview=row.kind==="event" && invoices.some(invoice=>invoice.status==="void" && invoice.data.payment_status==="needs_review");
  return {
    ...(totals?{unbilled_cents:totals.unbilled,additional_balance_cents:totals.additional}:{}),
    ...(row.data.payment_status==="needs_review" || bookingReview?{paymentNotice:row.kind==="event"?"The venue is reviewing a booking payment.":"The venue is reviewing a payment on this invoice."}:
      !eligible?{paymentNotice:"This invoice is unavailable for checkout. Contact the venue."}:{}),
    ...(reviewed ? {review:{version:reviewed.version,digest:reviewed.digest}} : {}),
    invoices:invoices.filter(invoice=>invoice.status!=="void").map(invoice=>({id:invoice.id,title:invoice.title,status:invoice.status,
      balance:Math.max(0,invoice.amount_cents-numberValue(invoice.data.paid_cents))})),
    id:row.id,kind:row.kind,title:row.title,status:expired ? "expired" : row.status,amount_cents:row.amount_cents,
    paid_cents:totals?.paid??numberValue(row.data.paid_cents),hold_until:row.hold_until,starts_at:row.starts_at,ends_at:row.ends_at,data,
    signature:acceptedProposal?.signed_name,acceptedProposal:acceptedProposal??undefined,venueName:venueName||undefined,
    canAccept:!expired && entity.guestAccept?.from === row.status &&
      (!row.data.valid_until || stringValue(row.data.valid_until) >= new Date().toISOString().slice(0,10)),
    canCancel:!expired && !!entity.guestCancel?.includes(row.status),
    canMessage:["reservation","ticket","event","inquiry","request","enrollment"].includes(row.kind) &&
      !["cancelled","refunded","closed","completed","expired"].includes(row.status),
    canWaive:row.kind === "reservation" && ["pending","confirmed"].includes(row.status) &&
      !!row.data.waiver_text && !row.data.waiver_signed && !expired,
    payments:expired || !eligible ? [] : allowedPayments(entity,row).map(({purpose,label,amount}) => ({purpose,label,amount})),
  };
}

export async function portalAction(token: string, command: "accept"|"cancel"|"waiver"|"message", text: string,review?:{version:number;digest:string;consent:boolean}) {
  const db = admin();
  const row = await portalRecord(db,token);
  const entity = entityFor(row.kind);
  const view = await portalView(db,row);
  if (command === "message" && view.canMessage && text.trim()) {
    must(await db.rpc("app_guest_message",{p_token:tokenHash(token),p_record:row.id,p_version:row.version,p_message:text}));
    return {message:"Your message was shared."};
  }
  if (command === "accept" && view.canAccept && text.trim()) {
    if (!review?.consent) throw new AppError("Review the current proposal and confirm your agreement.",409,"STALE");
    must(await db.rpc("app_accept_guest_proposal",{p_token:tokenHash(token),p_record:row.id,
      p_version:review.version,p_digest:review.digest,p_name:text,p_consent:review.consent}));
    return {message:labelFor(entity.guestAccept!.to) + "."};
  }
  if (command === "waiver" && view.canWaive && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,
      data:{waiver_signed:true}},row);
    prepared.row.data.waiver_name = text;
    prepared.row.data.waiver_at = new Date().toISOString();
    await saveGuestPrepared(db,token,prepared,{origin:"guest",waiver:text});
    return {message:"Waiver recorded."};
  }
  if (command === "cancel" && view.canCancel) {
    const status = entity.states.includes("cancelled") ? "cancelled" : "archived";
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,status,version:row.version},row);
    await saveGuestPrepared(db,token,prepared,{origin:"guest",note:text});
    return {message:"Cancellation recorded. Any refund will be handled by the business."};
  }
  throw new AppError("This action is no longer available.",409,"STATUS");
}

async function saveGuestPrepared(db:AdminClient,token:string,prepared:Awaited<ReturnType<typeof prepareRecord>>,event:RecordData) {
  must(await db.rpc("app_guest_save",{p_token:tokenHash(token),p_row:prepared.row,p_resources:prepared.resources,
    p_quantity:prepared.quantity,p_credit:prepared.credit,p_event:event}));
}
