import { SigningPage } from "@/components/venue-signing";

export default async function Signing({params}:{params:Promise<{token:string}>}) {
  const {token}=await params;
  return <SigningPage token={token}/>;
}
