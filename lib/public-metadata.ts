import type { Metadata } from "next";

export function publicAlternates(path:"/"|"/request",configured=process.env.APP_URL):Metadata["alternates"] {
  const origin=URL.parse(configured??"");
  if (origin?.protocol!=="https:" || origin.username || origin.password) return undefined;
  return {canonical:new URL(path,origin.origin).href};
}
