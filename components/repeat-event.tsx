"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { weeklyOccurrences,type RepeatResult } from "@/lib/weekly-occurrences";
import { displayDate,Failure,messageOf,requestJson } from "./ui";

const outcomes={created:"Reserved",already_scheduled:"Already copied",conflict:"Room conflict",unavailable:"Unavailable"};

export function RepeatEvent({event,zone,reload}:{event:AppRecord;zone:string;reload:()=>Promise<unknown>}) {
  const [count,setCount]=useState("4");
  const [results,setResults]=useState<RepeatResult[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const weeks=Number(count);
  const slots=Number.isInteger(weeks)&&weeks>=1&&weeks<=12 ? weeklyOccurrences(event.starts_at!,event.ends_at!,zone,weeks):[];

  async function create(form:FormEvent<HTMLFormElement>) {
    form.preventDefault();
    setBusy(true);
    setError("");
    try {
      setResults(await requestJson<RepeatResult[]>("venue/repeat",{id:event.id,version:event.version,count:weeks}));
      await reload();
    }catch(error){setError(messageOf(error));}
    finally{setBusy(false);}
  }

  return <details className="panel-gap pad-divider">
    <summary>Repeat event weekly</summary>
    <p className="muted">Reserve the same rooms and local hours on later weeks. Each new booking has its own record.</p>
    <form onSubmit={create}>
      <label className="field"><span>Number of weekly room bookings</span>
        <input type="number" min={1} max={12} required value={count} disabled={busy}
          onChange={change=>{setCount(change.target.value);setResults([]);setError("");}}/></label>
      {slots.length?<ul>{slots.map(slot=><li key={slot.day}>{slot.issue ?
        displayDate(slot.day,"UTC",false)+" · "+slot.issue : displayDate(slot.startsAt,zone)}</li>)}</ul>:null}
      <button className="button subtle" disabled={busy||!slots.some(slot=>!slot.issue)}>Reserve weekly rooms</button>
    </form>
    {error?<Failure>{error}</Failure>:null}
    {results.length?<ul aria-label="Weekly reservation results" aria-live="polite">
      {results.map(({day,state,detail})=><li key={day}>{displayDate(day,"UTC",false)} · {outcomes[state]}{detail?" · "+detail:""}</li>)}</ul>:null}
  </details>;
}
