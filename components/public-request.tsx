"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { definition } from "@/lib/definition";
import type { AppDefinition, Intake, PublicOffer } from "@/lib/model";
import { numberValue,stringValue } from "@/lib/model";
import type { PublicRoom } from "@/lib/public-room";
import { localInput } from "@/lib/validation";
import { ApiError,defaultValue, displayDate, Failure, FieldInput, Glyph, messageOf, Money, requestJson, sendFile } from "./ui";

const app:AppDefinition = definition;
type CatalogResponse = {
  catalog:Record<string,PublicOffer[]>;
  options:{id:string;kind:string;activity:string;title:string;amount:number}[];
  verificationAvailable:boolean;
};

export function PublicRequest({initialMode,initialOffer,pass,defaultZone,initialData,privacyUrl,room,handoffUnavailable,now}:{initialMode?:string;initialOffer?:string;pass?:string;defaultZone:string;initialData?:Record<string,unknown>;privacyUrl?:string|null;room?:PublicRoom|null;handoffUnavailable?:boolean;now:string}) {
  const router = useRouter();
  const [mode,setMode] = useState<Intake>(app.intake.find((item) => item.key === initialMode) ?? app.intake[0]);
  const [catalog,setCatalog] = useState<CatalogResponse|null>(null);
  const [catalogError,setCatalogError]=useState("");
  const [catalogAttempt,setCatalogAttempt]=useState(0);
  const [verificationUnavailable,setVerificationUnavailable]=useState(false);
  const [offer,setOffer] = useState(initialOffer ?? "");
  const [name,setName] = useState("");
  const [email,setEmail] = useState("");
  const [phone,setPhone] = useState("");
  const [consent,setConsent] = useState(false);
  const [waitlist,setWaitlist] = useState(true);
  const [data,setData] = useState<Record<string,unknown>>(initialData??{});
  const [file,setFile] = useState<File|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [savedLink,setSavedLink] = useState("");
  const requestId = useRef<string|null>(null);
  const [verification,setVerification]=useState(false);
  const [code,setCode]=useState("");
  const [notice,setNotice]=useState("");
  const codeInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(verification)codeInput.current?.focus();},[verification]);
  function resetSubmission() {
    requestId.current=null;
    setVerification(false);setCode("");setNotice("");
  }
  function selectMode(item:Intake) {
    if (item.key===mode.key) return;
    setMode(item);setOffer("");setSavedLink("");setError("");resetSubmission();
    setData(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>item.fields.includes(key))));
  }

  useEffect(() => {
    let current = true;
    requestJson<CatalogResponse>("public").then((value) => {if (current) setCatalog(value);})
      .catch((error) => {if (current) setCatalogError(messageOf(error));});
    return () => {current = false;};
  },[catalogAttempt]);

  const entity = app.entities.find((item) => item.key === mode.kind)!;
  const offers = catalog?.catalog[mode.key] ?? [];
  const selected = offers.find((item) => item.id === offer);
  const selectedRoom=mode.kind==="inquiry" && room && Array.isArray(data.requested_spaces) && data.requested_spaces.includes(room.id)?room:null;
  const timezone=stringValue(selected?.detail.timezone)||selectedRoom?.timezone||defaultZone;
  const limit=mode.key==="package" && selected?numberValue(selected.detail.guest_capacity):selectedRoom?.capacity;
  const fields=entity.fields.filter(field=>mode.fields.includes(field.key)&&!["location","requested_spaces"].includes(field.key))
    .map(field=>({
      ...field,
      ...(mode.key==="package" && field.type==="datetime"?{required:true}:{}),
      ...(field.key==="guests" && limit!=null?{max:limit}:{}),
    }));
  const optionChoices = (kind:string) => (catalog?.options ?? []).filter((item) => item.kind === kind && item.activity === selected?.detail.activity)
    .map((item) => ({id:item.id,title:item.title+" · "+Money(item.amount)}));

  async function submit(event:FormEvent) {
    event.preventDefault();
    await send(false);
  }
  async function send(resend:boolean) {
    setError("");setBusy(true);
    requestId.current ??= crypto.randomUUID();
    const withDefaults = Object.fromEntries(fields.map((field) => [field.key,data[field.key] ?? defaultValue(field)]));
    try {
      const result = await requestJson<{portal:string}|{verification:"required";expiresAt:string}>("intake",{
        requestId:requestId.current,mode:mode.key,offer:mode.catalog?offer || undefined:undefined,name,email,phone,smsConsent:consent,
        offerRevision:mode.key==="package"?selected?.revision:undefined,
        verificationCode:verification&&!resend?code:undefined,
        data:{...withDefaults,...(mode.kind==="inquiry"?{location:data.location,requested_spaces:data.requested_spaces}:{})},waitlist,passToken:mode.pass ? pass : undefined,
      });
      if ("verification" in result) {
        setVerification(true);setCode("");
        setNotice("Check your email for the six-digit code. Delivery can take a few minutes. The code expires after 15 minutes.");
        return;
      }
      if (file) {
        try { await sendFile(file,{token:result.portal.split("/").at(-1)}); }
        catch {
          setSavedLink(result.portal);setError("Your request was saved. Open it to try attaching the photo again.");
          return;
        }
      }
      router.push(result.portal);
    } catch (error) {
      if (error instanceof ApiError && error.code==="VERIFY_UNAVAILABLE") setVerificationUnavailable(true);
      if (mode.key==="package" && error instanceof ApiError && ["STALE","OFFER"].includes(error.code??"")) {
        resetSubmission();setOffer("");setCatalog(null);setCatalogError("");setCatalogAttempt(value=>value+1);
      }
      setError(messageOf(error));
    }
    finally { setBusy(false); }
  }

  return <main className="public-frame public-flow">
    <div className="flow-intro">
      <Link className="back-link" href="/"><Glyph name="left" size={15}/> {app.title}</Link>
      <h1>{mode.label}</h1>
      <p>{mode.description}</p>
      {app.intake.length > 1 ? <div className="tab-list" aria-label="Choose a request type">
        {app.intake.map((item) => <button type="button" key={item.key} aria-pressed={mode.key === item.key}
          className={mode.key === item.key ? "selected" : ""} onClick={() => {
            selectMode(item);
          }}>{item.label}</button>)}
      </div> : null}
      {pass && mode.pass ? <p className="notice">A membership or class pass is linked. Use the email on that pass.</p> : null}
      {mode.kind==="inquiry" && handoffUnavailable?<p className="notice">The requested room is unavailable. You can still send an inquiry.</p>:null}
      {error && !verification ? <Failure>{error}</Failure> : null}
      {savedLink ? <Link className="button primary" href={savedLink}>Open saved request</Link> : null}
    </div>
    <form className="panel request-form" onSubmit={submit}>
      {mode.catalog ? <fieldset className="catalog-group">
        <legend>{mode.catalogLabel}</legend>
        {!catalog && !catalogError ? <p className="muted" role="status">Loading availability…</p> : null}
        {catalogError?<div><Failure>{catalogError}</Failure><button type="button" className="button subtle"
          onClick={()=>{setCatalogError("");setVerificationUnavailable(false);setCatalogAttempt(value=>value+1);}}>Retry availability</button></div>:null}
        {(verificationUnavailable || catalog?.verificationAvailable===false) && mode.key==="package" ? <div className="notice">
          <p>Email verification is unavailable. The venue can help with an inquiry.</p>
          <button type="button" className="button subtle" onClick={()=>selectMode(app.intake[0])}>Send an inquiry instead</button>
        </div>:null}
        {catalog && !offers.length ? <p className="empty-inline">There are no public options available right now.</p> : null}
        {offers.map((item) => <label key={item.id} className={"offer"+(offer === item.id ? " chosen" : "")}>
          <input type="radio" name="offer" value={item.id} checked={offer === item.id} required
            onChange={() => {setOffer(item.id);resetSubmission();setError("");}}/>
          <span><strong>{item.title}</strong>
            {item.starts_at ? <small>{displayDate(item.starts_at,stringValue(item.detail.timezone))}</small> : null}
            {item.description ? <small>{item.description}</small> : null}</span>
          {item.amount_cents ? <span className="offer-price">{Money(item.amount_cents)}</span>:null}
        </label>)}
      </fieldset>:null}
      <div className="subhead"><h2>Contact details</h2></div>
      <div className="form-grid">
        <label className="field"><span>Name <span className="required" aria-hidden="true">*</span></span><input aria-label="Name" value={name} autoComplete="name" required maxLength={120} onChange={(event) => {setName(event.target.value);resetSubmission();}}/></label>
        <label className="field"><span>Email <span className="required" aria-hidden="true">*</span></span><input aria-label="Email" value={email} type="email" autoComplete="email" required maxLength={254} onChange={(event) => {setEmail(event.target.value);resetSubmission();}}/></label>
        <label className="field"><span>Mobile number (optional)</span><input value={phone} type="tel" autoComplete="tel" maxLength={35} onChange={(event) => {setPhone(event.target.value);resetSubmission();}}/></label>
        <label className="toggle-line"><input type="checkbox" checked={consent} onChange={(event) => {setConsent(event.target.checked);resetSubmission();}}/>
          <span>Text me about this request<small>Message and data rates may apply. Reply STOP to opt out.</small></span>
        </label>
        {privacyUrl?<p className="muted wide"><Link href={privacyUrl} target="_blank" rel="noopener noreferrer">Venue privacy notice</Link></p>:null}
      </div>
      {fields.length ? <div className="subhead"><h2>Request details</h2></div> : null}
      {selectedRoom?<div className="notice">
        <strong>{selectedRoom.room} · {selectedRoom.venue}</strong><p>Up to {selectedRoom.capacity} guests · Times shown in {timezone.replaceAll("_"," ")}.</p>
        <button className="text-button" type="button" onClick={()=>{setData(previous=>({...previous,location:undefined,requested_spaces:[]}));resetSubmission();}}>Request a different room</button>
      </div>:null}
      {selected?.detail.venue_name?<div className="notice"><strong>{String(selected.detail.room_name)} · {String(selected.detail.venue_name)}</strong>
        <p>Up to {limit} guests · Times shown in {timezone.replaceAll("_"," ")}.</p></div>:null}
      <div className="form-grid">
        {fields.map((field) => <FieldInput key={field.key} field={field} timezone={timezone}
          minDateTime={field.type==="datetime"?field.key==="ends_at" && typeof data.starts_at==="string" && data.starts_at?
            data.starts_at:localInput(now,timezone):undefined}
          choices={field.key === "tier"||field.key === "addons" ? optionChoices(field.target ?? "") : undefined}
          value={data[field.key] ?? defaultValue(field)} change={(value) => {setData((previous) => ({...previous,[field.key]:value}));resetSubmission();}}/>)}
        {mode.waitlist ? <label className="toggle-line wide"><input type="checkbox" checked={waitlist}
          onChange={(event) => setWaitlist(event.target.checked)}/><span>Join the waitlist if this time is full</span></label> : null}
        {mode.kind === "ticket" ? <label className="field wide"><span>Photo (optional)</span>
          <input type="file" aria-label="Photo (optional)" aria-describedby="ticket-photo-help" accept="image/png,image/jpeg,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)}/>
          <small id="ticket-photo-help">Use a photo smaller than 4 MB.</small></label> : null}
      </div>
      {!selectedRoom && !selected?.detail.venue_name && fields.some((field) => field.type === "datetime") ? <p className="muted">Times shown in {timezone.replaceAll("_"," ")}.</p> : null}
      {verification?<section className="panel-gap">
        {notice?<p className="notice" role="status">{notice}</p>:null}
        {error?<Failure>{error}</Failure>:null}
        <label className="field"><span>Email verification code <span className="required" aria-hidden="true">*</span></span><input ref={codeInput} aria-label="Email verification code" value={code} onChange={event=>setCode(event.target.value)}
          inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6}/></label>
      </section>:null}
      <div className="actions">
        <button className="button primary" type="submit" disabled={busy || !!savedLink || !!mode.catalog && !selected ||
          mode.key==="package" && (verificationUnavailable || catalog?.verificationAvailable===false)}>
          {busy ? "Saving…" : verification ? "Verify and hold package" : mode.key==="package"?"Email verification code":mode.button}<Glyph name="right" size={17}/>
        </button>
        {verification?<button type="button" className="button subtle" disabled={busy} onClick={()=>void send(true)}>Send another code</button>:null}
      </div>
    </form>
  </main>;
}
