"use client";
import { useRef,useState,type FormEvent } from "react";
import { numberValue,type AppRecord } from "@/lib/model";
import { Failure,Money,messageOf,requestJson } from "./ui";

type Batch={id:string;received_at:string;tender:string;reference:string;reversed_at:string|null;request_rows:{id:string;cents:number}[]};
export function VenueBatchReceipts({event,records,zone,reload}:{
  event:AppRecord;records:AppRecord[];zone:string;reload:()=>Promise<unknown>;
}) {
  const [batches,setBatches]=useState<Batch[]>();
  const [reverse,setReverse]=useState("");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const key=useRef<string|undefined>(undefined);
  const route="venue/receipts";
  const bills=records.filter(row=>row.kind==="invoice"&&row.parent_id===event.id&&["open","overdue"].includes(row.status)&&
    row.amount_cents>numberValue(row.data.paid_cents)).slice(0,30);
  async function load() {setBatches(await requestJson<Batch[]>(route+"?event="+event.id));}
  async function work(command:()=>Promise<void>) {
    setBusy(true);setError("");setNotice("");
    try{await command();}catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  function save(eventForm:FormEvent<HTMLFormElement>) {
    eventForm.preventDefault();const form=new FormData(eventForm.currentTarget);
    void work(async()=>{
      key.current??=crypto.randomUUID();
      const rows=bills.map(bill=>({id:bill.id,amount:String(form.get(bill.id)??"")})).filter(row=>row.amount);
      await requestJson(route,{action:"post",event:event.id,receipt:key.current,received:form.get("received"),
        tender:form.get("tender"),reference:form.get("reference"),rows});
      key.current=undefined;await reload();await load();setNotice("Receipt posted.");
    });
  }
  const [today]=useState(()=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeZone:zone}).format(new Date()));
  return <section className="pad-divider panel-gap">
    <h3>Allocate an offline receipt</h3><p>Enter the part of a single receipt that belongs to each invoice.</p>
    {error?<Failure>{error}</Failure>:null}{notice?<p role="status" className="notice">{notice}</p>:null}
    {bills.length?<form className="form-grid" onSubmit={save}>
      <label className="field"><span>Received on</span><input type="date" name="received" defaultValue={today} required/></label>
      <label className="field"><span>Tender</span><select name="tender"><option value="check">Check</option><option value="cash">Cash</option>
        <option value="bank">Bank transfer</option><option value="other">Other</option></select></label>
      <label className="field wide"><span>Reference</span><input name="reference" maxLength={180}/></label>
      {bills.map(bill=><label className="field" key={bill.id}><span>{bill.title}</span>
        <input name={bill.id} inputMode="decimal" placeholder={Money(bill.amount_cents-numberValue(bill.data.paid_cents))+" due"}/></label>)}
      <button type="submit" className="button primary" disabled={busy}>Post allocated receipt</button>
    </form>:<p className="empty-inline">There are no open invoice balances.</p>}
    <button type="button" className="button subtle panel-gap" disabled={busy} onClick={()=>void work(load)}>View allocated receipts</button>
    {batches?.map(batch=><div className="feed-item" key={batch.id}>
      <span><strong>{Money(batch.request_rows.reduce((sum,item)=>sum+item.cents,0))} · {batch.tender}</strong>
        <small>{batch.received_at.slice(0,10)} · {batch.request_rows.length} invoices {batch.reference}</small></span>
      {batch.reversed_at?<span>Reversed</span>:reverse===batch.id?<form onSubmit={eventForm=>{
        eventForm.preventDefault();const reason=new FormData(eventForm.currentTarget).get("reason");
        void work(async()=>{await requestJson(route,{action:"reverse",event:event.id,receipt:batch.id,reason});
          setReverse("");await reload();await load();setNotice("Receipt reversed.");});
      }}><label className="field"><span>Reason</span><input name="reason" minLength={2} maxLength={400} required/></label>
        <button className="button subtle small" disabled={busy}>Reverse allocated receipt</button></form>:
        <button type="button" className="button subtle small" onClick={()=>setReverse(batch.id)}>Reverse</button>}
    </div>)}
  </section>;
}
