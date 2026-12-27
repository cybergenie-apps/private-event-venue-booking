import { SigningPage } from "@/components/venue-signing";

export const metadata = {robots:{index:false,follow:false}};

export default async function Signing({params}:{params:Promise<{token:string}>}) {
  const {token}=await params;
  return <SigningPage token={token}/>;
}
