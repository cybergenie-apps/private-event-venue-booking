import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { AppError, uuid } from "@/lib/validation";
import { defaultZone } from "@/lib/records";
import { admin } from "@/lib/database";
import { stringValue } from "@/lib/model";
import { publishedRoomVenue } from "@/lib/venue-availability";
import { publicAlternates } from "@/lib/public-metadata";

export const metadata = {
  title:"Request a Private Event | Venue Booking",
  description:"Share your preferred date, guest count, and event plans, or reserve a published venue package.",
  alternates:publicAlternates("/request"),
};

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;offer?:string;pass?:string;space?:string;location?:string;starts?:string;ends?:string;guests?:string}>}) {
  const params = await searchParams;
  const location=uuid.safeParse(params.location);
  const space=uuid.safeParse(params.space);
  let initialData:Record<string,unknown>|undefined;
  let roomZone:string|undefined;
  let initialError:string|undefined;
  if (params.mode==="inquiry" && space.success && location.success) {
    const venue=await publishedRoomVenue(admin(),space.data,location.data).catch((error:unknown) => {
      if (error instanceof AppError && (error.status===404 || error.status===409)) return null;
      throw error;
    });
    initialData={starts_at:params.starts??"",ends_at:params.ends??"",guests:params.guests??"20"};
    if (venue) {
      initialData.location=venue.id;
      initialData.requested_spaces=[space.data];
      roomZone=stringValue(venue.data.timezone)||defaultZone;
    } else {
      initialError="This room is no longer available. Review the times before sending a general inquiry.";
    }
  }
  return <><PublicHeader/><PublicRequest initialMode={params.mode} initialOffer={params.offer} pass={params.pass}
    defaultZone={defaultZone} roomZone={roomZone} initialData={initialData} initialError={initialError}/></>;
}
