import type { MetadataRoute } from "next";
import { publicIndexOrigin } from "@/lib/site-visibility";

export const dynamic="force-dynamic";

export default function robots():MetadataRoute.Robots {
  const origin=publicIndexOrigin();
  if (!origin) return {rules:{userAgent:"*",disallow:"/"}};
  return {rules:{userAgent:"*",allow:["/$","/request$","/sitemap.xml","/_next/static/","/_next/image","/cyber-genie.png"],
    disallow:"/"},sitemap:origin+"/sitemap.xml"};
}
