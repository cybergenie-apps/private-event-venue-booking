import type { MetadataRoute } from "next";
import { publicIndexOrigin } from "@/lib/site-visibility";

export default function sitemap():MetadataRoute.Sitemap {
  const origin=publicIndexOrigin();
  return origin?[{url:origin+"/"},{url:origin+"/request"}]:[];
}
