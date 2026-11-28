import { numberValue,stringValue,type AppRecord } from "./model";

export function installmentProjection(event:AppRecord,records:AppRecord[]) {
  const invoices=records.filter(row=>row.kind==="invoice"&&row.parent_id===event.id&&row.status!=="void"&&row.data.invoice_stage!=="extra");
  const issued=invoices.reduce((sum,row)=>sum+row.amount_cents,0);
  let remaining=Math.max(0,event.amount_cents-issued);
  const rules=records.filter(row=>row.kind==="installment"&&row.parent_id===event.id&&row.status==="planned")
    .sort((a,b)=>stringValue(a.data.due_on).localeCompare(stringValue(b.data.due_on))||a.created_at.localeCompare(b.created_at));
  const entries=rules.map(row=>{
    const method=row.data.calculation;
    const amount=method==="Remaining"?remaining:method==="Percent"?Math.round(event.amount_cents*numberValue(row.data.percent)/100):row.amount_cents;
    const over=amount>remaining;
    if(!over)remaining-=amount;
    return {row,amount,over};
  });
  return {issued,remaining,entries};
}
