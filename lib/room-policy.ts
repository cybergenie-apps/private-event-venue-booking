import type { AppRecord } from "./model";
import { numberValue,stringValue,valueArray } from "./model";
import { localInput } from "./validation";

export function roomWindow(room:AppRecord,starts:string,ends:string,zone:string,clock:number) {
  const localStart=localInput(starts,zone),localEnd=localInput(ends,zone);
  const duration=(Date.parse(ends)-Date.parse(starts))/60000;
  const blackouts=new Set(stringValue(room.data.blackout_dates).split(/\s+/).filter(Boolean));
  const before=numberValue(room.data.setup_minutes),after=numberValue(room.data.cleanup_minutes);
  const opening=stringValue(room.data.opens_at),closing=stringValue(room.data.closes_at);
  const min=numberValue(room.data.min_minutes),max=numberValue(room.data.max_minutes);
  const lead=numberValue(room.data.min_lead_hours);
  const day=localStart.slice(0,10);
  const days=(Date.parse(localEnd.slice(0,10))-Date.parse(day))/86400000;
  const hasBlackout=[...blackouts].some(block=>block>=day && block<=localEnd.slice(0,10));
  const blocked=hasBlackout || (min>0 && duration<min) || (max>0 && duration>max) ||
    (lead>0 && Date.parse(starts)<clock+lead*3600000) ||
    (!!opening && localStart.slice(11,16)<opening) ||
    (!!closing && (days>0 || localEnd.slice(11,16)>closing));
  return {blocked,begin:Date.parse(starts)-before*60000,end:Date.parse(ends)+after*60000};
}

export function roomSections(room:AppRecord) {
  const sections=valueArray(room.data.sections);
  return sections.length?sections:[room.id];
}
