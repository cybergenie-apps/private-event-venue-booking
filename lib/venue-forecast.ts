import type { AppRecord } from "./model";

export const defaultForecastWeights = {
  new: 10, qualified: 25, draft: 10, tentative: 20, held: 35, proposed: 60, accepted: 90,
} as const;
export type ForecastStage = keyof typeof defaultForecastWeights;
export const forecastStages = Object.keys(defaultForecastWeights) as ForecastStage[];

export function venueForecast(events:AppRecord[], from:string, through:string, venue:string, stage:string) {
  const byId = new Map(events.map(row=>[row.id,row]));
  const dates = new Map(events.filter(row=>row.kind==="location").map(row=>[row.id,
    new Intl.DateTimeFormat("sv-SE",{timeZone:String(row.data.timezone||"America/Los_Angeles"),dateStyle:"short"})]));
  const rows = events.flatMap(row=>{
    if(!["event","inquiry"].includes(row.kind) || (venue && row.location_id!==venue) || (stage && row.status!==stage)) return [];
    const committed=["confirmed","completed"].includes(row.status);
    if (!committed && !forecastStages.includes(row.status as ForecastStage)) return [];
    const date = row.starts_at ? (dates.get(row.location_id??"")?.format(new Date(row.starts_at))||row.starts_at.slice(0,10)) : "";
    if ((from || through) && (!date || from && date<from || through && date>through)) return [];
    const key = row.status as ForecastStage;
    const configured = byId.get(row.location_id??"")?.data["forecast_"+key];
    const rate=committed?100:typeof configured==="number"?configured:defaultForecastWeights[key];
    return [{row,date,rate,projected:committed?0:Math.round(row.amount_cents*rate/100),committed:committed?row.amount_cents:0}];
  }).sort((left,right)=>left.date.localeCompare(right.date)||left.row.title.localeCompare(right.row.title));
  return {rows,projected:rows.reduce((sum,row)=>sum+row.projected,0),committed:rows.reduce((sum,row)=>sum+row.committed,0)};
}
