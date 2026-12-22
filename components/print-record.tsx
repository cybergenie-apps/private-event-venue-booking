"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { definition } from "@/lib/definition";
import type { AppDefinition, AppRecord, Profile, ProposalAcceptance } from "@/lib/model";
import { isOperator, stringValue } from "@/lib/model";
import { displayContractDate, displayDate, displayDetail, Failure, Glyph, lineItems, messageOf, Money, requestJson, Status } from "./ui";

import { FloorDiagram } from "./venue-floorplan";
import { floorItems } from "@/lib/floor-layout";
import { ProposalTerms } from "./proposal-terms";
import { runSheet } from "@/lib/run-sheet";

const app:AppDefinition = definition;
type AgreementHistory={
  document:{digest:string;snapshot:{title:string;terms:string;summary:string;venue?:string|null;rooms?:string[];
    target:{starts_at:string|null;ends_at:string|null;timezone:string};proposal?:{snapshot:{amount_cents:number;data:{deposit?:number}}}|null}}|null;
  signers:{signer_role:string;signed_name:string|null;signed_at:string|null;declined_at:string|null}[];
};

export function PrintRecord({id}:{id:string}) {
  const [rows,setRows] = useState<AppRecord[]>([]);
  const [team,setTeam] = useState<Profile[]>([]);
  const [error,setError] = useState("");
  const [history,setHistory]=useState<AgreementHistory>();
  const [accepted,setAccepted]=useState<ProposalAcceptance[]>([]);
  useEffect(() => {
    let current = true;
    requestJson<{records:AppRecord[];profile:Profile;team:Profile[]}>("workspace").then(async ({records,profile,team}) => {
      if (!isOperator(profile)) throw new Error("Sign in as staff to view this document.");
      const record=records.find(row=>row.id===id);
      if (!record) throw new Error("The document could not be found.");
      const archive=["agreement","event"].includes(record.kind)?await requestJson<{agreementHistory?:AgreementHistory;proposalAcceptances?:ProposalAcceptance[]}>("record?id="+id):null;
      if(current){setRows(records);setTeam(team);setHistory(archive?.agreementHistory);setAccepted(archive?.proposalAcceptances??[]);}
    }).catch((error)=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[id]);
  const people = new Map(team.map(person=>[person.id,person.name]));
  const record = rows.find((row)=>row.id===id);
  const entity = app.entities.find(({key})=>key===record?.kind);
  const items = lineItems(record?.data.line_items);
  const related = rows.filter((row)=>row.parent_id===id);
  const zone = stringValue(record?.data.timezone) || "America/Los_Angeles";
  const customer = rows.find((row)=>row.id===record?.customer_id);
  return <main className="print-frame">
    <header className="print-controls actions"><Link href="/workspace" className="button subtle"><Glyph name="left"/> Workspace</Link>
      {record ? <button className="button primary" onClick={()=>window.print()}>Print or save PDF</button>:null}</header>
    {error ? <Failure>{error}</Failure>:!record ? <p>Loading document…</p>:<article className="print-paper">
      <p className="eyebrow">{app.title} · {entity?.document ?? entity?.label}</p>
      <div className="section-heading"><h1>{record.title}</h1><Status value={record.status}/></div>
      {customer ? <p>Prepared for {customer.title}{customer.data.company ? " · "+stringValue(customer.data.company):""}</p>:null}
      {record.starts_at ? <p>{displayDate(record.starts_at,zone)}{record.ends_at ? " – "+displayDate(record.ends_at,zone):""} · {zone}</p>:null}
      <dl className="read-grid">
        {entity?.fields.filter((field)=>field.type!=="lines" && !["starts_at","ends_at"].includes(field.key) &&
          record.data[field.key]!=null && record.data[field.key]!=="" && record.data[field.key]!==false).map((field)=>{
          const raw=record.data[field.key];
          const value=field.type==="reference" ? rows.find((row)=>row.id===raw)?.title :
            field.type==="references" && Array.isArray(raw) ? raw.map((id)=>rows.find((row)=>row.id===id)?.title).filter(Boolean) : raw;
          if(Array.isArray(value)&&!value.length)return null;
          return <div key={field.key} className={field.type==="textarea"?"wide":""}>
            <dt>{field.label}</dt><dd>{displayDetail(field,value,zone)}</dd></div>;
        })}
      </dl>
      {items.length ? <table><thead><tr><th>Description</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr></thead>
        <tbody>{items.map((line,index)=><tr key={index}><td>{line.description}</td><td>{line.quantity}</td>
          <td>{Money(line.unit_cents)}</td><td>{Money(line.unit_cents*line.quantity)}</td></tr>)}</tbody></table>:null}
      {record.amount_cents ? <p className="print-total">Total <strong>{Money(record.amount_cents)}</strong></p>:null}
      {history?<section className="panel-gap">
        <h2>Recorded agreement</h2>
        {history.document?<><p>Document reference {history.document.digest}</p>
          {history.document.snapshot.venue?<p>{history.document.snapshot.venue}</p>:null}
          {history.document.snapshot.target.starts_at?<p>{displayContractDate(history.document.snapshot.target.starts_at,history.document.snapshot.target.timezone)}
            {history.document.snapshot.target.ends_at?" – "+displayContractDate(history.document.snapshot.target.ends_at,history.document.snapshot.target.timezone):""}</p>:null}
          {history.document.snapshot.rooms?.length?<p>Rooms: {history.document.snapshot.rooms.join(", ")}</p>:null}
          {history.document.snapshot.proposal?<p>Booking total {Money(history.document.snapshot.proposal.snapshot.amount_cents)} · Deposit {Money(history.document.snapshot.proposal.snapshot.data.deposit??0)}</p>:null}
          </>:<p>Archived issued agreement{record.data.document_hash?" · Reference "+stringValue(record.data.document_hash):""}</p>}
        {history.signers.map(signer=><p key={signer.signer_role}>{signer.signer_role}: {signer.signed_name && signer.signed_at?
          signer.signed_name+" · "+displayContractDate(signer.signed_at,zone):signer.declined_at?"Declined":"Awaiting signature"}</p>)}
      </section>:null}
      {accepted.map(acceptance=><section className="panel-gap" key={acceptance.digest}>
        <h2>Accepted proposal history</h2>
        <p>{acceptance.signed_name} · {displayContractDate(acceptance.signed_at,zone)}</p>
        <ProposalTerms proposal={acceptance.snapshot}/><small>Document reference {acceptance.digest}</small>
      </section>)}
      {record.data.signed_name ? <p className="notice">Accepted by {stringValue(record.data.signed_name)} · {displayDate(stringValue(record.data.signed_at),zone)}</p>:null}
      {record.kind==="event" && runSheet(rows,record.id).length ? <>
        <h2>Run of show</h2>
        <table><thead><tr><th>Time</th><th>Item</th><th>Department</th><th>Owner</th></tr></thead>
          <tbody>{runSheet(rows,record.id).map(row=><tr key={row.item.id}>
            <td>{displayDate(row.instant,row.zone||zone)}{row.needsReview?" · Review":""}</td>
            <td>{row.item.title}{row.item.data.notes?" · "+String(row.item.data.notes):""}</td>
            <td>{String(row.item.data.department ?? "—")}</td>
            <td>{row.item.assignee_id ? people.get(row.item.assignee_id) ?? "Assigned staff" : "—"}</td>
          </tr>)}</tbody></table>
      </>:null}
      {related.filter(row=>row.kind==="floor_plan"&&row.status==="approved").map(plan=><section className="panel-gap" key={plan.id}>
        <h2>{plan.title}</h2><FloorDiagram items={floorItems(plan.data.layout)} room={{width:Number(plan.data.width),depth:Number(plan.data.depth)}}/>
      </section>)}
      {related.length ? <><h2>{entity?.document==="Manifest" ? "Guest manifest" : entity?.document==="Roster" ? "Attendance roster" : "Linked work"}</h2>
        <table><thead><tr><th>Item</th><th>Customer or assignee</th><th>Status</th>
          {entity?.document==="Manifest"?<><th>Guests</th><th>Waiver</th></>:null}</tr></thead>
          <tbody>{related.map((row)=><tr key={row.id}><td>{row.title}</td><td>{rows.find((item)=>item.id===row.customer_id)?.title ?? "—"}</td><td>{row.status}</td>
            {entity?.document==="Manifest"?<><td>{String(row.data.quantity ?? 1)}</td><td>{row.data.waiver_signed?"Signed":row.data.waiver_required?"Required":"Optional"}</td></>:null}
          </tr>)}</tbody></table></>:null}
    </article>}
  </main>;
}
