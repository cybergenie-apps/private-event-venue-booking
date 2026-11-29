import { createHash } from "node:crypto";
import type { Profile } from "./model";
import { stringValue } from "./model";
import { admin,must } from "./database";
import { assertOperator,assertReader,defaultZone,draftFor,entityFor,prepareRecord,recordById } from "./records";
import { AppError } from "./validation";
import { weeklyOccurrences,type RepeatResult } from "./weekly-occurrences";

const copyFields=["customer","location","spaces","guests","occasion","assignee","production"];

function repeatId(source:string,day:string) {
  const hash=createHash("sha256").update("venue-repeat:"+source+":"+day).digest("hex");
  return hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
}

export async function repeatVenueEvent(profile:Profile,id:string,version:number,count:number) {
  assertOperator(profile);
  const db=admin();
  const source=await recordById(db,id);
  assertReader(profile,source);
  if(source.kind!=="event"||source.status!=="confirmed"||!source.starts_at||!source.ends_at||Date.parse(source.starts_at)<=Date.now())
    throw new AppError("Choose a confirmed, upcoming event with a reserved room.",409,"SCHEDULE");
  if(source.version!==version)throw new AppError("Reopen this event before creating copies.",409,"STALE");
  const zone=stringValue(source.data.timezone)||defaultZone;
  const data=Object.fromEntries(Object.entries(source.data).filter(([key])=>copyFields.includes(key)));
  const draft=draftFor(entityFor("event"),"event",data,source.title);
  const entries=await Promise.all(weeklyOccurrences(source.starts_at,source.ends_at,zone,count).map(async slot=>{
    if(slot.issue)return {day:slot.day,issue:slot.issue};
    const id=repeatId(source.id,slot.day);
    try {
      const prepared=await prepareRecord(db,{...draft,id,status:"confirmed",
        data:{...draft.data,starts_at:slot.startsAt,ends_at:slot.endsAt}},undefined,profile);
      return {day:slot.day,row:prepared.row,resources:prepared.resources};
    } catch (error) {
      if(!(error instanceof AppError)||error.status===403||error.status>=500)throw error;
      return {day:slot.day,issue:error.message};
    }
  }));
  return must(await db.rpc("app_repeat_venue_event",{p_actor:profile.id,p_source:id,p_version:version,p_copies:entries})) as RepeatResult[];
}
