import { z } from "zod";
import { admin,first,must } from "./database";
import { newToken,portalRecord,tokenHash } from "./intake";
import { queueMessage } from "./messages";
import type { AppRecord,Profile } from "./model";
import { numberValue,stringValue } from "./model";
import { assertOperator,assertReader,defaultZone,recordById } from "./records";
import { AppError,moneyCents,parse,uuid,venueDate } from "./validation";

export async function issueVenueInvoice(input:unknown,profile:Profile) {
  assertOperator(profile);
  const body=parse(z.object({event:uuid,request:uuid,stage:z.enum(["deposit","balance","extra"]),
    amount:z.string().max(15),description:z.string().trim().max(150),due:z.string().date(),scheduled:z.boolean()}),input);
  const db=admin();
  const event=await recordById(db,body.event);
  assertReader(profile,event);
  return first(must(await db.rpc("app_issue_venue_invoice",{
    p_event:event.id,p_actor:profile.id,p_stage:body.stage,p_key:body.request,p_due:body.due,
    p_extra:body.stage==="extra"?moneyCents(body.amount):0,p_description:body.description,p_scheduled:body.scheduled,
  })) as AppRecord|AppRecord[]);
}

export async function venueInvoiceLink(sourceToken:string,id:string) {
  const db=admin();
  const event=await portalRecord(db,sourceToken);
  const invoice=await recordById(db,id);
  if (event.kind!=="event" || invoice.kind!=="invoice" || invoice.parent_id!==event.id ||
    event.customer_id!==invoice.customer_id || !["open","overdue","paid"].includes(invoice.status)) {
    throw new AppError("This invoice is unavailable.",404);
  }
  const token=newToken();
  must(await db.rpc("app_issue_guest_link",{p_record:invoice.id,p_version:invoice.version,p_hash:tokenHash(token),
    p_expires:new Date(Date.now()+20*60000).toISOString(),p_source:tokenHash(sourceToken)}));
  return {url:"/portal/"+token};
}

export async function processVenueInvoices() {
  const db=admin();
  const rows=must(await db.from("app_records").select("*").eq("kind","invoice").in("status",["scheduled","open","overdue"])
    .order("created_at").limit(250)) as AppRecord[];
  let issued=0;
  for (let row of rows) {
    const due=stringValue(row.data.due_on);
    if (!due || !row.customer_id) continue;
    const localToday=venueDate(stringValue(row.data.timezone)||defaultZone);
    if (due>localToday) continue;
    const status=due===localToday?"open":"overdue";
    if (row.status!==status) {
      const updated=must(await db.from("app_records").update({
        status,version:row.version+1,updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("version",row.version).select("*").maybeSingle()) as AppRecord|null;
      if (!updated) continue;
      if (row.status==="scheduled") issued++;
      row=updated;
    }
    if (row.amount_cents<=numberValue(row.data.paid_cents) || row.data.payment_status==="needs_review" ||
      !must(await db.rpc("app_invoice_checkout_ready",{p_record:row.id}))) continue;
    if (!row.customer_id) continue;
    const contact=await recordById(db,row.customer_id);
    if (!contact.data.email) continue;
    const days=Math.floor((Date.parse(localToday)-Date.parse(due))/86400000);
    const offsets=stringValue(row.data.reminder_offsets || "0,7").split(/[\s,]+/).filter(Boolean).map(Number);
    const step=offsets.filter(offset=>offset<=days).sort((a,b)=>b-a)[0];
    if (step==null || row.data.send_reminders!==true) continue;
    try { await queueMessage(row,{channel:"email",subject:row.title+" is "+(days===0?"due today":"past due"),
      body:"The invoice for your venue booking still has a balance. Open the invoice for details and payment.",link:true,
      invoiceDue:due,dedup:"venue-invoice:"+row.id+":"+due+":"+step}); }
    catch(error) { if (!(error instanceof AppError && ["STALE","ACCESS"].includes(error.code))) throw error; }
  }
  return issued;
}
