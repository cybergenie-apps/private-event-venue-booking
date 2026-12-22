import { randomBytes } from "node:crypto";
import { NextResponse,type NextRequest } from "next/server";
import { noIndexHeader,publicIndexOrigin } from "./lib/site-visibility";

export function proxy(request:NextRequest) {
  const path=request.nextUrl.pathname;
  const publicPage=path==="/" || path==="/request";
  const appPage=publicPage || ["/workspace","/sign-in","/portal","/signing"].some(prefix=>
    path===prefix || path.startsWith(prefix+"/"));
  const origin=publicIndexOrigin();
  const canonicalHost=origin?new URL(origin).host:null;
  const https=request.nextUrl.protocol==="https:" || request.headers.get("x-forwarded-proto")==="https";
  const indexable=!!origin && publicPage && !request.nextUrl.search && https &&
    (request.nextUrl.origin===origin || request.headers.get("host")===canonicalHost);
  const embed=path==="/embed";
  const headers=new Headers(request.headers);
  let policy="frame-ancestors 'none'";
  if (appPage) {
    const nonce=randomBytes(18).toString("base64");
    const development=process.env.NODE_ENV==="development";
    policy=[
      "default-src 'self'",
      "script-src 'self' 'nonce-"+nonce+"' 'strict-dynamic'"+(development?" 'unsafe-eval'":""),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'"+(development?" ws: wss:":""),
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");
    headers.set("Content-Security-Policy",policy);
    headers.set("x-nonce",nonce);
  }
  const response=appPage?NextResponse.next({request:{headers}}):NextResponse.next();
  if (!embed) {
    response.headers.set("Content-Security-Policy",policy);
    response.headers.set("X-Frame-Options","DENY");
  }
  response.headers.set("X-Robots-Tag",indexable?"index, follow":noIndexHeader);
  // Nonces and access-controlled responses require a fresh document.
  if (appPage || !indexable) response.headers.set("Cache-Control","private, no-store");
  return response;
}

export const config={matcher:["/((?!_next/static|_next/image|favicon.ico|cyber-genie.png).*)"]};
