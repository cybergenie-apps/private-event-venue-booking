"use client";
import { useState } from "react";
import { numberValue,stringValue,type AppRecord } from "@/lib/model";
import { Status } from "./ui";

export function EquipmentStocktake({records,onOpen,zone}:{records:AppRecord[];onOpen:(row:AppRecord)=>void;zone:string}) {
  const [venue,setVenue]=useState("");
  const [day,setDay]=useState(()=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date()));
  const stock=records.filter(row=>row.kind==="equipment"&&row.status==="active"&&(!venue||row.location_id===venue));
  return <section className="panel feed-panel panel-gap equipment-stocktake">
    <div className="panel-heading"><div><h2>Stocktake</h2><p>Compare available units and planned reservations by date.</p></div>
      <button type="button" className="button subtle stocktake-controls" onClick={()=>window.print()}>Print stocktake</button></div>
    <div className="form-grid stocktake-controls">
      <label className="field"><span>Venue</span><select value={venue} onChange={event=>setVenue(event.target.value)}>
        <option value="">All venues</option>{records.filter(row=>row.kind==="location").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
      <label className="field"><span>Local date</span><input type="date" value={day} onChange={event=>setDay(event.target.value)}/></label>
    </div>
    <div className="feed-list">
      {stock.map(row=>{
        const available=numberValue(row.data.capacity)-numberValue(row.data.unavailable);
        const zoneName=stringValue(records.find(item=>item.id===row.location_id)?.data.timezone)||zone;
        const format=new Intl.DateTimeFormat("sv-SE",{timeZone:zoneName,dateStyle:"short"});
        const allocated=records.filter(item=>item.kind==="equipment_booking"&&item.data.equipment===row.id&&
          ["held","issued"].includes(item.status)&&!!item.starts_at&&!!item.ends_at&&
          format.format(new Date(item.starts_at))<=day&&format.format(new Date(item.ends_at))>=day);
        const stamps=[...new Set(allocated.flatMap(item=>[Date.parse(item.starts_at!),Date.parse(item.ends_at!)]))];
        const reserved=Math.max(0,...stamps.map(stamp=>allocated.filter(item=>Date.parse(item.starts_at!)<=stamp&&Date.parse(item.ends_at!)>stamp)
          .reduce((sum,item)=>sum+numberValue(item.data.quantity),0)));
        const remaining=available-reserved;
        return <button key={row.id} type="button" className="feed-item" onClick={()=>onOpen(row)}>
          <span><strong>{row.title}</strong><small>{available} usable · {reserved} peak reserved · {numberValue(row.data.unavailable)} unavailable · {day}</small></span>
          <span>{remaining} open {remaining<=numberValue(row.data.low_stock)?<Status value="low_stock"/>:null}</span>
        </button>;
      })}
      {!stock.length?<p className="empty-inline">No active equipment matches this venue.</p>:null}
    </div>
  </section>;
}
