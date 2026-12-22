import { admin,must } from "./database";
import { queueMessage } from "./messages";
import type { AppRecord } from "./model";
import { numberValue,stringValue } from "./model";
import { defaultZone,prepareRecord,recordById,writePrepared } from "./records";
import { AppError,venueDate } from "./validation";

export async function promoteVenueHolds() {
  const db=admin();
  const rows=must(await db.from("app_records").select("*").eq("kind","event").eq("status","tentative")
    .gt("starts_at",new Date().toISOString()).order("created_at").order("id").limit(100)) as AppRecord[];
  let promoted=0;
  for (const row of rows) {
    try {
      const prepared=await prepareRecord(db,{kind:row.kind,title:row.title,status:"held",version:row.version},row);
      const saved=await writePrepared(db,prepared,undefined,{origin:"hold_queue"});
      promoted++;
      if (saved.customer_id) {
        const contact=await recordById(db,saved.customer_id);
        if (contact.data.email && contact.data.identity_state!=="provisional") await queueMessage(saved,{channel:"email",subject:"A venue date is available",
          body:"Your requested booking is now on hold. Open the booking to see its current hold and follow up.",link:true,
          expectedHold:saved.hold_until??undefined,dedup:"venue-hold:"+saved.id+":"+saved.version});
      }
    } catch(error) {
      if (!(error instanceof AppError && ["CAPACITY","STALE","SCHEDULE","HOLD_EXPIRED"].includes(error.code))) throw error;
    }
  }
  return promoted;
}

export async function issueVenueInstallments() {
  const db=admin();
  const now=Date.now();
  const latestDate=new Date(now+14*3600000).toISOString().slice(0,10);
  const rows=must(await db.from("app_records").select("*").eq("kind","installment").eq("status","planned").lte("data->>due_on",latestDate)
    .order("data->>due_on").order("created_at").limit(60)) as AppRecord[];
  let posted=0;
  for (const row of rows) {
    if (!row.parent_id) continue;
    const event=await recordById(db,row.parent_id);
    if (!["accepted","confirmed","completed"].includes(event.status) ||
      stringValue(row.data.due_on)>venueDate(stringValue(event.data.timezone)||defaultZone,now)) continue;
    const choice=stringValue(row.data.calculation);
    const cents=choice==="Percent" ? Math.round(event.amount_cents*numberValue(row.data.percent)/100) :
      choice==="Remaining"?-1:row.amount_cents;
    try {
      must(await db.rpc("app_issue_venue_invoice",{
        p_event:event.id,p_actor:null,p_stage:"installment",p_key:row.id,p_due:row.data.due_on,
        p_extra:cents,p_description:row.title,p_scheduled:false,
      }));
      must(await db.from("app_records").update({status:"issued",version:row.version+1,updated_at:new Date().toISOString()})
        .eq("id",row.id).eq("version",row.version));
      posted++;
    } catch(error) {
      if (!(error instanceof AppError && error.code==="PAYMENT")) throw error;
    }
  }
  return posted;
}
