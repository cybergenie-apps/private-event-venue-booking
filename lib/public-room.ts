import type { AdminClient } from "./database";
import { must } from "./database";
import type { AppRecord } from "./model";
import { numberValue,stringValue } from "./model";
import { defaultZone } from "./records";
import { uuid } from "./validation";

export type PublicRoom = {
  id:string;locationId:string;room:string;venue:string;timezone:string;capacity:number;
  roomVersion:number;venueVersion:number;
};

export function roomContext(room:AppRecord|undefined,location:AppRecord|undefined):PublicRoom|null {
  if (room?.kind!=="space" || room.status!=="active" || location?.kind!=="location" ||
    location.status!=="active" || room.location_id!==location.id) return null;
  return {id:room.id,locationId:location.id,room:room.title,venue:location.title,
    timezone:stringValue(location.data.timezone)||defaultZone,capacity:numberValue(room.data.guest_capacity),
    roomVersion:room.version,venueVersion:location.version};
}

export async function publicRoom(db:AdminClient,id:string,published:boolean,venue?:string) {
  if (!uuid.safeParse(id).success) return null;
  let query=db.from("app_records").select("*").eq("id",id).eq("kind","space").eq("status","active");
  if (published) query=query.eq("data->>public","true");
  if (venue) query=query.eq("location_id",venue);
  const room=must(await query.maybeSingle()) as AppRecord|null;
  if (!room?.location_id) return null;
  const location=must(await db.from("app_records").select("*").eq("id",room.location_id)
    .eq("kind","location").eq("status","active").maybeSingle()) as AppRecord|null;
  return roomContext(room,location??undefined);
}
