import type { AppRecord, Entity } from "./model";
import { numberValue } from "./model";

export function allowedPayments(entity: Pick<Entity,"payments">, record: Pick<AppRecord,"data"|"status"|"hold_until"|"amount_cents">) {
  if (record.data.payment_status === "needs_review" ||
    (record.hold_until && Date.parse(record.hold_until) <= Date.now())) return [];
  const collected = numberValue(record.data.paid_cents);
  return (entity.payments ?? []).filter((rule) => rule.states.includes(record.status)).map((rule) => {
    const deposit = numberValue(record.data.deposit);
    const amount = rule.amount === "deposit" ? Math.max(0,deposit - collected)
      : Math.max(0,record.amount_cents - collected);
    return {...rule,amount};
  }).filter((rule) => rule.amount > 0);
}

function invoiceForEvent(invoice:AppRecord,event:AppRecord) {
  return invoice.kind==="invoice" && invoice.parent_id===event.id && invoice.customer_id===event.customer_id && invoice.location_id===event.location_id;
}

function bookingStage(invoice:AppRecord) {
  return ["deposit","balance","installment"].includes(String(invoice.data.invoice_stage));
}

export function isBookingInvoice(invoice:AppRecord,event:AppRecord) {
  return invoiceForEvent(invoice,event) && invoice.status!=="void" && bookingStage(invoice);
}

export function bookingInvoiceTotals(event:AppRecord,invoices:AppRecord[]) {
  const matching=invoices.filter(invoice=>invoiceForEvent(invoice,event));
  const current=matching.filter(invoice=>["open","overdue","paid"].includes(invoice.status));
  const booking=current.filter(invoice=>isBookingInvoice(invoice,event));
  const additional=current.filter(invoice=>!isBookingInvoice(invoice,event));
  const retained=matching.filter(invoice=>invoice.status==="void" && bookingStage(invoice))
    .reduce((sum,invoice)=>sum+numberValue(invoice.data.paid_cents),0);
  return {
    paid:booking.reduce((sum,invoice)=>sum+numberValue(invoice.data.paid_cents),retained),
    unbilled:Math.max(0,event.amount_cents-booking.reduce((sum,invoice)=>sum+invoice.amount_cents,retained)),
    additional:additional.reduce((sum,invoice)=>sum+Math.max(0,invoice.amount_cents-numberValue(invoice.data.paid_cents)),0),
  };
}

export function venueInvoiceCheckoutAllowed(invoice:AppRecord,parent:AppRecord|undefined,now=Date.now()) {
  if (invoice.kind!=="invoice" || !invoice.parent_id) return true;
  if (!parent || parent.kind!=="event" || parent.id!==invoice.parent_id || parent.customer_id!==invoice.customer_id || parent.location_id!==invoice.location_id) return false;
  return invoice.data.invoice_stage!=="deposit" || ["accepted","confirmed","completed"].includes(parent.status) &&
    (!parent.hold_until || Date.parse(parent.hold_until)>now);
}
