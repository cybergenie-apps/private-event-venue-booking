import type { AppRecord } from "./model";
import { numberValue,stringValue } from "./model";

export function runSheet(records:AppRecord[],event?:string) {
  const parent=new Map(records.filter(row=>row.kind==="event").map(row=>[row.id,row]));
  return records.filter(row=>row.kind==="run_item" && row.parent_id && (!event || event===row.parent_id) &&
    row.status!=="archived").flatMap(item=>{
    const booking=parent.get(item.parent_id!);
    if (!booking || booking.status==="cancelled") return [];
    const relative=item.data.timing==="Event relative";
    const instant=relative && booking.starts_at
      ? new Date(Date.parse(booking.starts_at)+numberValue(item.data.offset_minutes)*60000).toISOString() : item.starts_at;
    return instant?[{item,booking,instant,zone:stringValue(booking.data.timezone),
      needsReview:!relative && !!item.data.event_start_snapshot && item.data.event_start_snapshot!==booking.starts_at}]:[];
  }).sort((a,b)=>a.instant.localeCompare(b.instant));
}
