import { z } from "zod";
import { admin,must } from "./database";
import { stringValue,type Profile } from "./model";
import { assertManager,assertReader,defaultZone,recordById } from "./records";
import { AppError,moneyCents,parse,toInstant,uuid } from "./validation";

async function eventContext(profile:Profile,id:string) {
  assertManager(profile);
  const db=admin();
  const event=await recordById(db,id);
  assertReader(profile,event);
  if(event.kind!=="event")throw new AppError("Select an event.");
  return {db,event};
}
export async function venueBatchReceipts(profile:Profile,id:string) {
  const {db,event}=await eventContext(profile,id);
  return must(await db.from("app_venue_receipts").select("id,received_at,tender,reference,reversed_at,request_rows")
    .eq("event_id",event.id).order("received_at",{ascending:false}).limit(100));
}
export async function postVenueBatchReceipt(profile:Profile,input:unknown) {
  const body=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("post"),event:uuid,receipt:uuid,received:z.iso.date(),reference:z.string().trim().max(180),
      tender:z.enum(["cash","check","bank","other"]),rows:z.array(z.object({id:uuid,amount:z.string().max(15)})).min(1).max(30)}),
    z.object({action:z.literal("reverse"),event:uuid,receipt:uuid,reason:z.string().trim().min(2).max(400)}),
  ]),input);
  const {db,event}=await eventContext(profile,body.event);
  if(body.action==="reverse") return {id:must(await db.rpc("app_reverse_venue_receipt",
    {p_user:profile.id,p_event:event.id,p_receipt:body.receipt,p_reason:body.reason}))};
  const rows=body.rows.map(row=>({id:row.id,cents:moneyCents(row.amount)})).filter(row=>row.cents>0).sort((a,b)=>a.id.localeCompare(b.id));
  if(!rows.length || new Set(rows.map(row=>row.id)).size!==rows.length)throw new AppError("Enter one amount for each invoice receiving part of this payment.");
  return {id:must(await db.rpc("app_post_venue_receipt",{p_user:profile.id,p_event:event.id,p_receipt:body.receipt,
    p_received:toInstant(body.received+"T12:00",stringValue(event.data.timezone)||defaultZone),
    p_tender:body.tender,p_reference:body.reference,p_rows:rows}))};
}
