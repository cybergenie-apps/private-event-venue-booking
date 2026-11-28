import type { AppRecord } from "./model";

function escapeText(value:string) {
  return value.replace(/\\/g,"\\\\").replace(/\r?\n/g,"\\n").replace(/;/g,"\\;").replace(/,/g,"\\,");
}
function dateTime(value:string) {
  return new Date(value).toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
}
function foldLine(value:string) {
  const chunks:string[]=[];
  let line="";
  let bytes=0;
  const encoder=new TextEncoder();
  for(const char of value) {
    const length=encoder.encode(char).length;
    if (bytes+length>75) {chunks.push(line);line=" ";bytes=1;}
    line+=char;bytes+=length;
  }
  chunks.push(line);
  return chunks.join("\r\n");
}

export function venueCalendar(records:AppRecord[], title:string, privateInvite=false) {
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Cyber Genie//Venue Booking//EN","CALSCALE:GREGORIAN","X-WR-CALNAME:"+escapeText(title)];
  for(const record of records) {
    if(!record.starts_at || !record.ends_at) continue;
    const cancelled=record.status==="cancelled" || record.status==="expired";
    lines.push("BEGIN:VEVENT","UID:"+record.id+"@venue-booking.cybergenie", "DTSTAMP:"+dateTime(record.updated_at),
      "LAST-MODIFIED:"+dateTime(record.updated_at),"SEQUENCE:"+record.version,"DTSTART:"+dateTime(record.starts_at),
      "DTEND:"+dateTime(record.ends_at),
      "SUMMARY:"+escapeText(privateInvite?record.title:"Venue reservation"),
      "STATUS:"+(cancelled?"CANCELLED":["confirmed","completed"].includes(record.status)?"CONFIRMED":"TENTATIVE"),"END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n")+"\r\n";
}
