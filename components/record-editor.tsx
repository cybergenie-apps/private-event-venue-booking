"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { VenueBatchReceipts } from "./venue-batch-receipts";
import { FloorPlanEditor } from "./venue-floorplan";
import { EventTasks } from "./event-tasks";
import { RepeatEvent } from "./repeat-event";
import type { AppRecord, Charge, Conversion, Entity, EventRow, FileRow, MessageRow, PaymentPurpose, PortalView, Profile, RecordDraft } from "@/lib/model";
import { allowedStates, isOperator, labelFor, numberValue, stringValue } from "@/lib/model";
import { allowedPayments,venueInvoiceCheckoutAllowed } from "@/lib/payment-rules";
import { OfflineReceipts } from "./offline-receipts";
import { IssueVenueInvoice,VenueInstallmentPreview } from "./venue-operations";
import { centsInput, fieldToDraft } from "@/lib/validation";
import {
  ApiError,defaultValue, displayDate, displayDetail, Failure, FieldInput, Glyph, lineItems, messageOf, Money, requestJson, sendFile, Status,
} from "./ui";

type Props = {
  entity:Entity;record?:AppRecord;initial?:RecordDraft;records:AppRecord[];people:Profile[];profile:Profile;zone:string;mode:string;
  onClose:()=>void;onSave:(row:AppRecord)=>Promise<void>;onConvert:(row:AppRecord,action:Conversion)=>void;
  onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;
};
type Details = {files:FileRow[];events:EventRow[];messages:MessageRow[];payments:Charge[];creditsUsed?:number;view?:PortalView;checkoutReady?:boolean};
type Checkout = {payment:string;amount:number;mode:"demo" | "stripe";url:string|null};

function beginning(entity:Entity,record?:AppRecord,initial?:RecordDraft) {
  return {...Object.fromEntries(entity.fields.map((field) => [field.key,record?.data[field.key] !== undefined
    ? fieldToDraft(field,record.data[field.key]) : defaultValue(field)])),...initial?.data};
}

function SubmittedContact({value}:{value:unknown}) {
  if (!value || typeof value!=="object" || !("email" in value)) return null;
  const contact=value as Record<string,unknown>;
  return <div className="muted">
    <p>Public request contact: {String(contact.name??"")} · {String(contact.email??"")}{contact.phone?" · "+String(contact.phone):""}</p>
    {contact.sms_consent_requested===true?<p>Requested booking text updates for {String(contact.phone)} from the public form
      {contact.recorded_at?" · "+String(contact.recorded_at):""}. Notice {String(contact.sms_consent_notice??"")}.</p>:null}
  </div>;
}

import { EmbedSettings } from "./embed-settings";

export function RecordEditor({entity,record,initial,records,people,profile,zone,mode,onClose,onSave,onConvert,onOpen,reload}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab,setTab] = useState("details");
  const [openedAt] = useState(()=>Date.now());
  const [title,setTitle] = useState(record?.title ?? initial?.title ?? "");
  const [status,setStatus] = useState(record?.status ?? initial?.status ?? entity.states[0]);
  const [data,setData] = useState<Record<string,unknown>>(() => beginning(entity,record,initial));
  const [detail,setDetail] = useState<Details|null>(null);
  const [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [share,setShare] = useState("");
  const [checkout,setCheckout] = useState<Checkout|null>(null);
  const [refund,setRefund] = useState("");
  const unsentRefunds=useRef(new Map<string,{request:string;amount:string}>());
  const [priceItem,setPriceItem] = useState("");
  const [billingAction,setBillingAction] = useState<"pause"|"resume"|"cancel"|null>(null);
  const [refundAmount,setRefundAmount] = useState("");
  const [refundOutcome,setRefundOutcome]=useState("");
  const [retryingRefund,setRetryingRefund]=useState(false);
  const operator = isOperator(profile);
  const editable = operator || profile.role === "vendor" && record?.kind === "ticket";
  const refZone = records.find(({id}) => id === data.location)?.data.timezone ?? record?.data.timezone;
  const timeZone = stringValue(refZone) || zone;
  const id = record?.id;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => {if(el?.open)el.close();};
  },[]);
  useEffect(() => {
    let current = true;
    if (id) {
      requestJson<Details>("record?id="+id).then((next) => {if(current)setDetail(next);})
        .catch((error) => {if(current)setError(messageOf(error));});
    }
    return () => {current = false;};
  },[id,record?.version]);
  async function run<T>(work:()=>Promise<T>) {
    setBusy(true);setError("");setNotice("");
    try {return await work();}
    catch(error){setError(messageOf(error));return null;}
    finally {setBusy(false);}
  }
  async function updateDetails() {
    if (id) setDetail(await requestJson<Details>("record?id="+id));
  }
  async function refreshBillingRecord() {
    await updateDetails();
    const next=await requestJson<{records:AppRecord[]}>("workspace");
    const latest=next.records.find(row=>row.id===id);
    if(latest){setStatus(latest.status);setTitle(latest.title);setData(beginning(entity,latest));await onSave(latest);}
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    const allowed = operator ? data : Object.fromEntries(Object.entries(data)
      .filter(([key])=>["starts_at","ends_at","resolution"].includes(key)));
    const item = await run(() => requestJson<AppRecord>("record",{id,kind:entity.key,title,status,version:record?.version,
      data:allowed}));
    if (!item) return;
    setStatus(item.status);setTitle(item.title);setData(beginning(entity,item));setNotice("Saved.");
    await onSave(item);
  }
  async function start(purpose:PaymentPurpose) {
    const result = await run(() => requestJson<Checkout>("payments/start",{id,purpose}));
    if (result?.url) window.location.assign(result.url);
    else if(result)setCheckout(result);
  }
  async function complete() {
    if(!checkout) return;
    await run(async () => {
      const result = await requestJson<{result:string}>("payments/demo",{id,payment:checkout.payment});
      setCheckout(null);
      await refreshBillingRecord();
      setNotice(["paid","duplicate","already_processed"].includes(result.result) ? "Test payment recorded." : "Test payment requires review.");
    });
  }
  async function makeShare() {
    const response = await run(() => requestJson<{url:string}>("share",{id}));
    if (response) setShare(response.url);
  }
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const due = stringValue(form.get("due"));
    await run(async () => {
      await requestJson("message",{id,channel:form.get("channel"),subject:form.get("subject"),body:form.get("body"),
        due:due ? new Date(due).toISOString() : undefined,link:form.get("link")==="on"});
      await updateDetails();setNotice("Message queued.");
    });
  }
  async function upload(file:File) {
    await run(async () => {await sendFile(file,{id});await updateDetails();setNotice("Attachment added.");});
  }
  function refundStorageKey(payment:string) {return "venue-refund:"+payment;}
  function clearRefundKey(payment:string) {
    unsentRefunds.current.delete(payment);
    setRetryingRefund(false);
    try { sessionStorage.removeItem(refundStorageKey(payment)); } catch { /* Storage unavailable. */ }
  }
  function openRefund(payment:string) {
    setRefund(payment);setRefundOutcome("");
    const persisted=detail?.payments.find(item=>item.id===payment)?.refund_request;
    if (persisted) {
      const amount=persisted.requested_amount==null?"":centsInput(persisted.requested_amount);
      const request={request:persisted.id,amount};
      unsentRefunds.current.set(payment,request);
      try { sessionStorage.setItem(refundStorageKey(payment),JSON.stringify(request)); } catch { /* Storage unavailable. */ }
      setRefundAmount(amount);
      setRetryingRefund(true);
      setRefundOutcome(persisted.status);
      return;
    }
    let pending=unsentRefunds.current.get(payment)??null;
    try {
      pending=JSON.parse(sessionStorage.getItem(refundStorageKey(payment))??"null")??pending;
    } catch { /* Storage unavailable. */ }
    if (pending) unsentRefunds.current.set(payment,pending);
    setRetryingRefund(!!pending);
    setRefundAmount(pending?.amount??"");
  }
  async function requestRefund(event:FormEvent) {
    event.preventDefault();
    await run(async () => {
      const amount=refundAmount?Math.round(Number(refundAmount)*100):undefined;
      const storageKey=refundStorageKey(refund);
      let operation=unsentRefunds.current.get(refund)??null;
      try { operation=JSON.parse(sessionStorage.getItem(storageKey)??"null")??operation; } catch { /* Storage unavailable. */ }
      if (operation && operation.amount!==refundAmount) throw new Error("Retry the original refund amount to check its status.");
      operation??={request:crypto.randomUUID(),amount:refundAmount};
      unsentRefunds.current.set(refund,operation);
      setRetryingRefund(true);
      try { sessionStorage.setItem(storageKey,JSON.stringify(operation)); } catch { /* Storage unavailable. */ }
      try {
        const result=await requestJson<{status:string}>("payments/refund",{id,payment:refund,request:operation.request,amount});
        setRefundOutcome(result.status);
        await refreshBillingRecord();
      } catch(error) {
        if (error instanceof ApiError && error.code==="REFUND_INPUT") clearRefundKey(refund);
        if (error instanceof ApiError && error.code==="PAYMENT") await updateDetails().catch(()=>undefined);
        throw error;
      }
    });
  }
  async function acknowledgeRefund() {
    const request=unsentRefunds.current.get(refund)?.request;
    if (!request) return;
    await run(async()=>{
      await requestJson("payments/refund/ack",{id,payment:refund,request});
      clearRefundKey(refund);setRefund("");setRefundAmount("");setRefundOutcome("");
      await refreshBillingRecord();
      setNotice("Refund status acknowledged.");
    });
  }
  async function manageBilling() {
    if (!billingAction) return;
    await run(async () => {
      const result = await requestJson<{status:string}>("payments/subscription",{id,command:billingAction});
      setBillingAction(null); await refreshBillingRecord();
      setNotice("Subscription "+result.status+".");
    });
  }
  const priced = records.filter((row)=>row.kind==="price_item"&&row.status==="active");
  const refundPayment=detail?.payments.find(payment=>payment.id===refund);
  const refundMaximum=refundPayment?Math.max(0,(refundPayment.received_amount??refundPayment.amount)-refundPayment.refunded):0;
  const subscribed = detail?.payments.some((item)=>item.period && item.provider_subscription && item.status==="paid");
  const choices = record && profile.role !== "vendor" ? allowedStates(entity,record.status)
    : record && profile.role === "vendor" ? allowedStates(entity,record.status).filter((item)=>[record.status,"scheduled","in_progress","completed"].includes(item))
    : entity.key==="invoice"?entity.states.filter(item=>item!=="paid"):entity.states;
  const related = id ? records.filter((row)=>row.parent_id===id || row.data.asset===id || row.data.plan===id ||
    row.data.preventive===id || record?.kind==="customer"&&row.customer_id===id).slice(0,25) : [];
  const checkoutAllowed=record?venueInvoiceCheckoutAllowed(record,records.find(row=>row.id===record.parent_id)) && detail?.checkoutReady!==false:false;
  const tabs = ["details", ...(id ? ["activity"] : []),
    ...(id && operator && ["inquiry","event","invoice"].includes(entity.key) ? ["customer"] : []),
    ...(id && operator && entity.key==="event" ? ["event_tasks"] : [])];

  return <dialog className="record-dialog" ref={dialog} aria-labelledby="record-heading" onCancel={(event)=>{event.preventDefault();onClose();}}>
    <div className="drawer-header">
      <div><p className="eyebrow">{entity.label}</p><h2 id="record-heading">{record?.title ?? "New "+entity.label.toLowerCase()}</h2></div>
      {record ? <Status value={record.status}/>:null}
      <button className="button icon subtle" type="button" aria-label="Close record" onClick={onClose}><Glyph name="close"/></button>
    </div>
    <div className="drawer-tabs tab-list">
      {tabs.map((option)=><button key={option} type="button" aria-pressed={tab===option} className={tab===option?"selected":""}
        onClick={()=>{setTab(option);setError("");}}>{option==="customer"?"Customer tools":labelFor(option)}</button>)}
    </div>
    <div className="drawer-content">
      {error ? <Failure>{error}</Failure>:null}
      {notice ? <p className="notice" role="status">{notice}</p>:null}
      {tab==="event_tasks" && record ? <EventTasks event={record} records={records} zone={stringValue(record.data.timezone) || zone} onOpen={onOpen} reload={reload}/> : null}
      {tab==="details" ? <>
        {record?.kind==="customer" && operator ? <p className="notice">
          {record.data.identity_state==="provisional" ? "Confirm the contact’s identity and email before sharing bookings." :
            record.data.identity_state==="verified" ? "Email verified for this contact." :
            record.data.identity_state==="staff_confirmed" ? "Contact confirmed by venue staff." : "Confirm contact details when needed."}
          {record.data.identity_verified_at? " · "+displayDate(stringValue(record.data.identity_verified_at),timeZone):""}
          {record.data.sms_consent===true ? record.data.sms_consent_recorded_at?
            " Text consent confirmed for "+stringValue(record.data.sms_consent_phone)+" · "+displayDate(stringValue(record.data.sms_consent_recorded_at),timeZone)+"."
            :" Text consent needs destination confirmation.":""}
        </p>:null}
        {editable ? <form id="record-form" onSubmit={save}>
          <div className="form-grid">
            <label className="field"><span>Name</span><input required value={title} maxLength={180} readOnly={!operator}
              onChange={(event)=>setTitle(event.target.value)}/></label>
            <label className="field"><span>Status</span><select aria-label="Status" value={status} onChange={(event)=>setStatus(event.target.value)}>
              {choices.map((item)=><option value={item} key={item}>{labelFor(item)}</option>)}</select></label>
            {entity.fields.filter((field)=>field.key!=="layout" && (operator || ["starts_at","ends_at","resolution"].includes(field.key))).map((field)=><FieldInput key={field.key}
              field={field} timezone={timeZone} value={data[field.key]} records={records} people={people}
              change={(value)=>setData((before)=>({...before,[field.key]:value}))}/>)}
            {operator && priced.length && entity.fields.some((field)=>field.key==="line_items") ? <div className="field wide">
              <label htmlFor="price-book-select">Use the price book</label>
              <div className="actions"><select id="price-book-select" value={priceItem} onChange={(event)=>setPriceItem(event.target.value)}>
                <option value="">Choose a price item</option>{priced.map((row)=><option value={row.id} key={row.id}>
                  {row.title} · {Money(row.amount_cents)}</option>)}</select>
                <button type="button" className="button subtle" disabled={!priceItem}
                  onClick={()=>{const item=priced.find((row)=>row.id===priceItem);if(!item)return;
                    setData((previous)=>({...previous,line_items:[...(Array.isArray(previous.line_items)?previous.line_items:[]),
                      {description:item.title,quantity:1,price:centsInput(item.amount_cents)}]}));setPriceItem("");}}>
                  Add from price book</button></div></div>:null}
          </div>
          {operator && entity.key==="floor_plan"?<FloorPlanEditor value={data.layout}
            room={{width:Number(data.width)||0,depth:Number(data.depth)||0,clearance:Number(data.clearance)||0}}
            guests={numberValue(records.find(row=>row.id===data.event)?.data.guests)}
            capacity={numberValue(records.find(row=>row.id===data.space)?.data.guest_capacity)}
            change={value=>setData(old=>({...old,layout:value}))}/>:null}
          {entity.fields.some((field)=>field.type==="datetime") ? <p className="muted">Times in {timeZone.replaceAll("_"," ")}.</p>:null}
        </form>: null}
        {!operator && record ? <dl className="read-grid">
          {entity.fields.filter((field)=>record.data[field.key] != null && field.type!=="lines").map((field)=><div key={field.key}>
            <dt>{field.label}</dt><dd>{displayDetail(field,detail?.view?.data[field.key] ?? record.data[field.key],timeZone)}</dd>
          </div>)}</dl>:null}
        {record?.kind==="pass" && detail?.creditsUsed!==undefined ?
          <p className="notice">{detail.creditsUsed} class credits used{record.data.unlimited ? " · Unlimited pass" :
            " · "+Math.max(0,numberValue(record.data.credits)-detail.creditsUsed)+" remaining"}.</p>:null}
        {record?.kind==="location" && operator ? <EmbedSettings location={record}/> : null}
        {record?.kind==="agreement" && operator && ["draft","out_for_signature"].includes(record.status) ?
          <div className="actions panel-gap"><button type="button" className="button primary" disabled={busy} onClick={async()=>{
            const item=await run(()=>requestJson<AppRecord>("venue/agreements/send",{id:record.id,version:record.version}));
            if(item){await onSave(item);setStatus(item.status);setNotice("Signing invitations queued.");}
          }}>{record.status==="draft"?"Email signing invitations":"Resend signing invitations"}</button></div>:null}
        {record?.kind==="event" && operator && record.starts_at && record.ends_at ?
          <a href={"/api/calendar/invite?id="+record.id} target="_blank" rel="noreferrer" className="button subtle">
            <Glyph name="calendar" size={16}/> Open calendar invite</a>:null}
        {record?.kind==="event"&&operator&&record.status==="confirmed"&&record.starts_at&&record.ends_at&&Date.parse(record.starts_at)>openedAt?
          <RepeatEvent event={record} zone={timeZone} reload={reload}/>:null}
        {record && entity.document && operator ? <Link className="button subtle" href={"/workspace/print?id="+id} target="_blank">
          <Glyph name="document" size={16}/> Open {entity.document.toLowerCase()}</Link>:null}
        {record && operator && entity.conversion?.some((item)=>item.when.includes(record.status)) ?
          <div className="actions panel-gap">{entity.conversion.filter((item)=>item.when.includes(record.status))
            .map((item)=><button className="button subtle" type="button" key={item.label} onClick={()=>onConvert(record,item)}>
              {item.label}<Glyph name="right" size={16}/></button>)}</div>:null}
        {related.length > 0 ? <section className="panel-gap"><h3>Linked work</h3><div className="feed-list linked">
          {related.map((row)=><button className="feed-item" key={row.id} onClick={()=>onOpen(row)}>
            <span><strong>{row.title}</strong><small>{labelFor(row.kind)}</small></span><Status value={row.status}/></button>)}
        </div></section>:null}
      </>:null}
      {tab==="activity" && id ? <>
        <section>
          <div className="section-heading"><div><h3>Activity</h3><p>Recent updates to this item.</p></div></div>
          {detail?.events.length ? <ol className="timeline">{detail.events.map((event)=><li key={event.id}>
            <span className="timeline-mark"/><div><strong>{labelFor(event.type)}</strong>
              <small>{displayDate(event.created_at,zone)}{typeof event.detail.to === "string" ? " · "+labelFor(event.detail.to) : ""}</small>
              {typeof event.detail.message === "string" ? <p>{event.detail.message}</p>:null}
              {operator?<SubmittedContact value={event.detail.submitted_contact}/>:null}
              {operator && ["sms_consent_confirmed","sms_consent_withdrawn"].includes(event.type)?<p>{String(event.detail.phone??"")} · {labelFor(String(event.detail.purpose??""))} · {String(event.detail.notice??"")}</p>:null}
            </div>
          </li>)}</ol>:<p className="muted">{detail?"No activity yet.":"Loading activity…"}</p>}
        </section>
        {profile.role!=="customer" ? <section className="pad-divider">
          <h3>Attachments</h3>
          {detail?.files.length ? <div className="attachment-list">{detail.files.map((file)=><a className="button subtle small" href={"/api/file?id="+file.id}
            key={file.id}><Glyph name="download" size={16}/>{file.filename}</a>)}</div>:<p className="muted">No attachments yet.</p>}
          {editable ? <label className="field"><span>Attach photo or PDF</span><input type="file" disabled={busy}
            accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event)=>{const file=event.target.files?.[0];if(file)void upload(file);}}/>
            <small>Up to 4 MB per file.</small></label>:null}
        </section>:null}
      </>:null}
      {tab==="customer" && record && operator ? <>
        {record.kind==="event" && ["accepted","confirmed","completed"].includes(record.status) ?
          <IssueVenueInvoice record={record} onOpen={onOpen} reload={reload} zone={timeZone}/>:null}
        {record.kind==="event"?<VenueInstallmentPreview event={record} records={records} onOpen={onOpen}/>:null}
        {record.kind==="event" && ["owner","manager"].includes(profile.role)?
          <VenueBatchReceipts event={record} records={records} zone={timeZone} reload={reload}/>:null}
        <section><h3>Customer link</h3><p>Share a link to this item, its status, and any available approvals or payments.</p>
          <div className="actions"><button className="button primary" disabled={busy} onClick={makeShare}><Glyph name="right" size={16}/> Create customer link</button>
            {share ? <Link className="button subtle" href={share} target="_blank">Open customer link</Link>:null}</div>
          {share ? <input aria-label="Customer link" className="share-url" readOnly value={share}/>:null}
        </section>
        {["owner","manager"].includes(profile.role) && ["invoice","sale","pass","reservation"].includes(record.kind) &&
          ((record.kind !== "pass" || record.data.period === "once") || detail?.payments.some(payment => payment.tender && payment.tender !== "stripe"))
          ? <OfflineReceipts record={record} payments={detail?.payments ?? []} zone={timeZone}
              canCollect={allowedPayments(entity,record).length > 0 && (record.kind !== "pass" || record.data.period === "once")}
              onSaved={async updated => { await updateDetails(); await onSave(updated); }}/> : null}
        {entity.payments?.length ? <section className="pad-divider">
          <h3>Payments</h3>
          <div className="totals"><div><span>Total</span><strong>{Money(record.amount_cents)}</strong></div>
            <div><span>Paid</span><strong>{Money(numberValue(record.data.paid_cents))}</strong></div></div>
          {lineItems(record.data.line_items).length ? <p className="muted">See the document for its itemized subtotal.</p>:null}
          {!checkoutAllowed?<p className="notice">This invoice is unavailable for online checkout.</p>:null}
          {record.data.payment_status==="needs_review"?<p className="notice" role="status">Payment requires reconciliation before further collection.</p>:null}
          {!checkout ? <div className="actions">
            {allowedPayments(entity,record).map((rule)=><button className="button subtle" key={rule.purpose}
              disabled={busy||mode==="disabled"||!checkoutAllowed} onClick={()=>start(rule.purpose)}>{rule.label} · {Money(rule.amount)}</button>)}
          </div>:<div className="notice"><p>Local test checkout · {Money(checkout.amount)}</p>
            <button className="button primary" disabled={busy} onClick={complete}>Complete test payment</button></div>}
          {detail?.payments.length ? <ul className="payment-list">{detail.payments.map((item)=><li key={item.id}>
            <span>{labelFor(item.purpose)} · {item.received_currency && item.received_currency!=="usd"?
              "Provider reported "+(item.received_amount??item.amount)+" minor units "+item.received_currency.toUpperCase()+" (expected "+Money(item.amount)+")":
              item.status==="issue" && !item.received_currency?"Expected "+Money(item.amount)+" (received currency needs review)":
              Money(item.received_amount??item.amount)+(item.received_amount!=null && item.received_amount!==item.amount?" received (expected "+Money(item.amount)+")":"")}{item.refunded ? " · refunded "+(item.received_currency && item.received_currency!=="usd"?item.refunded+" minor units "+item.received_currency.toUpperCase():Money(item.refunded)):""}</span>
            <Status value={item.review_required?"needs_review":item.status}/>
            {["owner","manager"].includes(profile.role) && (item.refund_request || ["paid","issue"].includes(item.status) && !item.review_required && (item.status!=="issue" || item.received_currency==="usd") && (item.tender ?? "stripe")==="stripe" && item.provider_intent && item.refunded<(item.received_amount??item.amount)) ?
              <button className="button small subtle" onClick={()=>openRefund(item.id)}>{item.refund_request?"Review refund":"Refund"}</button>:null}
          </li>)}</ul>:null}
          {subscribed && record.kind==="pass" && record.status!=="ended" && ["owner","manager"].includes(profile.role) ? <div className="actions">
            {record.status==="active" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("pause")}>Pause billing</button>:null}
            {record.status==="paused" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("resume")}>Resume billing</button>:null}
            <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("cancel")}>End subscription</button>
          </div>:null}
          {billingAction ? <div className="notice panel-gap">
            <p>Confirm {billingAction==="cancel"?"ending this subscription":billingAction+" billing"}.</p>
            <div className="actions"><button type="button" className="button primary" disabled={busy} onClick={manageBilling}>Confirm billing change</button>
              <button type="button" className="button subtle" onClick={()=>setBillingAction(null)}>Back</button></div>
          </div>:null}
          {refund ? <form onSubmit={requestRefund} className="panel pad nested-form">
            <label className="field"><span>Refund amount (blank for remaining)</span><input type="number" min="0.01" max={retryingRefund?undefined:refundMaximum/100} step="0.01"
              value={refundAmount} readOnly={retryingRefund || !!refundOutcome} onChange={(event)=>setRefundAmount(event.target.value)}/></label>
            {refundOutcome && refundOutcome!=="pending"?<p className="notice" role="status">
              {refundOutcome==="settled"?"Refund recorded.":refundOutcome==="failed"?"The provider did not complete this refund.":"Refund requested. Waiting for the provider and ledger to confirm."}
            </p>:null}
            <div className="actions">
              {["settled","failed"].includes(refundOutcome)?<button type="button" className="button primary" disabled={busy} onClick={acknowledgeRefund}>Acknowledge refund status</button>:
                <button className="button primary" disabled={busy}>{retryingRefund || refundOutcome?"Check refund status":"Confirm refund"}</button>}
              <button className="button subtle" type="button" onClick={()=>setRefund("")}>Back</button></div>
          </form>:null}
        </section>:null}
        <section className="pad-divider">
          <h3>Send a reminder or update</h3>
          <form onSubmit={send}>
            <div className="form-grid">
              <label className="field"><span>Channel</span><select name="channel"><option value="email">Email</option><option value="sms">SMS</option></select></label>
              <label className="field"><span>Send at (optional)</span><input type="datetime-local" name="due"/></label>
              <label className="field wide"><span>Subject</span><input name="subject" defaultValue={"Update on "+record.title} required maxLength={150}/></label>
              <label className="field wide"><span>Message</span><textarea name="body" required rows={3} maxLength={3200}/>
                <small>SMS is limited to 1,600 characters including the customer link and opt-out text.</small></label>
              <label className="toggle-line wide"><input name="link" type="checkbox" defaultChecked/><span>Include customer link</span></label>
            </div>
            <div className="actions"><button className="button primary" disabled={busy||!record.customer_id} type="submit">Queue message</button>
              {mode==="demo"?<button type="button" className="button subtle" disabled={busy} onClick={()=>{
                void run(async()=>{setLoading(true);try{await requestJson("outbox/run",{});await updateDetails();setNotice("Local queue processed.");}
                finally{setLoading(false);}});
              }}>{loading?"Processing…":"Process local queue"}</button>:null}
            </div>
          </form>
          {detail?.messages.length ? <ul className="payment-list">{detail.messages.map((item)=><li key={item.id}>
            <span><strong>{item.subject}</strong><small>{labelFor(item.channel)} · {item.recipient}</small>{item.last_error ? <small>{item.last_error}</small>:null}</span>
            <Status value={item.status}/></li>)}</ul>:null}
        </section>
      </>:null}
    </div>
    <footer className="drawer-footer">
      <button className="button subtle" onClick={onClose}>Close</button>
      {tab==="details" && editable ? <button className="button primary" form="record-form" type="submit" disabled={busy}>
        {busy?"Saving…":record?"Save changes":"Create "+entity.label.toLowerCase()}
      </button>:null}
    </footer>
  </dialog>;
}
