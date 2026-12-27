import { z } from "zod";
import { admin,must,type AdminClient } from "./database";
import type { AppRecord,Profile } from "./model";
import { numberValue,stringValue } from "./model";
import { assertOperator,assertReader,defaultZone,recordById } from "./records";
import { AppError,parse,toInstant,uuid } from "./validation";
import { roomSections,roomWindow } from "./room-policy";

export async function publishedRoomVenue(db:AdminClient,roomId:string,expectedVenue?:string) {
  try {
    const room=await recordById(db,roomId);
    if (room.kind==="space" && room.status==="active" && room.data.public===true && room.location_id &&
        (!expectedVenue || room.location_id===expectedVenue)) {
      const venue=await recordById(db,room.location_id);
      if (venue.kind==="location" && venue.status==="active") return venue;
    }
  } catch (error) {
    if (!(error instanceof AppError && error.code==="NOT_FOUND")) throw error;
  }
  throw new AppError("This room is no longer available. Review the times before sending a general inquiry.",409,"ROOM_UNAVAILABLE");
}

export async function findVenueSpaces(profile:Profile|null,input:unknown) {
  if(profile) assertOperator(profile);
  const form=parse(z.object({location:uuid,starts:z.string(),ends:z.string(),
    guests:z.coerce.number().int().min(1).max(10000),preference:z.string().trim().max(100)}),input);
  const db=admin();
  const venue=await recordById(db,form.location);
  if(profile)assertReader(profile,venue);
  if (venue.kind!=="location"||venue.status!=="active") throw new AppError("Choose a venue.");
  const zone=stringValue(venue.data.timezone)||defaultZone;
  const starts=toInstant(form.starts,zone);
  const ends=toInstant(form.ends,zone);
  if (!starts || !ends || Date.parse(ends)<=Date.parse(starts)) throw new AppError("Enter a start and an end in the correct order.");

  const spaces=must(await db.from("app_records").select("*").eq("kind","space").eq("status","active")
    .eq("location_id",venue.id).limit(250)) as AppRecord[];
  const clock=Date.now();
  const bySpace=new Map(spaces.map(room=>[room.id,room]));
  const candidates=spaces.filter(room=>(profile||room.data.public===true)&&numberValue(room.data.guest_capacity)>=form.guests)
    .flatMap(room=>{
      const sections=roomSections(room);
      const parts=sections.map(id=>bySpace.get(id));
      if(parts.some(part=>!part))return [];
      const windows=[room,...parts.filter((part):part is AppRecord=>!!part)].map(part=>roomWindow(part,starts,ends,zone,clock));
      if(windows.some(window=>window.blocked))return [];
      return [{room,sections,window:{begin:Math.min(...windows.map(window=>window.begin)),end:Math.max(...windows.map(window=>window.end))}}];
    });
  if (!candidates.length) return [];
  const locks=must(await db.from("app_allocations").select("resource_id,quantity,starts_at,ends_at")
    .in("resource_id",[...new Set(candidates.flatMap(entry=>entry.sections))])
    .lt("starts_at",new Date(Math.max(...candidates.map(entry=>entry.window.end))).toISOString())
    .gt("ends_at",new Date(Math.min(...candidates.map(entry=>entry.window.begin))).toISOString())
    .or("expires_at.is.null,expires_at.gt."+new Date(clock).toISOString())) as
    {resource_id:string;quantity:number;starts_at:string;ends_at:string}[];
  const preference=form.preference.toLocaleLowerCase();
  return candidates.filter(({sections,window})=>sections.every(id=>{
    const cap=numberValue(bySpace.get(id)?.data.capacity)||1;
    const occupied=locks.filter(lock=>lock.resource_id===id && Date.parse(lock.starts_at)<window.end && Date.parse(lock.ends_at)>window.begin);
    const points=[window.begin,...occupied.map(lock=>Math.max(Date.parse(lock.starts_at),window.begin))];
    return points.every(point=>occupied.filter(lock=>Date.parse(lock.starts_at)<=point && Date.parse(lock.ends_at)>point)
      .reduce((sum,lock)=>sum+lock.quantity,0)<cap);
  })).map(({room})=>({
      id:room.id,title:room.title,description:stringValue(room.data.description),capacity:numberValue(room.data.guest_capacity),
      matches:!!preference && (room.title+" "+stringValue(room.data.description)).toLocaleLowerCase().includes(preference),
    })).sort((a,b)=>Number(b.matches)-Number(a.matches) || a.capacity-b.capacity || a.title.localeCompare(b.title));
}
