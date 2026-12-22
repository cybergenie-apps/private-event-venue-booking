"use client";

import { useEffect,useState,type FormEvent } from "react";
import { definition } from "@/lib/definition";
import type { RecordData } from "@/lib/model";
import { numberValue } from "@/lib/model";
import { displayContractDate,displayDetail,Failure,lineItems,Money,messageOf,requestJson,Status } from "./ui";

type SigningData={title:string;status:string;terms:string;summary:string;kind:string;role:string;
  digest:string;number:string;signed:string|null;declined:boolean;application:string;
  schedule:{start:string|null;end:string|null;zone:string;rooms:string[];venue?:string|null};
  proposal?:{title:string;amount_cents:number;data:RecordData}|null};

export function SigningPage({token}:{token:string}) {
  const [agreement,setAgreement]=useState<SigningData>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const endpoint="signing?token="+encodeURIComponent(token);
  useEffect(()=>{
    let active=true;
    requestJson<SigningData>(endpoint).then(value=>{if(active)setAgreement(value);}).catch(error=>{
      if(active)setError(messageOf(error));
    });
    return ()=>{active=false;};
  },[endpoint]);
  async function action(type:"code"|"sign"|"decline",form?:FormData) {
    setBusy(true);setError("");setNotice("");
    try {
      const outcome=await requestJson<{message:string}>("signing",{
        action:type,token,digest:agreement?.digest,code:form?.get("code"),name:form?.get("name"),consent:form?.get("consent")==="on",
      });
      setNotice(outcome.message);
      if(type!=="code")setAgreement(await requestJson<SigningData>(endpoint));
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    const submitter=(event.nativeEvent as SubmitEvent).submitter;
    void action(submitter?.getAttribute("value")==="decline"?"decline":"sign",data);
  }

  return <main className="print-frame">
    {error?<Failure>{error}</Failure>:null}
    {notice?<p role="status" className="notice">{notice}</p>:null}
    {agreement ? <article className="print-paper">
      <p className="eyebrow">Venue Booking · {agreement.kind}{agreement.number?" · "+agreement.number:""}</p>
      <div className="section-heading"><h1>{agreement.title}</h1><Status value={agreement.status}/></div>
      {agreement.summary?<p>{agreement.summary}</p>:null}
      {agreement.schedule.start?<section className="panel-gap">
        <h2>{agreement.kind==="Addendum"?"Proposed schedule":"Event schedule"}</h2>
        {agreement.schedule.venue?<p>{agreement.schedule.venue}</p>:null}
        <p>{displayContractDate(agreement.schedule.start,agreement.schedule.zone)}
          {agreement.schedule.end?" – "+displayContractDate(agreement.schedule.end,agreement.schedule.zone):""} ({agreement.schedule.zone})</p>
        {agreement.schedule.rooms.length?<p>Rooms: {agreement.schedule.rooms.join(", ")}</p>:null}
      </section>:null}
      {agreement.proposal?<section className="panel-gap">
        <h2>Booking proposal</h2>
        <p>{agreement.proposal.title}</p>
        <dl className="read-grid">{definition.entities.find(entity=>entity.key==="event")?.fields
          .filter(field=>!["spaces","starts_at","ends_at","line_items","deposit"].includes(field.key) &&
            agreement.proposal?.data[field.key]!=null && agreement.proposal.data[field.key]!=="")
          .map(field=><div key={field.key} className={field.type==="textarea"?"wide":""}>
            <dt>{field.label}</dt><dd>{displayDetail(field,agreement.proposal!.data[field.key],agreement.schedule.zone)}</dd>
          </div>)}</dl>
        {lineItems(agreement.proposal.data.line_items).map((line,index)=><p key={index}>{line.description} × {line.quantity} · {Money(line.unit_cents*line.quantity)}</p>)}
        <div className="totals"><div><span>Booking total</span><strong>{Money(agreement.proposal.amount_cents)}</strong></div>
          <div><span>Deposit</span><strong>{Money(numberValue(agreement.proposal.data.deposit))}</strong></div></div>
      </section>:null}
      <h2>Agreement terms</h2><p className="v1-agreement-terms">{agreement.terms}</p>
      {agreement.digest?<small>Document reference {agreement.digest.slice(0,16)}</small>:null}
      {agreement.signed?<div className="panel-gap"><p>Signed by {agreement.signed} · {agreement.role}</p>
        <button className="button subtle" type="button" onClick={()=>window.print()}>Print or save PDF</button></div>:null}
      {agreement.application==="needs_review"?<p className="notice">The venue is reviewing the requested schedule change.</p>:null}
      {!agreement.signed && !agreement.declined && agreement.status==="out_for_signature" ? <div className="panel-gap">
        <button className="button subtle" type="button" disabled={busy} onClick={()=>action("code")}>Email my verification code</button>
        <form className="form-grid panel-gap" onSubmit={send}>
          <label className="field"><span>Verification code</span><input name="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}"/></label>
          <label className="field"><span>Full name</span><input name="name" required maxLength={120}/></label>
          <label className="toggle-line"><input name="consent" type="checkbox" required/><span>I agree to these terms and intend to sign electronically.</span></label>
          <div className="actions"><button className="button primary" value="sign" disabled={busy}>Sign agreement</button>
            <button className="button subtle" value="decline" formNoValidate disabled={busy}>Decline</button></div>
        </form>
      </div>:null}
    </article>:!error?<p>Opening agreement…</p>:null}
  </main>;
}
