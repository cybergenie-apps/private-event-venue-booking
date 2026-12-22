import { uuid } from "./validation";

export function workspaceDestination(value:unknown):string {
  if (typeof value!=="string") return "/workspace";
  const match=/^\/workspace(?:\?record=([0-9a-fA-F-]+))?$/.exec(value);
  return match?.[1] && uuid.safeParse(match[1]).success ? "/workspace?record="+match[1] : "/workspace";
}

export function workspaceSignIn(value:unknown,expired=false) {
  const destination=workspaceDestination(value);
  const query=new URLSearchParams();
  if (expired) query.set("expired","1");
  if (destination!=="/workspace") query.set("next",destination);
  return "/sign-in"+(query.size?"?"+query.toString():"");
}
