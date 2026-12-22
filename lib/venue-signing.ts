import { createHmac,randomInt } from "node:crypto";
import { z } from "zod";
import { admin,appOrigin,must } from "./database";
import { newToken,tokenHash } from "./intake";
import type { AppRecord,Profile } from "./model";
import { stringValue } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { AppError,parse,uuid } from "./validation";

const signedToken=z.string().min(32).max(120).regex(/^[a-zA-Z0-9_-]+$/);
const digest=z.string().regex(/^[0-9a-f]{64}$/);

function codeProof(token:string,code:string) {
  const secret=process.env.APP_LINK_SECRET;
  if (!secret || secret.length<32) throw new AppError("Configure the secure application link key.",503);
  return createHmac("sha256",secret).update(token+":"+code).digest("hex");
}

export async function sendVenueAgreement(profile:Profile,input:unknown) {
  assertOperator(profile);
  const body=parse(z.object({id:uuid,version:z.number().int().positive()}),input);
  const db=admin();
  const row=await recordById(db,body.id);
  assertReader(profile,row);
  if (row.kind!=="agreement" || row.version!==body.version || !["draft","out_for_signature"].includes(row.status) ||
    !row.parent_id || !row.customer_id) throw new AppError("Save an agreement with an event and customer first.",409);
  const customer=await recordById(db,row.customer_id);
  const contact=z.email().safeParse(customer.data.email);
  if (!contact.success) throw new AppError("Add an email address to the customer.");
  const signers=[{email:contact.data.toLowerCase(),role:"Customer"}];
  const countersigner=stringValue(row.data.countersigner).toLowerCase();
  if (countersigner) {
    if (countersigner===contact.data.toLowerCase()) throw new AppError("Use a different email address for the countersigner.");
    signers.push({email:z.email().parse(countersigner),role:"Venue"});
  }
  const terms=stringValue(row.data.terms);
  if (!terms.trim()) throw new AppError("Enter the agreement terms.");
  const destinations=signers.map(signer=>{
    const token=newToken();
    return {...signer,hash:tokenHash(token),url:appOrigin()+"/signing/"+token};
  });
  return must(await db.rpc("app_send_venue_agreement",{
    p_agreement:row.id,p_actor:profile.id,p_version:row.version,p_signers:destinations,
  }));
}

async function signer(token:string) {
  const db=admin();
  const data=must(await db.rpc("app_signer_current",{p_token:tokenHash(token)}));
  if (!data?.agreement_id || Date.parse(data.expires_at)<=Date.now()) throw new AppError("This signing link is no longer available.",404);
  return {db,data};
}

export async function viewVenueAgreement(value:unknown) {
  const token=parse(signedToken,value);
  const {db,data}=await signer(token);
  const item=await recordById(db,data.agreement_id) as AppRecord;
  if (item.kind!=="agreement" || item.status==="void") throw new AppError("This signing link is unavailable.",404);
  const document=must(await db.from("app_agreement_documents").select("digest,snapshot").eq("agreement_id",item.id).maybeSingle());
  if (!document) throw new AppError("Ask the venue for a current agreement.",409);
  const {snapshot}=document;
  return {title:snapshot.title,status:item.status,terms:snapshot.terms,
    summary:snapshot.summary,kind:snapshot.type,digest:document.digest,
    number:stringValue(item.data.document_number),role:data.signer_role,signed:data.signed_name,declined:!!data.declined_at,
    schedule:{start:snapshot.target.starts_at,end:snapshot.target.ends_at,zone:snapshot.target.timezone,rooms:snapshot.rooms},
    application:stringValue(item.data.application_status)};
}

export async function venueSigningAction(input:unknown) {
  const payload=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("code"),token:signedToken}),
    z.object({action:z.literal("sign"),token:signedToken,code:z.string().regex(/^\d{6}$/),name:z.string().trim().min(2).max(120),
      consent:z.literal(true),digest}),
    z.object({action:z.literal("decline"),token:signedToken,code:z.string().regex(/^\d{6}$/),digest}),
  ]),input);
  const db=admin();
  const hash=tokenHash(payload.token);
  if (payload.action==="code") {
    const code=String(randomInt(0,1000000)).padStart(6,"0");
    const result=must(await db.rpc("app_venue_signing_code",{
      p_token:hash,p_proof:codeProof(payload.token,code),p_text:"Your agreement verification code is "+code+". It expires in 10 minutes.",
    }));
    if (result!=="queued") throw new AppError(result==="wait"?"Wait a minute before requesting another code.":"This agreement is unavailable.",409);
    return {message:"A verification code was queued for the invited email address."};
  }
  const result=must(await db.rpc("app_finish_venue_signing",{
    p_token:hash,p_proof:codeProof(payload.token,payload.code),p_name:payload.action==="sign"?payload.name:"",
    p_decline:payload.action==="decline",p_digest:payload.digest,p_consent:payload.action==="sign" && payload.consent,
  }));
  if (result==="stale") throw new AppError("The schedule or agreement changed. Ask the venue for a current agreement.",409,"STALE");
  if (result==="invalid") throw new AppError("This code is invalid or expired. Request another code and try again.",409);
  return {message:result==="declined"?"Agreement declined.":"Your signature is recorded."};
}
