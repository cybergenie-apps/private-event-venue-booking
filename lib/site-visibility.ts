import type { Metadata } from "next";
import { isIP } from "node:net";

export const privateRobots={index:false,follow:false};
export const noIndexHeader="noindex, nofollow, noarchive";

export function publicIndexOrigin(env:Record<string,string|undefined>=process.env):string|null {
  if (env.APP_PUBLIC_INDEXING!=="true" || env.INTEGRATIONS_MODE==="demo" || env.NODE_ENV==="development" ||
    (env.VERCEL_ENV && env.VERCEL_ENV!=="production")) return null;
  try {
    const url=new URL(env.APP_URL??"");
    if (url.protocol!=="https:" || url.username || url.password || url.pathname!=="/" || url.search || url.hash ||
      !url.hostname.includes(".") || /^localhost\.?$/i.test(url.hostname) || url.hostname.endsWith(".local") || isIP(url.hostname)) return null;
    return url.origin;
  } catch { return null; }
}

export function publicPageMetadata(title:string,description:string,path:"/"|"/request",query=false):Metadata {
  const origin=query?null:publicIndexOrigin();
  return {title,description,robots:origin?{index:true,follow:true}:privateRobots,
    ...(origin?{alternates:{canonical:origin+path}}:{})};
}
