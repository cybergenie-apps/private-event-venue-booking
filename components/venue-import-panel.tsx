"use client";

import { useRef,useState } from "react";
import { readCsv } from "@/lib/csv";
import type { Entity } from "@/lib/model";
import { Failure,messageOf,requestJson } from "./ui";

type Result={row:number;title:string;status:string;detail?:string};
type Settings={mappings:{name:string;columns:Record<string,string>}[];batches:{id:string;created_at:string;undone_at:string|null}[]};

export function VenueImportPanel({entity,reload}:{entity:Entity;reload:()=>Promise<unknown>}) {
  const [csv,setCsv]=useState("");
  const [headers,setHeaders]=useState<string[]>([]);
  const [mapping,setMapping]=useState<Record<string,string>>({});
  const [settings,setSettings]=useState<Settings>();
  const [name,setName]=useState("");
  const [result,setResult]=useState<Result[]>([]);
  const [undo,setUndo]=useState<{id:string;status:string}[]>([]);
  const [chooseUndo,setChooseUndo]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const key=useRef<string|undefined>(undefined);
  async function work(action:()=>Promise<void>) {
    setBusy(true);setError("");
    try{await action();}catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  const load=async()=>setSettings(await requestJson<Settings>("venue/imports?kind="+entity.key));
  const targets=[{key:"title",label:"Name"},{key:"status",label:"Status"},{key:"import_key",label:"Source record ID"},...entity.fields];
  function adjust(columns:Record<string,string>) {setMapping(columns);setResult([]);key.current=undefined;}
  return <div className="import-panel">
    <h2>Import {entity.plural.toLowerCase()}</h2><p>Choose a CSV and match its columns to the fields in this app.</p>
    {error?<Failure>{error}</Failure>:null}
    <input type="file" aria-label="CSV file" accept=".csv,text/csv" onChange={event=>{
      const file=event.target.files?.[0];if(!file)return;
      void work(async()=>{
        if(file.size>60000)throw new Error("Use a CSV smaller than 60 KB.");
        const raw=await file.text();const rows=readCsv(raw,false);
        if(!rows.length)throw new Error("The CSV has no data rows.");
        const found=Object.keys(rows[0]);
        setCsv(raw);setHeaders(found);adjust(Object.fromEntries(targets.filter(field=>found.includes(field.key)).map(field=>[field.key,field.key])));
        await load();
      });
    }}/>
    {headers.length?<details className="panel-gap" open><summary>Match columns</summary>
      {settings?.mappings.length?<label className="field"><span>Saved mapping</span><select defaultValue="" onChange={event=>{
        const found=settings.mappings.find(row=>row.name===event.target.value);
        if(found)adjust(Object.fromEntries(Object.entries(found.columns).filter(([,source])=>headers.includes(source))));
      }}><option value="">Choose a mapping</option>{settings.mappings.map(row=><option key={row.name}>{row.name}</option>)}</select></label>:null}
      <div className="form-grid panel-gap">{targets.map(field=><label key={field.key} className="field"><span>{field.label}</span>
        <select value={mapping[field.key]??""} onChange={event=>adjust({...mapping,[field.key]:event.target.value})}>
          <option value="">Skip</option>{headers.map(header=><option key={header}>{header}</option>)}</select>
      </label>)}</div>
      <label className="field"><span>Save mapping as (optional)</span><input value={name} maxLength={80} onChange={event=>setName(event.target.value)}/></label>
    </details>:null}
    <div className="actions panel-gap">
      {[true,false].map(preview=><button type="button" className={"button "+(preview?"subtle":"primary")} key={String(preview)}
        disabled={!csv||!mapping.title||busy||(!preview&&!result.some(row=>row.status==="ready"))} onClick={()=>void work(async()=>{
          key.current??=crypto.randomUUID();
          setResult(await requestJson<Result[]>("venue/imports",{kind:entity.key,csv,preview,batch:key.current,mapping,name}));
          if(!preview){await reload();await load();}
        })}>{preview?"Preview rows":"Import valid rows"}</button>)}
      <button type="button" className="button subtle" disabled={busy} onClick={()=>void work(load)}>Recent imports</button>
    </div>
    {result.length?<ul className="import-results">{result.map(row=><li key={row.row}>{row.row}. {row.title} · {row.status}{row.detail?" · "+row.detail:""}</li>)}</ul>:null}
    {settings?.batches.map(row=><div className="feed-item" key={row.id}><span>{new Date(row.created_at).toLocaleString()}</span>
      {row.undone_at?<small>Undo completed</small>:chooseUndo===row.id?<div className="actions">
        <button type="button" className="button subtle" onClick={()=>setChooseUndo("")}>Keep import</button>
        <button type="button" className="button subtle" onClick={()=>void work(async()=>{
          setUndo(await requestJson<{id:string;status:string}[]>("venue/imports/undo",{batch:row.id}));setChooseUndo("");await reload();await load();
        })}>Remove unedited rows</button></div>:
        <button type="button" className="button subtle" disabled={busy} onClick={()=>setChooseUndo(row.id)}>Undo import</button>}
    </div>)}
    {undo.length?<p role="status">{undo.filter(row=>row.status==="removed").length} removed · {undo.filter(row=>row.status==="kept").length} kept because they changed or are in use.</p>:null}
  </div>;
}
