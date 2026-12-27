import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import type { AppRecord, Charge, Profile } from "../lib/model";
import { saveRecord } from "../lib/records";
import { loadDemoEnv } from "../scripts/demo-env.mjs";

loadDemoEnv();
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
  const item = first(must(await db.from("app_records").insert({
    kind:"event",title:"Synthetic link ownership check",status:"proposed",customer_id:fixture.ids.member,
  }).select("*").single())) as AppRecord;
  const invoice=first(must(await db.from("app_records").insert({
    kind:"invoice",title:"Synthetic linked invoice",status:"open",customer_id:fixture.ids.member,parent_id:item.id,
  }).select("id,customer_revision").single()));
  const expires = new Date(Date.now()+3600000).toISOString();
  const issue = (revision:number) => db.from("app_portal_links").insert({
    record_id:item.id,token_hash:randomUUID(),expires_at:expires,customer_revision:revision,
  });
  const reassign = async (customer:string) => first(must(await db.from("app_records")
    .update({customer_id:customer}).eq("id",item.id).select("customer_revision").single())).customer_revision;
  const activeLinks = async () => {
    const links=must(await db.from("app_portal_links").select("expires_at").eq("record_id",item.id)) ?? [];
    const now=Date.now();
    return links.filter(link=>Date.parse(link.expires_at)>now);
  };
  const message=(revision:number)=>db.rpc("app_record_portal_message",{
    p_record:item.id,p_revision:revision,p_message:"Synthetic message",
  });
  const linkedInvoice=(revision:number)=>db.rpc("app_issue_portal_link",{
    p_record:invoice.id,p_revision:invoice.customer_revision,p_hash:randomUUID(),p_expires:expires,
    p_source:item.id,p_source_revision:revision,
  });
  try {
    must(await issue(item.customer_revision));
    assert.equal((await activeLinks()).length,1);
    assert.ok((await guest.rpc("app_record_portal_message",{
      p_record:item.id,p_revision:item.customer_revision,p_message:"Synthetic message",
    })).error);
    must(await message(item.customer_revision));
    must(await linkedInvoice(item.customer_revision));
    const next = await reassign(fixture.ids.other);
    assert.equal((await activeLinks()).length,0);
    assert.match((await message(item.customer_revision)).error?.message ?? "",/STALE:/);
    assert.match((await linkedInvoice(item.customer_revision)).error?.message ?? "",/STALE:/);
    must(await issue(next));
    assert.equal((await activeLinks()).length,1);
    const returned = await reassign(fixture.ids.member);
    assert.ok(returned > next && next > item.customer_revision);
    assert.equal((await activeLinks()).length,0);
    assert.match((await issue(item.customer_revision)).error?.message ?? "",/STALE:/);
    must(await issue(returned));
    assert.equal((await activeLinks()).length,1);
  } finally {
    must(await db.from("app_records").delete().eq("id",invoice.id));
    must(await db.from("app_records").delete().eq("id",item.id));
  }
  console.log("✓ Guest grants, messages, and invoice-link creation follow current booking ownership");
}

{
  const booking = first(must(await db.from("app_records").insert({
    kind:"event",title:"Synthetic agreement handoff",status:"proposed",customer_id:fixture.ids.member,
    location_id:fixture.ids.site,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,amount_cents:50000,
    data:{spaces:[fixture.ids.space],deposit:10000},
  }).select("id").single()));
  const operator=first(must(await db.from("app_profiles").select("*").eq("role","owner").limit(1))) as Profile;
  const agreement = await saveRecord({
    kind:"agreement",title:"Synthetic customer agreement",data:{event:booking.id,terms:"Synthetic terms"},
  },operator);
  const hash = randomUUID();
  const proof = randomUUID();
  const issue = (version:number) => db.rpc("app_send_venue_agreement",{
    p_agreement:agreement.id,p_actor:null,p_version:version,p_digest:"synthetic terms",
    p_signers:[{role:"Customer",email:fixture.guestEmail,hash,url:"http://127.0.0.1/signing/test"}],
  });
  try {
    const issued = first(must(await issue(agreement.version))) as AppRecord;
    must(await db.from("app_records").update({customer_id:fixture.ids.other}).eq("id",booking.id));
    const saved=await saveRecord({id:issued.id,kind:issued.kind,title:issued.title,version:issued.version},operator);
    assert.equal(saved.customer_id,fixture.ids.member,"Saving an issued agreement keeps its original customer");
    assert.match((await issue(saved.version)).error?.message ?? "",/customer changed/i);
    assert.equal(must(await db.rpc("app_venue_signing_code",{
      p_token:hash,p_proof:proof,p_text:"Synthetic verification",
    })),"queued");
    assert.equal(must(await db.rpc("app_finish_venue_signing",{
      p_token:hash,p_proof:proof,p_name:"Synthetic Signer",p_decline:false,
    })),"recorded");
    const signed = first(must(await db.from("app_records").select("status,data").eq("id",agreement.id).single()));
    assert.equal(signed.status,"signed");
    assert.equal(signed.data.application_status,"needs_review");
    assert.equal(first(must(await db.from("app_records").select("status").eq("id",booking.id).single())).status,"proposed");
    assert.deepEqual(must(await db.from("app_records").select("id").eq("parent_id",booking.id).eq("kind","invoice")),[]);
  } finally {
    must(await db.from("app_venue_signers").delete().eq("agreement_id",agreement.id));
    must(await db.from("app_messages").delete().eq("record_id",agreement.id));
    must(await db.from("app_records").delete().eq("parent_id",booking.id));
    must(await db.from("app_records").delete().eq("id",booking.id));
  }
  console.log("✓ Signing records the issued agreement without applying it to a reassigned booking");
}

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
