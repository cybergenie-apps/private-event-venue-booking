"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { ProposalTerms } from "./proposal-terms";
import { definition } from "@/lib/definition";
import type { AppDefinition, PaymentPurpose, PortalView } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { displayContractDate, displayDate, displayDetail, Failure, Glyph, lineItems, messageOf, Money, requestJson, sendFile, Status } from "./ui";

const app:AppDefinition = definition;
type PortalCommand = "accept" | "waiver" | "message" | "cancel";
type Checkout = {payment:string;amount:number;mode:"demo"|"stripe";url:string|null};

export function PublicPortal({token}:{token:string}) {
  const [view,setView] = useState<PortalView|null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const [command,setCommand] = useState<PortalCommand|null>(null);
  const [formText,setFormText] = useState("");
  const [checkout,setCheckout] = useState<Checkout|null>(null);
  const route = "portal?token="+encodeURIComponent(token);
  useEffect(() => {
    let active = true;
    requestJson<PortalView>(route).then((value) => {if(active)setView(value);})
      .catch((error) => {if(active)setError(messageOf(error));})
      .finally(() => {if(active)setLoading(false);});
    return () => {active = false;};
  },[route]);

  const record = view;
  const entity = app.entities.find((entry) => entry.key === record?.kind);
  const zone = stringValue(record?.data.timezone) || "America/Los_Angeles";
  const lines = lineItems(record?.data.line_items);
  async function update(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const consent=new FormData(event.currentTarget).get("consent")==="on";
    setBusy(true);setError("");setNotice("");
    try {
      const result = await requestJson<{message:string}>("portal",{token,command,text:formText,
        review:record?.review?{...record.review,consent}:undefined});
      setView(await requestJson<PortalView>(route));
      setNotice(result.message);setCommand(null);setFormText("");
    } catch(error) {
      setError(messageOf(error));
      if (command==="accept") {
        setCommand(null);
        setFormText("");
        try { setView(await requestJson<PortalView>(route)); }
        catch { setView(null); }
      }
    }
    finally {setBusy(false);}
  }
  async function openInvoice(id:string) {
    setBusy(true);setError("");
    try {
      const link=await requestJson<{url:string}>("portal/invoice",{token,id});
      window.location.assign(link.url);
    } catch(error) {setError(messageOf(error));setBusy(false);}
  }
  async function startPayment(purpose:PaymentPurpose) {
    setBusy(true);setError("");setNotice("");
    try {
      const result = await requestJson<Checkout>("payments/start",{token,purpose});
      if (result.url) window.location.assign(result.url);
      else setCheckout(result);
    } catch(error) { setError(messageOf(error)); }
    finally {setBusy(false);}
  }
  async function completePayment() {
    if (!checkout) return;
    setBusy(true);setError("");
    try {
      const result = await requestJson<{result:string}>("payments/demo",{token,payment:checkout.payment});
      setView(await requestJson<PortalView>(route));
      setNotice(["paid","duplicate","already_processed"].includes(result.result)
        ? "Test payment recorded. No money was collected." : "Test payment requires review.");
      setCheckout(null);
    } catch(error) { setError(messageOf(error)); }
    finally {setBusy(false);}
  }
  async function openBilling() {
    setBusy(true);setError("");
    try {
      const result = await requestJson<{url:string|null}>("payments/subscription",{token,command:"portal"});
      if (result.url) window.location.assign(result.url);
      else setNotice("Local demo. The Stripe account holder can enable the live billing portal.");
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  async function upload(photo:File) {
    setBusy(true);setError("");
    try { await sendFile(photo,{token});setNotice("Photo attached to your work order."); }
    catch(error) { setError(messageOf(error)); }
    finally {setBusy(false);}
  }

  return <main className="public-frame portal-frame">
    <Link className="back-link" href="/"><Glyph name="left" size={15}/> {app.title}</Link>
    {loading ? <p className="muted">Loading your request…</p>:null}
    {error ? <Failure>{error}</Failure> : null}
    {notice ? <p className="notice" role="status">{notice}</p> : null}
    {record && entity ? <>
      <article className="panel portal-card">
        <div className="section-heading">
          <div><span className="eyebrow">{entity.label}</span><h1>{record.title}</h1></div><Status value={record.status}/>
        </div>
        {record.venueName?<p className="muted">{record.venueName}</p>:null}
        {record.starts_at ? <div className="portal-date"><Glyph name="calendar"/> {displayContractDate(record.starts_at,zone)}
          {record.ends_at ? " – " + displayContractDate(record.ends_at,zone) : ""} ({zone})</div> : null}
        {record.hold_until && record.status !== "expired" ? <p className="muted">Hold expires {displayDate(record.hold_until,zone)}.</p> : null}
        <dl className="read-grid">
          {entity.fields.filter((field) => field.type !== "lines" && !["starts_at","ends_at"].includes(field.key) &&
            record.data[field.key] != null && record.data[field.key] !== "" &&
            (!Array.isArray(record.data[field.key]) || (record.data[field.key] as unknown[]).length > 0))
            .map((field) => <div key={field.key} className={field.type === "textarea" ? "wide" : ""}>
              <dt>{field.label}</dt><dd>{displayDetail(field,record.data[field.key],zone)}</dd>
            </div>)}
        </dl>
        {lines.length > 0 ? <div className="line-summary">
          {lines.map((line,index) => <div key={index}><span>{line.description} × {line.quantity}</span><strong>{Money(line.unit_cents*line.quantity)}</strong></div>)}
        </div>:null}
        {record.amount_cents > 0 || !!record.additional_balance_cents ? <div className="totals">
          <div><span>{record.kind==="event"?"Booking total":"Total"}</span><strong>{Money(record.amount_cents)}</strong></div>
          <div><span>{record.kind==="event"?"Booking paid":"Paid"}</span><strong>{Money(record.paid_cents)}</strong></div>
          <div><span>{record.kind==="event"?"Booking balance":"Balance"}</span><strong>{Money(Math.max(0,record.amount_cents-record.paid_cents))}</strong></div>
          {record.unbilled_cents?<div><span>Not yet invoiced</span><strong>{Money(record.unbilled_cents)}</strong></div>:null}
          {record.additional_balance_cents?<div><span>Additional invoice balance</span><strong>{Money(record.additional_balance_cents)}</strong></div>:null}
        </div> : null}
        {record.paymentNotice?<p className="notice" role="status">{record.paymentNotice}</p>:null}
        {record.signature ? <p className="notice">Accepted by {record.signature}.</p>:null}
        {record.acceptedProposal?<details className="panel-gap"><summary>View accepted proposal</summary>
          <ProposalTerms proposal={record.acceptedProposal.snapshot}/>
          <p className="muted">Accepted {displayContractDate(record.acceptedProposal.signed_at,zone)}</p>
        </details>:null}
        {record.status === "waitlisted" ? <p className="notice">You’re on the waitlist. The studio can move you into a spot when one opens.</p>:null}
      </article>
      {record.invoices?.length ? <section className="panel pad panel-gap"><h2>Booking invoices</h2>
        <div className="feed-list">{record.invoices.map(invoice=><button className="feed-item" type="button" key={invoice.id}
          disabled={busy} onClick={()=>openInvoice(invoice.id)}><span><strong>{invoice.title}</strong>
          <small>{Money(invoice.balance)} remaining</small></span><Status value={invoice.status}/></button>)}</div></section>:null}
      <div className="actions portal-actions">
        {record.canAccept ? <button className="button primary" onClick={() => {setCommand("accept");setFormText("");}}>{entity.guestAccept?.label}</button> : null}
        {record.canWaive ? <button className="button primary" onClick={() => {setCommand("waiver");setFormText("");}}>Sign waiver</button> : null}
        {!checkout ? record.payments.map((payment) => <button key={payment.purpose} className="button primary" disabled={busy}
          onClick={() => startPayment(payment.purpose)}>{payment.label} · {Money(payment.amount)}</button>) : null}
        {record.canMessage ? <button className="button subtle" onClick={() => {setCommand("message");setFormText("");}}>
          {record.kind === "reservation" ? "Request a change" : "Send an update"}</button> : null}
        {record.canCancel ? <button className="button subtle" onClick={() => {setCommand("cancel");setFormText("");}}>Cancel request</button> : null}
        {record.kind === "pass" && ["active","overdue","paused"].includes(record.status) && ["month","year"].includes(String(record.data.period)) ?
          <button className="button subtle" type="button" disabled={busy} onClick={openBilling}>Manage billing</button>:null}
        {record.kind === "pass" && record.status === "active" ? <Link className="button primary"
          href={"/request?mode=class&pass="+encodeURIComponent(token)}>Book with this pass</Link> : null}
      </div>
      {checkout ? <div className="panel pad panel-gap">
        <h2>Local test checkout</h2><p>Amount {Money(checkout.amount)}. This simulates a signed Stripe event.</p>
        <button className="button primary" type="button" disabled={busy} onClick={completePayment}>Complete test payment</button>
      </div> : null}
      {command ? <form className="panel pad panel-gap" onSubmit={update}>
        <h2>{command === "accept" ? "Review and accept" : command === "waiver" ? "Sign the waiver" :
          command === "message" ? "Send your update" : "Confirm cancellation"}</h2>
        {command === "accept" || command === "waiver" ? <>
          <label className="field"><span>Full name</span><input value={formText} onChange={(event) => setFormText(event.target.value)} required maxLength={120}/></label>
          <label className="toggle-line"><input type="checkbox" name="consent" required/><span>I agree to the terms shown above.</span></label>
        </> : <label className="field"><span>{command === "cancel" ? "Reason (optional)" : "Message"}</span><textarea rows={4}
          value={formText} onChange={(event) => setFormText(event.target.value)} required={command === "message"} maxLength={1500}/></label>}
        <div className="actions"><button type="submit" className="button primary" disabled={busy}>
          {command === "accept" ? "Confirm acceptance" : command === "waiver" ? "Submit signed waiver" : command === "cancel" ? "Confirm cancellation" : "Send message"}
        </button><button type="button" className="button subtle" onClick={() => setCommand(null)}>Back</button></div>
      </form>: null}
      {record.kind === "ticket" && ["new","triaged","scheduled","in_progress"].includes(record.status) ? <div className="panel pad panel-gap">
        <label className="field"><span>Attach a photo</span><input type="file" disabled={busy} accept="image/jpeg,image/png,image/webp"
          onChange={(event) => {const photo = event.target.files?.[0]; if(photo) void upload(photo);}}/></label>
      </div>:null}
    </>:null}
  </main>;
}
