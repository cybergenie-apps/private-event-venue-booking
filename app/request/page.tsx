import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { uuid } from "@/lib/validation";
import { defaultZone } from "@/lib/records";
import { privacyNoticeUrl } from "@/lib/consent";
import { admin } from "@/lib/database";
import { publicPageMetadata } from "@/lib/site-visibility";
import { publicRoom,type PublicRoom } from "@/lib/public-room";

export async function generateMetadata({searchParams}:{searchParams:Promise<Record<string,unknown>>}) {
  return publicPageMetadata("Request an event | Venue Booking",
    "Send an event inquiry or verify your email to request a published venue package.","/request",Object.keys(await searchParams).length>0);
}

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;offer?:string;pass?:string;space?:string;location?:string;starts?:string;ends?:string;guests?:string}>}) {
  const params=await searchParams;
  const location=uuid.safeParse(params.location);
  const space=uuid.safeParse(params.space);
  let room:PublicRoom|null=null;
  if (params.mode==="inquiry" && space.success && location.success) {
    try { room=await publicRoom(admin(),space.data,true,location.data); }
    catch { /* General inquiries remain available if room lookup fails. */ }
  }
  const handoff=params.mode==="inquiry" && typeof params.space==="string";
  const initialData=handoff?{
    starts_at:typeof params.starts==="string"?params.starts.slice(0,40):"",
    ends_at:typeof params.ends==="string"?params.ends.slice(0,40):"",
    guests:typeof params.guests==="string"?params.guests.slice(0,5):"20",
    ...(room?{location:room.locationId,requested_spaces:[room.id]}:{}),
  }:{};
  const initialOffer=uuid.safeParse(params.offer);
  return <><PublicHeader/><PublicRequest initialMode={params.mode} initialOffer={initialOffer.success?initialOffer.data:undefined}
    pass={params.pass} defaultZone={defaultZone} initialData={initialData} privacyUrl={privacyNoticeUrl()}
    room={room} handoffUnavailable={handoff&&!room} now={new Date().toISOString()}/></>;
}
