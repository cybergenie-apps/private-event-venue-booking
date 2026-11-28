"use client";

import { useRef,useState,type FormEvent } from "react";
import type { AppRecord,RecordDraft } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { installmentProjection } from "@/lib/installment-projection";
import { runSheet } from "@/lib/run-sheet";
import { displayDate,Failure,Glyph,messageOf,Money,requestJson,Status } from "./ui";

type Space={id:string;title:string;description:string;capacity:number;matches:boolean};

export function VenueAvailability({records,onChoose}:{
  records:AppRecord[];onChoose:(kind:string,draft:RecordDraft)=>void;
}) {
  const [spaces,setSpaces]=useState<Space[]>();
  const [query,setQuery]=useState<Record<string,unknown>>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");setSpaces(undefined);
    try {
      const input=Object.fromEntries(new FormData(event.currentTarget));
      setSpaces(await requestJson<Space[]>("venue/availability",input));setQuery(input);
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  return <>
    <div className="view-heading"><div><h1>Find a space</h1><p>Check room availability against the dates and group size.</p></div></div>
    <section className="panel feed-panel">
      <form className="form-grid v1-operator-form" onSubmit={search}>
        <label className="field"><span>Venue</span><select name="location" required><option value="">Choose a venue</option>
          {records.filter(row=>row.kind==="location" && row.status==="active").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>
        <label className="field"><span>Start</span><input type="datetime-local" name="starts" required/></label>
        <label className="field"><span>End</span><input type="datetime-local" name="ends" required/></label>
        <label className="field"><span>Guest count</span><input type="number" name="guests" min={1} max={10000} defaultValue={20} required/></label>
        <label className="field"><span>Room preference</span><input name="preference" maxLength={100}/></label>
        <div className="actions"><button type="submit" className="button primary" disabled={busy}>
          <Glyph name="search" size={16}/>{busy?"Checking…":"Find available spaces"}</button></div>
      </form>
    </section>
    {error?<Failure>{error}</Failure>:null}
    {spaces ? <section className="panel feed-panel panel-gap">
      <div className="panel-heading"><div><h2>Available spaces</h2><p>Saving an event confirms that the space is still free.</p></div></div>
      {spaces.length ? <div className="feed-list">{spaces.map(room=><button type="button" className="feed-item"
        key={room.id} onClick={()=>onChoose("event",{kind:"event",title:"",status:"held",data:{
          location:query?.location,starts_at:query?.starts,ends_at:query?.ends,guests:query?.guests,spaces:[room.id],
        }})}>
          <span><strong>{room.title}</strong><small>Up to {room.capacity} guests{room.description ? " · "+room.description:""}</small></span>
          <span>Use space <Glyph name="right" size={15}/></span>
        </button>)}</div>:<p className="empty-inline">No space fits this group and time.</p>}
    </section>:null}
  </>;
}

export function ProductionBoard({records,zone,onOpen}:{
  records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void;
}) {
  const [clock]=useState(Date.now);
  const [location,setLocation]=useState("");
  const [department,setDepartment]=useState("");
  const ordered=runSheet(records).filter(row=>Date.parse(row.instant)>=clock && Date.parse(row.instant)<clock+14*86400000);
  const departments=[...new Set(ordered.map(row=>stringValue(row.item.data.department)).filter(Boolean))].sort();
  const visible=ordered.filter(row=>(!location || row.booking.location_id===location) &&
    (!department || row.item.data.department===department));
  return <>
    <div className="view-heading"><div><h1>Production board</h1><p>Event run sheets for the next two weeks.</p></div>
      <div className="actions"><select aria-label="Production venue" value={location} onChange={event=>setLocation(event.target.value)}>
        <option value="">All venues</option>{records.filter(row=>row.kind==="location").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select>
        <select aria-label="Department" value={department} onChange={event=>setDepartment(event.target.value)}>
          <option value="">All departments</option>{departments.map(item=><option key={item}>{item}</option>)}
        </select></div></div>
    <section className="panel feed-panel"><div className="feed-list">{visible.map(row=><button className="feed-item" type="button"
      key={row.item.id} onClick={()=>onOpen(row.item)}>
      <span className="feature-icon"><Glyph name="clock" size={17}/></span>
      <span><strong>{row.item.title}</strong><small>{row.booking.title} · {displayDate(row.instant,row.zone||zone)}
        {row.item.data.department ? " · "+String(row.item.data.department):""}{row.needsReview?" · Fixed time needs review":""}</small></span>
      <Status value={row.item.status}/>
    </button>)}</div>
    {!visible.length ? <p className="empty-inline">No upcoming run sheet items for this selection.</p>:null}</section>
  </>;
}

export function IssueVenueInvoice({record,onOpen,reload,zone}:{
  record:AppRecord;onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;zone:string;
}) {
  const key=useRef<string>(undefined);
  const [stage,setStage]=useState("balance");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    const form=new FormData(event.currentTarget);
    try {
      key.current??=crypto.randomUUID();
      const invoice=await requestJson<AppRecord>("venue/invoices",{
        event:record.id,request:key.current,stage,due:form.get("due"),scheduled:form.get("scheduled")==="on",
        amount:String(form.get("amount")??"0"),description:String(form.get("description")??""),
      });
      key.current=undefined;
      await reload();onOpen(invoice);
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }

  return <section className="panel-gap pad-divider"><h3>Issue an invoice</h3>
    <p>Create the deposit, remaining balance or an approved extra.</p>
    {error?<Failure>{error}</Failure>:null}
    <form className="form-grid panel-gap" onSubmit={submit}>
      <label className="field"><span>Invoice type</span><select value={stage} onChange={event=>setStage(event.target.value)}>
        <option value="deposit">Deposit</option><option value="balance">Remaining balance</option>
        <option value="extra">Approved extra</option></select></label>
      <label className="field"><span>Due date</span><input type="date" name="due" required
        defaultValue={new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date())}/></label>
      {stage==="extra" ? <>
        <label className="field"><span>Amount</span><input name="amount" inputMode="decimal" required/></label>
        <label className="field"><span>Extra description</span><input name="description" required maxLength={150}/></label>
      </>:null}
      <label className="toggle-line"><input type="checkbox" name="scheduled"/><span>Open this invoice on its due date</span></label>
      <div className="actions"><button className="button primary" type="submit" disabled={busy}>Create invoice</button></div>
    </form>
  </section>;
}

export function VenueInstallmentPreview({event,records,onOpen}:{
  event:AppRecord;records:AppRecord[];onOpen:(row:AppRecord)=>void;
}) {
  const schedule=installmentProjection(event,records);
  return <section className="pad-divider panel-gap"><h3>Installment preview</h3>
    <p>{Money(schedule.issued)} issued against the event. {Money(schedule.remaining)} still unscheduled.</p>
    {schedule.entries.map(entry=><button type="button" className="feed-item" key={entry.row.id} onClick={()=>onOpen(entry.row)}>
      <span><strong>{entry.row.title}</strong><small>{String(entry.row.data.due_on)}{entry.over?" · Over remaining event value":""}</small></span>
      <strong>{Money(entry.amount)}</strong></button>)}
    {!schedule.entries.length?<p className="empty-inline">No future installments.</p>:null}
  </section>;
}
