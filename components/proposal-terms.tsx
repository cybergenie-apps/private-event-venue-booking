import { definition } from "@/lib/definition";
import { numberValue,stringValue,type ReviewedProposal } from "@/lib/model";
import { displayContractDate,displayDetail,lineItems,Money } from "./ui";

export function ProposalTerms({proposal,showSchedule=true}:{proposal:ReviewedProposal;showSchedule?:boolean}) {
  const zone=stringValue(proposal.data.timezone)||"America/Los_Angeles";
  const entity=definition.entities.find(item=>item.key==="event")!;
  const terms=entity.fields.filter(field=>!["line_items","deposit","starts_at","ends_at"].includes(field.key) &&
    (showSchedule || field.key!=="spaces") && proposal.data[field.key]!=null && proposal.data[field.key]!=="");
  return <div className="panel-gap">
    <p><strong>{proposal.title}</strong>{proposal.venue?" · "+proposal.venue:""}</p>
    {showSchedule&&proposal.starts_at?<p>{displayContractDate(proposal.starts_at,zone)}
      {proposal.ends_at?" – "+displayContractDate(proposal.ends_at,zone):""} ({zone})</p>:null}
    {proposal.hold_until?<p>Reviewed hold expires {displayContractDate(proposal.hold_until,zone)}.</p>:null}
    <dl className="read-grid">{terms.map(field=><div key={field.key} className={field.type==="textarea"?"wide":""}>
      <dt>{field.label}</dt><dd>{displayDetail(field,proposal.data[field.key],zone)}</dd>
    </div>)}</dl>
    {lineItems(proposal.data.line_items).map((line,index)=><p key={index}>{line.description} × {line.quantity} · {Money(line.unit_cents*line.quantity)}</p>)}
    <div className="totals"><div><span>Booking total</span><strong>{Money(proposal.amount_cents)}</strong></div>
      <div><span>Deposit</span><strong>{Money(numberValue(proposal.data.deposit))}</strong></div></div>
  </div>;
}
