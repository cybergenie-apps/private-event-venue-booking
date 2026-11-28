"use client";

import { useState,type FormEvent } from "react";
import { forecastStages,venueForecast } from "@/lib/venue-forecast";
import { labelFor,numberValue,type AppRecord } from "@/lib/model";
import { Failure,Money,messageOf,requestJson } from "./ui";

export function VenueReports({records,onOpen}:{records:AppRecord[];onOpen:(row:AppRecord)=>void}) {
  const [from,setFrom]=useState("");
  const [through,setThrough]=useState("");
  const [venue,setVenue]=useState("");
  const [stage,setStage]=useState("");
  const [now]=useState(()=>new Date());
  const venues=records.filter(row=>row.kind==="location");
  const forecast=venueForecast(records,from,through,venue,stage);
  const today=now.toISOString().slice(0,10);
  const openInvoices=records.filter(row=>row.kind==="invoice" && ["open","overdue"].includes(row.status) &&
    (!venue || row.location_id===venue) && row.amount_cents>numberValue(row.data.paid_cents));
  const ageGroups=[
    {label:"Current",matches:(days:number)=>days<=0},
    {label:"1–30 days late",matches:(days:number)=>days>0 && days<=30},
    {label:"31–60 days late",matches:(days:number)=>days>30 && days<=60},
    {label:"61+ days late",matches:(days:number)=>days>60},
  ];
  return <>
    <div className="view-heading"><div><h1>Reports</h1><p>Review potential revenue and follow up on unpaid invoices.</p></div></div>
    <section className="panel feed-panel">
      <div className="panel-heading"><div><h2>Event forecast</h2><p>Draft through accepted events use the probability settings for each venue.</p></div></div>
      <div className="form-grid">
        <label className="field"><span>Event date from</span><input type="date" value={from} onChange={event=>setFrom(event.target.value)}/></label>
        <label className="field"><span>Event date through</span><input type="date" min={from||undefined} value={through} onChange={event=>setThrough(event.target.value)}/></label>
        <label className="field"><span>Venue</span><select value={venue} onChange={event=>setVenue(event.target.value)}>
          <option value="">All venues</option>{venues.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
        <label className="field"><span>Stage</span><select value={stage} onChange={event=>setStage(event.target.value)}>
          <option value="">All forecast stages</option>{[...forecastStages,"confirmed","completed"].map(value=>
            <option key={value} value={value}>{labelFor(value)}</option>)}</select></label>
      </div>
      <p><strong>Weighted pipeline {Money(forecast.projected)}</strong> · <strong>Committed {Money(forecast.committed)}</strong></p>
      <div className="feed-list">{forecast.rows.map(({row,date,rate,projected,committed})=><button className="feed-item" type="button"
        key={row.id} onClick={()=>onOpen(row)}>
        <span><strong>{row.title}</strong><small>{date||"Date to be set"} · {labelFor(row.status)} · {rate}%</small></span>
        {Money(projected+committed)}
      </button>)}</div>
      {!forecast.rows.length?<p className="empty-inline">No events match these filters.</p>:null}
    </section>
    <section className="panel feed-panel panel-gap">
      <div className="panel-heading"><h2>Invoice aging</h2></div>
      {ageGroups.map(group=>{
        const invoices=openInvoices.filter(row=>group.matches(row.data.due_on?
          (Date.parse(today)-Date.parse(String(row.data.due_on)))/86400000:0));
        const balance=invoices.reduce((sum,row)=>sum+row.amount_cents-numberValue(row.data.paid_cents),0);
        return <details key={group.label} className="pad-divider"><summary>{group.label} · {invoices.length} · {Money(balance)}</summary>
          {invoices.map(row=><button className="feed-item" type="button" key={row.id} onClick={()=>onOpen(row)}>
            <span>{row.title}</span>{Money(row.amount_cents-numberValue(row.data.paid_cents))}
          </button>)}</details>;
      })}
    </section>
  </>;
}

type Feed={id:string;venue_id:string;room_id:string|null;expires_at:string};
export function VenueFeeds({records}:{records:AppRecord[]}) {
  const [venue,setVenue]=useState("");
  const [feeds,setFeeds]=useState<Feed[]>();
  const [url,setUrl]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function refresh() {setFeeds(await requestJson<Feed[]>("calendar/feeds"));}
  async function perform(action:()=>Promise<void>) {
    setError("");setBusy(true);
    try{await action();}catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  function issue(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    void perform(async()=>{
      const result=await requestJson<{url:string}>("calendar/feeds",{action:"issue",venue,room:form.get("room")||null});
      setUrl(result.url);await refresh();
    });
  }
  const name=(id:string|null)=>records.find(row=>row.id===id)?.title;
  return <section className="panel feed-panel panel-gap">
    <div className="panel-heading"><div><h2>Calendar subscriptions</h2><p>Subscribe to dates for a venue or room. Keep the subscription link private.</p></div></div>
    {error?<Failure>{error}</Failure>:null}
    <form className="form-grid" onSubmit={issue}>
      <label className="field"><span>Venue</span><select value={venue} required onChange={event=>setVenue(event.target.value)}>
        <option value="">Choose a venue</option>{records.filter(row=>row.kind==="location" && row.status==="active").map(row=>
          <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
      <label className="field"><span>Room</span><select name="room" key={venue}>
        <option value="">All rooms</option>{records.filter(row=>row.kind==="space" && row.location_id===venue && row.status==="active").map(row=>
          <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
      <div className="actions"><button className="button primary" disabled={busy}>Create calendar link</button>
        <button type="button" className="button subtle" disabled={busy} onClick={()=>void perform(refresh)}>View active links</button></div>
    </form>
    {url?<label className="field panel-gap"><span>New subscription link</span><input readOnly value={url} onFocus={event=>event.currentTarget.select()}/></label>:null}
    {feeds?.length===0?<p className="empty-inline">No active links.</p>:null}
    {feeds?.map(feed=><div className="feed-item" key={feed.id}>
      <span><strong>{name(feed.venue_id)||"Venue"}{feed.room_id?" · "+(name(feed.room_id)||"Room"):""}</strong>
        <small>Expires {feed.expires_at.slice(0,10)}</small></span>
      <button type="button" className="button subtle small" disabled={busy} onClick={()=>void perform(async()=>{
        await requestJson("calendar/feeds",{action:"revoke",id:feed.id});setUrl("");await refresh();
      })}>Revoke</button>
    </div>)}
  </section>;
}
