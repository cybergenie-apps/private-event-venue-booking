import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Intake, AppRecord, FieldValue, Profile, PublicOffer, PortalView, RecordData } from "./model";
import { labelFor, numberValue, publishedInvoiceStates, stringValue } from "./model";
import { admin, first, must, type AdminClient } from "./database";
import { assertOperator, assertReader, copiedValue, defaultZone, definition, entityFor, prepareRecord, recordById, writePrepared } from "./records";
import { AppError, e164, type IntakeInput } from "./validation";
import { allowedPayments } from "./payment-rules";
import { publishedRoomVenue } from "./venue-availability";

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

export async function publicCatalog() {
  const db = admin();
  const catalog: Record<string,PublicOffer[]> = {};
  for (const mode of definition.intake) {
    if (!mode.catalog) continue;
    let query = db.from("app_records").select("*").eq("kind",mode.catalog).eq("data->>public","true")
      .in("status",["open","active"]).order("starts_at",{ascending:true,nullsFirst:false}).limit(250);
    if (mode.futureOnly) query = query.gt("starts_at",new Date().toISOString());
    const rows = must(await query) as AppRecord[];
    catalog[mode.key] = rows.map((row) => ({
      id:row.id,title:row.title,starts_at:row.starts_at,ends_at:row.ends_at,description:stringValue(row.data.description) || null,
      amount_cents:row.amount_cents,detail:Object.fromEntries(
        [...mode.catalogFields ?? [],"activity","timezone"].filter((key) => row.data[key] !== undefined).map((key) => [key,row.data[key]]),
      ),
    }));
  }
  const options: {id:string; kind:string; activity:string; title:string; amount:number}[] = [];
  if (definition.slug === "tour-booking") {
    const rows = must(await db.from("app_records").select("*").in("kind",["ticket_tier","addon"])
      .eq("status","active").eq("data->>public","true").limit(400)) as AppRecord[];
    options.push(...rows.map((row) => ({
      id:row.id,kind:row.kind,title:row.title,activity:stringValue(row.data.activity),amount:row.amount_cents,
    })));
  }
  return {catalog,options};
}

export async function portalRecord(db: AdminClient, token: string) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new AppError("This link is missing or expired.",404,"NOT_FOUND");
  const link = must(await db.from("app_portal_links").select("customer_revision,record:app_records(*)")
    .eq("token_hash",tokenHash(token)).gt("expires_at",new Date().toISOString()).maybeSingle()) as
    {customer_revision:number;record:AppRecord|null}|null;
  const row = link?.record;
  if (!row || row.kind === "task" || row.customer_revision !== link.customer_revision ||
      (row.kind === "invoice" && !publishedInvoiceStates.includes(row.status))) {
    throw new AppError("This link is missing or expired. Ask the business for a new link.",404,"NOT_FOUND");
  }
  return row;
}

export async function savePortalLink(db:AdminClient, row:AppRecord, token:string, expires:string,
  source?:Pick<AppRecord,"id"|"customer_revision">) {
  if (row.kind === "invoice" && !publishedInvoiceStates.includes(row.status)) {
    throw new AppError("Publish this invoice before creating a customer link.",409,"STATUS");
  }
  must(await db.rpc("app_issue_portal_link",{
    p_hash:tokenHash(token),p_record:row.id,p_revision:row.customer_revision,p_expires:expires,
    p_source:source?.id??null,p_source_revision:source?.customer_revision??null,
  }));
}

export async function createPortalLink(profile: Profile, id: string) {
  assertOperator(profile);
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  if (row.kind === "task" || entityFor(row.kind).section !== "operations") throw new AppError("Choose a workflow record to share.");
  const token = newToken();
  const expires = new Date(Date.now() + 30*86400000).toISOString();
  await savePortalLink(db,row,token,expires);
  return {url:"/portal/" + token,expires};
}

function inputValue(value: unknown): FieldValue {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean" || Array.isArray(value)) return value as FieldValue;
  return null;
}

function assertRoomTimeZone(expected:string,actual:string) {
  if (expected && expected!==actual) {
    throw new AppError("The venue time zone changed. Review the times before sending a general inquiry.",409,"ROOM_UNAVAILABLE");
  }
}

export async function submitIntake(input: IntakeInput, profile:Profile|null) {
  const db = admin();
  const mode = modeFor(input.mode);
  const entity = entityFor(mode.kind);
  const data = Object.fromEntries(Object.entries(input.data).filter(([key]) => mode.fields.includes(key)));
  const offer = mode.catalog && input.offer ? await recordById(db,input.offer) : null;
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

  const expectedRoomZone=stringValue(input.data.room_timezone);
  if(mode.kind==="inquiry"&&Array.isArray(data.requested_spaces)&&data.requested_spaces.length) {
    if(data.requested_spaces.length!==1 || typeof data.requested_spaces[0]!=="string") throw new AppError("Choose a published room.");
    const venue=await publishedRoomVenue(db,data.requested_spaces[0],stringValue(data.location)||undefined);
    assertRoomTimeZone(expectedRoomZone,stringValue(venue.data.timezone)||defaultZone);
    data.location=venue.id;
  }else if(mode.kind==="inquiry") delete data.location;
  if (mode.key === "package" && offer && Number(inputValue(data.guests)) > numberValue(offer.data.guest_capacity)) {
    throw new AppError("This package cannot fit that party size. Send an event inquiry instead.");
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
  let verifiedCustomer = profile?.role === "customer" ? profile.customer_id : null;
  if (mode.pass && input.passToken) {
    const pass = await portalRecord(db,input.passToken);
    if (pass.kind !== "pass" || pass.status !== "active" || !pass.customer_id) throw new AppError("This pass is not active.");
    const linked = await recordById(db,pass.customer_id);
    if (stringValue(linked.data.email).toLowerCase() !== input.email) {
      throw new AppError("Use the email on the pass.",403);
    }
    data.pass = pass.id;
    data.customer = pass.customer_id;
    verifiedCustomer = pass.customer_id;
    data.amount = "0";
  }
  if (mode.kind === "enrollment" && offer && !data.pass && offer.amount_cents > 0) status = "payment_due";
  if (mode.kind === "pass" && offer?.amount_cents === 0) status = "active";
  const rawTitle = input.title || (offer ? (mode.title ?? entity.label) + " · " + offer.title : entity.label + " from " + input.name);
  const title = rawTitle.slice(0,180);
  const fingerprint = createHmac("sha256",linkSecret()).update(input.email).digest("hex");
  const token = createHmac("sha256",linkSecret()).update(input.requestId + ":" + fingerprint).digest("base64url");
  const phone = input.phone ? e164(input.phone) : "";
  if (input.phone && !phone) throw new AppError("Enter a valid phone number with country code.");
  if (input.smsConsent && !phone) throw new AppError("Enter a mobile number to receive text updates.");
  const run = async (nextStatus: string) => {
    const prepared = await prepareRecord(db,{id:randomUUID(),kind:mode.kind,title,status:nextStatus,data});
    if (mode.kind==="inquiry" && data.location) assertRoomTimeZone(expectedRoomZone,stringValue(prepared.row.data.timezone));
    return first(must(await db.rpc("app_create_intake",{
      p_key:input.requestId,p_bucket:fingerprint,p_contact:{
        name:input.name,email:input.email,phone,sms_consent:input.smsConsent,verified_customer_id:verifiedCustomer,
      },
      p_row:prepared.row,p_resources:prepared.resources,p_quantity:prepared.quantity,p_credit:prepared.credit,
      p_token_hash:tokenHash(token),p_token_expires:new Date(Date.now()+30*86400000).toISOString(),
    })) as AppRecord | AppRecord[]);
  };
  let row: AppRecord;
  try {
    row = await run(status);
  } catch (error) {
    if (mode.waitlist && input.waitlist && error instanceof AppError && error.code === "CAPACITY") {
      row = await run("waitlisted");
    } else throw error;
  }
  return {portal:"/portal/"+token,status:row.status,id:row.id,row};
}

export async function portalView(db: AdminClient, row: AppRecord): Promise<PortalView> {
  const entity = entityFor(row.kind);
  const expired = row.hold_until && Date.parse(row.hold_until) <= Date.now();
  const data: RecordData = {};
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
  data.timezone = row.data.timezone ?? null;
  data.payment_status = row.data.payment_status ?? null;
  const invoices = row.kind==="event" && row.customer_id ? must(await db.from("app_records")
    .select("id,title,status,amount_cents,data").eq("parent_id",row.id).eq("kind","invoice").eq("customer_id",row.customer_id)
    .in("status",publishedInvoiceStates).order("created_at")) as AppRecord[] : [];
  return {
    invoices:invoices.map(invoice=>({id:invoice.id,title:invoice.title,status:invoice.status,
      balance:Math.max(0,invoice.amount_cents-numberValue(invoice.data.paid_cents))})),
    id:row.id,kind:row.kind,title:row.title,status:expired ? "expired" : row.status,amount_cents:row.amount_cents,
    paid_cents:numberValue(row.data.paid_cents),hold_until:row.hold_until,starts_at:row.starts_at,ends_at:row.ends_at,data,
    signature:stringValue(row.data.signed_name) || undefined,
    canAccept:!expired && entity.guestAccept?.from === row.status &&
      (!row.data.valid_until || stringValue(row.data.valid_until) >= new Date().toISOString().slice(0,10)),
    canCancel:!expired && !!entity.guestCancel?.includes(row.status),
    canMessage:["reservation","ticket","event","inquiry","request","enrollment"].includes(row.kind) &&
      !["cancelled","refunded","closed","completed","expired"].includes(row.status),
    canWaive:row.kind === "reservation" && ["pending","confirmed"].includes(row.status) &&
      !!row.data.waiver_text && !row.data.waiver_signed && !expired,
    payments:expired ? [] : allowedPayments(entity,row).map(({purpose,label,amount}) => ({purpose,label,amount})),
  };
}

export async function portalAction(token: string, command: "accept"|"cancel"|"waiver"|"message", text: string) {
  const db = admin();
  const row = await portalRecord(db,token);
  const entity = entityFor(row.kind);
  const view = await portalView(db,row);
  if (command === "message" && view.canMessage && text.trim()) {
    if (row.kind === "reservation") {
      const prepared = await prepareRecord(db,{kind:"change_request",title:"Guest change · " + row.title.slice(0,150),
        data:{reservation:row.id,customer:row.customer_id,location:row.location_id,details:text}});
      await writePrepared(db,prepared,undefined,{origin:"guest"});
    } else {
      must(await db.rpc("app_record_portal_message",{p_record:row.id,p_revision:row.customer_revision,p_message:text}));
    }
    return {message:"Your message was shared."};
  }
  if (command === "accept" && view.canAccept && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,
      status:entity.guestAccept!.to,version:row.version},row);
    prepared.row.data.signed_name = text;
    prepared.row.data.signed_at = new Date().toISOString();
    await writePrepared(db,prepared,undefined,{origin:"guest",signature:text});
    return {message:labelFor(entity.guestAccept!.to) + "."};
  }
  if (command === "waiver" && view.canWaive && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,
      data:{waiver_signed:true}},row);
    prepared.row.data.waiver_name = text;
    prepared.row.data.waiver_at = new Date().toISOString();
    await writePrepared(db,prepared,undefined,{origin:"guest",waiver:text});
    return {message:"Waiver recorded."};
  }
  if (command === "cancel" && view.canCancel) {
    const status = entity.states.includes("cancelled") ? "cancelled" : "archived";
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,status,version:row.version},row);
    await writePrepared(db,prepared,undefined,{origin:"guest",note:text});
    return {message:"Cancellation recorded. Any refund will be handled by the business."};
  }
  throw new AppError("This action is no longer available.",409,"STATUS");
}
