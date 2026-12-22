import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { uuid } from "@/lib/validation";
import { privacyNoticeUrl } from "@/lib/consent";
import { defaultZone } from "@/lib/records";

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;offer?:string;pass?:string;space?:string;location?:string;starts?:string;ends?:string;guests?:string}>}) {
  const params = await searchParams;
  const location=uuid.safeParse(params.location);
  const space=uuid.safeParse(params.space);
  const initialData=params.mode==="inquiry"&&space.success&&location.success?
    {location:location.data,requested_spaces:[space.data],starts_at:params.starts??"",ends_at:params.ends??"",guests:params.guests??"20"}:{};
  return <><PublicHeader/><PublicRequest initialMode={params.mode} initialOffer={params.offer} pass={params.pass} defaultZone={defaultZone} initialData={initialData} privacyUrl={privacyNoticeUrl()}/></>;
}
