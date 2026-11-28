import { localInput,toInstant } from "./validation";

type Occurrence = {day:string;startsAt:string;endsAt:string;issue?:string};
export type RepeatResult = {day:string;state:"created"|"already_scheduled"|"conflict"|"unavailable";detail?:string};

function offsetDay(day:string,days:number) {
  const date=new Date(day+"T00:00:00Z");
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}

export function weeklyOccurrences(start:string,end:string,zone:string,count:number):Occurrence[] {
  const first=localInput(start,zone);
  const last=localInput(end,zone);
  if(!first||!last)return [];
  return Array.from({length:count},(_,index)=>{
    const offset=7*(index+1);
    const day=offsetDay(first.slice(0,10),offset);
    const endDay=offsetDay(last.slice(0,10),offset);
    try {
      const startsAt=toInstant(day+first.slice(10),zone);
      const endsAt=toInstant(endDay+last.slice(10),zone);
      if(Date.parse(endsAt)>Date.parse(startsAt))return {day,startsAt,endsAt};
    } catch {}
    return {day,startsAt:"",endsAt:"",issue:"This local time is unavailable after a clock change."};
  });
}
