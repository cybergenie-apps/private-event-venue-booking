import Link from "next/link";
import { PublicHeader } from "@/components/branding";
import { Glyph } from "@/components/ui";
import { publicPageMetadata } from "@/lib/site-visibility";
import { definition } from "@/lib/definition";

export function generateMetadata() {
  return publicPageMetadata("Private event bookings | Venue Booking",
    "Request a private event, explore venue packages, and arrange a room and date for your group.","/");
}

export default function Home() {
  return <>
    <PublicHeader/>
    <main className="public-frame landing">
      <div className="landing-copy">
        <p className="eyebrow">{definition.title}</p>
        <h1>{definition.headline}</h1>
        <p className="lede">{definition.summary}</p>
        <div className="actions">
          <Link className="button primary" href="/request">{definition.intake[0].label}<Glyph name="right"/></Link>
          <Link className="button subtle" href="/workspace">Open workspace</Link>
        </div>
      </div>
      <div className="landing-services" aria-label="Public actions">
        {definition.intake.map((mode,index) => <Link key={mode.key} href={"/request?mode="+mode.key} className="landing-service">
          <span className="feature-icon"><Glyph name={index === 0 ? "calendar":"inbox"} size={22}/></span>
          <span><strong>{mode.label}</strong><small>{mode.description}</small></span><Glyph name="chevron"/>
        </Link>)}
      </div>
    </main>
  </>;
}
