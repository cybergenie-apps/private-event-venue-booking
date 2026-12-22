import { PublicHeader } from "@/components/branding";
import { workspaceDestination } from "@/lib/auth-return";
import { SignIn } from "@/components/sign-in";

export const dynamic = "force-dynamic";
export const metadata={title:"Sign in | Venue Booking",robots:{index:false,follow:false}};

export default async function SignInPage({searchParams}:{searchParams:Promise<{expired?:string;next?:string}>}) {
  const params=await searchParams;
  return <><PublicHeader/><SignIn google={process.env.GOOGLE_SIGN_IN_ENABLED === "true"} expired={params.expired === "1"}
    returnTo={workspaceDestination(params.next)}/></>;
}
