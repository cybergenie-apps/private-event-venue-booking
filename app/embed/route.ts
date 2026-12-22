import { admin,appOrigin,must } from "@/lib/database";
import { findVenueSpaces } from "@/lib/venue-availability";
import { publicCatalog } from "@/lib/intake";
import { definition } from "@/lib/definition";
import { AppError,uuid } from "@/lib/validation";

function html(input:string) {
  return input.replace(/[&<>"']/g,character=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]!));
}

function unavailable(message:string,status:number) {
  return new Response(message,{status,headers:{"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow",
    "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'","Content-Type":"text/plain; charset=utf-8"}});
}

function framingOrigins(value:unknown) {
  if (typeof value!=="string") return [];
  return [...new Set(value.split(/\s+/).filter(Boolean).flatMap(input=>{
    try {
      const origin=new URL(input);
      if (origin.origin!==input || (origin.protocol!=="https:" && !["localhost","127.0.0.1"].includes(origin.hostname))) return [];
      return [origin.origin];
    } catch {return [];}
  }))];
}

export async function GET(request:Request) {
  const url=new URL(request.url);
  const id=uuid.safeParse(url.searchParams.get("location"));
  if (!id.success) return unavailable("Choose a location for this booking widget.",400);
  const db=admin();
  const location=must(await db.from("app_records").select("title,data").eq("kind","location").eq("status","active")
    .eq("id",id.data).maybeSingle());
  if (!location) return unavailable("This booking widget is unavailable.",404);
  const starts=url.searchParams.get("starts")??"";
  const ends=url.searchParams.get("ends")??"";
  const guests=url.searchParams.get("guests")??"20";
  const roomPreference=url.searchParams.get("room")??"";
  let searchResults="";
  if(starts && ends) {
    try {
      const rooms=await findVenueSpaces(null,{location:id.data,starts,ends,guests,preference:roomPreference});
      searchResults=rooms.length ? '<ul aria-label="Available rooms">'+rooms.map(room=>{
        const query=new URLSearchParams({mode:"inquiry",space:room.id,location:id.data,starts,ends,guests});
        return '<li><span><strong>'+html(room.title)+'</strong><p>Up to '+room.capacity+' guests</p></span>'+
          '<a href="'+html(appOrigin()+'/request?'+query)+'" target="_top">Request this room</a></li>';
      }).join("")+'</ul>' : '<p role="status">No published room fits this date and group.</p>';
    }catch(error){searchResults='<p role="alert">'+html(error instanceof AppError?error.message:"Availability could not load. Try again.")+'</p>';}
  }
  const searchForm='<p>Times shown in '+html(String(location.data.timezone||'America/Los_Angeles'))+'.</p><form method="get" action="/embed"><input type="hidden" name="location" value="'+id.data+'">'+
    '<label>Starts <input type="datetime-local" name="starts" value="'+html(starts)+'" required></label>'+
    '<label>Ends <input type="datetime-local" name="ends" value="'+html(ends)+'" required></label>'+
    '<label>Guests <input type="number" name="guests" value="'+html(guests)+'" min="1" max="10000" required></label>'+
    '<label>Room preference <input name="room" value="'+html(roomPreference)+'" maxlength="100"></label>'+
    '<button>Find available rooms</button></form>'+searchResults;
  const [catalog,published]=await Promise.all([
    publicCatalog(),
    db.from("app_records").select("id").eq("location_id",id.data).eq("data->>public","true").limit(1000).then(must),
  ]);
  const publishedIds=new Set((published as {id:string}[]).map(row=>row.id));
  const site=appOrigin();
  const bookings=definition.intake.flatMap(mode=>(catalog.catalog[mode.key]??[]).filter(offer=>publishedIds.has(offer.id))
    .slice(0,12).map(offer=>({
      title:offer.title,
      date:offer.starts_at ? new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",
        timeZone:String(offer.detail.timezone || location.data.timezone || "America/Los_Angeles")}).format(new Date(offer.starts_at)):"",
      href:site+"/request?mode="+encodeURIComponent(mode.key)+"&offer="+encodeURIComponent(offer.id),
      available:offer.available,
    })));
  const origins=framingOrigins(location.data.embed_origins);
  const accent=definition.accent;
  const content=bookings.length ? bookings.map(booking=>'<li><div><strong>'+html(booking.title)+'</strong><p>'+
      html(booking.date)+'</p></div>'+(booking.available===0 ? "<span>Sold out</span>" :
      '<a href="'+html(booking.href)+'" target="_top">Continue</a>')+'</li>').join("") : "<li>No published times are available yet.</li>";
  return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>'+html(location.title)+' booking</title><style>'+
    'body{font:15px/1.45 system-ui,sans-serif;color:#172923;margin:0}main{padding:16px}h1{font-size:21px;margin:0}p{margin:.25rem 0;color:#52665e}'+
    'ul{list-style:none;padding:0}li{display:flex;align-items:center;justify-content:space-between;gap:1rem;border-bottom:1px solid #dce6e1;padding:10px 0}'+
     'form{display:grid;gap:.55rem;margin:.8rem 0;max-width:420px}label{display:block}input,button{font:inherit;font-size:16px}'+
    'a{font-weight:650;color:'+accent+'}a:focus-visible{outline:2px solid '+accent+';outline-offset:3px}</style>'+
    '<main><h1>'+html(location.title)+'</h1>'+searchForm+'<h2>Published packages</h2><ul>'+content+'</ul><a href="'+html(site+"/request") +
    '" target="_top">Open full booking page</a></main></html>',
    {headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
      "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors "+(origins.join(" ")||"'none'"),
      "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow","Referrer-Policy":"no-referrer"}});
}
