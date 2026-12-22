import type { EmailOtpType } from "@supabase/supabase-js";
import { authClient,takeAuthReturn } from "@/lib/http";
import { workspaceSignIn } from "@/lib/auth-return";
import { appOrigin } from "@/lib/database";

const types = new Set(["email","invite","magiclink","recovery","signup","email_change"]);

export async function GET(request:Request) {
  const origin = appOrigin();
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const hash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const destination=await takeAuthReturn();
  const auth = await authClient();
  if (code) {
    const result = await auth.auth.exchangeCodeForSession(code);
    if (!result.error) return Response.redirect(origin+destination,303);
  } else if (hash && type && types.has(type)) {
    const result = await auth.auth.verifyOtp({token_hash:hash,type:type as EmailOtpType});
    if (!result.error) return Response.redirect(origin+destination,303);
  }
  return Response.redirect(origin+workspaceSignIn(destination,true),303);
}
