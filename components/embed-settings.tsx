"use client";

import type { AppRecord } from "@/lib/model";

export function EmbedSettings({location}:{location:AppRecord}) {
  const origin=typeof window==="undefined"?"":window.location.origin;
  const src=origin+"/embed?location="+location.id;
  const installation='<iframe src="'+src+'" width="100%" height="440" title="Online booking" loading="lazy"></iframe>';
  return <section className="panel-gap pad-divider">
    <h3>Booking widget</h3>
    <p>Allow each website origin in this location’s settings before installing its widget.</p>
    <label className="field"><span>Embed snippet</span><textarea value={installation} readOnly rows={3}/></label>
    <a className="button subtle" href={src} target="_blank" rel="noreferrer">Preview widget</a>
  </section>;
}
