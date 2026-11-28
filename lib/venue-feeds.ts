import { createHash,randomBytes } from "node:crypto";
import { z } from "zod";
import { admin,appOrigin,must } from "./database";
import { valueArray,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { roomSections } from "./room-policy";
import { AppError,parse,uuid } from "./validation";
import { venueCalendar } from "./venue-calendar";

const feedMetadata="id,venue_id,room_id,expires_at,revoked_at";
const tokenHash=(token:string)=>createHash("sha256").update(token).digest("hex");

export async function listVenueFeeds(profile:Profile) {
  assertOperator(profile);
  return must(await admin().from("app_calendar_feeds").select(feedMetadata).eq("owner_id",profile.id)
    .is("revoked_at",null).gt("expires_at",new Date().toISOString()).order("expires_at",{ascending:false}).limit(100));
}

export async function editVenueFeed(profile:Profile,input:unknown) {
  assertOperator(profile);
  const db=admin();
  const form=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("issue"),venue:uuid,room:uuid.nullable().optional()}),
    z.object({action:z.literal("revoke"),id:uuid}),
  ]),input);
  if(form.action==="revoke") {
    must(await db.from("app_calendar_feeds").update({revoked_at:new Date().toISOString()})
      .eq("owner_id",profile.id).eq("id",form.id).is("revoked_at",null));
    return {revoked:true};
  }
  const venue=await recordById(db,form.venue);
  assertReader(profile,venue);
  if(venue.kind!=="location" || venue.status!=="active") throw new AppError("Choose an active venue.");
  if(form.room) {
    const room=await recordById(db,form.room);
    assertReader(profile,room);
    if(room.kind!=="space" || room.location_id!==venue.id || room.status!=="active") throw new AppError("Choose a room at this venue.");
  }
  const key=randomBytes(32).toString("base64url");
  must(await db.from("app_calendar_feeds").insert({owner_id:profile.id,venue_id:venue.id,room_id:form.room,token_hash:tokenHash(key)}));
  return {url:appOrigin()+"/api/calendar/feed?key="+key};
}

function download(body:string,filename:string) {
  return new Response(body,{headers:{"Content-Type":"text/calendar; charset=utf-8",
    "Content-Disposition":'inline; filename="'+filename+'"',"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
}
export async function venueCalendarInvite(profile:Profile,value:unknown) {
  assertOperator(profile);
  const row=await recordById(admin(),parse(uuid,value));
  assertReader(profile,row);
  if(row.kind!=="event" || !row.starts_at || !row.ends_at) throw new AppError("This event does not have a time.");
  return download(venueCalendar([row],"Venue Booking",true),"event.ics");
}
export async function readVenueFeed(value:unknown) {
  const key=parse(z.string().regex(/^[A-Za-z0-9_-]{43}$/),value);
  const db=admin();
  const feed=must(await db.from("app_calendar_feeds").select("owner_id,venue_id,room_id").eq("token_hash",tokenHash(key))
    .is("revoked_at",null).gt("expires_at",new Date().toISOString()).maybeSingle());
  if(!feed) throw new AppError("Calendar feed is unavailable.",404);
  const venue=await recordById(db,feed.venue_id);
  const owner=must(await db.from("app_profiles").select("*").eq("id",feed.owner_id).eq("active",true).maybeSingle()) as Profile|null;
  if(venue.status!=="active" || !owner || !["owner","manager","staff"].includes(owner.role)) {
    throw new AppError("Calendar feed is unavailable.",404);
  }
  assertReader(owner,venue);
  const clock=Date.now();
  const rows=must(await db.from("app_records").select("*").eq("kind","event").eq("location_id",venue.id)
    .in("status",["held","proposed","accepted","confirmed","completed","cancelled","expired"])
    .gte("starts_at",new Date(clock-30*86400000).toISOString()).lt("starts_at",new Date(clock+730*86400000).toISOString())
    .order("starts_at").limit(1000)) as AppRecord[];
  let roomLabel="";
  let selected=rows;
  if(feed.room_id) {
    const spaces=must(await db.from("app_records").select("*").eq("kind","space").eq("location_id",venue.id).limit(250)) as AppRecord[];
    const index=new Map(spaces.map(room=>[room.id,room]));
    const room=index.get(feed.room_id);
    if(!room || room.status!=="active") throw new AppError("Calendar feed is unavailable.",404);
    const sections=new Set(roomSections(room));
    selected=rows.filter(row=>valueArray(row.data.spaces).some(id=>{
      const booked=index.get(id);
      return booked && roomSections(booked).some(section=>sections.has(section));
    }));
    roomLabel=" · "+room.title;
  }
  return download(venueCalendar(selected,venue.title+roomLabel),"venue.ics");
}
