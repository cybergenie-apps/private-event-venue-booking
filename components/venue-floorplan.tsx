"use client";
import type { Furnishing } from "@/lib/floor-layout";
import { floorItems,floorWarnings,starterFloor } from "@/lib/floor-layout";

export function FloorDiagram({items,room}:{items:Furnishing[];room:{width:number;depth:number}}) {
  return <svg className="floor-diagram" role="img" aria-label="Floor plan" viewBox={`0 0 ${room.width || 40} ${room.depth || 30}`}>
    {items.map(item=><g key={item.id}>
      <rect className={"floor-item "+item.kind.toLowerCase()} x={item.x} y={item.y} width={item.width} height={item.height} rx={.25}/>
      <text x={item.x+item.width/2} y={item.y+item.height/2} textAnchor="middle" dominantBaseline="central"
        fontSize={Math.min(item.width/5,item.height/2,1.65)}>{item.label}</text>
    </g>)}
  </svg>;
}
export function FloorPlanEditor({value,room,guests,capacity,change}:{
  value:unknown;room:{width:number;depth:number;clearance:number};guests:number;capacity:number;change:(value:string)=>void;
}) {
  const items=floorItems(value);
  const warnings=floorWarnings(items,room,guests,capacity);
  function replace(id:string,details:Partial<Furnishing>) {
    change(JSON.stringify(items.map(row=>row.id===id?{...row,...details}:row)));
  }
  return <section className="pad-divider panel-gap">
    <h3>Room diagram</h3><p>Coordinates and dimensions are in feet. Use the number fields to move or resize an item.</p>
    <FloorDiagram items={items} room={room}/>
    <div className="actions panel-gap">
      <button type="button" className="button subtle" onClick={()=>change(JSON.stringify(starterFloor(room,guests,items.filter(row=>row.kind==="Obstacle"))))}>Build starting layout</button>
      <button type="button" className="button subtle" disabled={items.length>=100} onClick={()=>change(JSON.stringify([...items,{
        id:crypto.randomUUID(),label:"Furniture "+(items.length+1),kind:"Table",x:room.clearance,y:room.clearance,width:6,height:4,seats:6,
      }]))}>Add item</button>
    </div>
    {warnings.length?<ul className="notice">{warnings.slice(0,12).map((warning,index)=><li key={warning+index}>{warning}</li>)}</ul>:null}
    {items.map(item=><details key={item.id} className="pad-divider panel-gap"><summary>{item.label} · {item.kind}</summary>
      <div className="form-grid">
        <label className="field"><span>Label</span><input value={item.label} maxLength={50} onChange={event=>replace(item.id,{label:event.target.value||"Furniture"})}/></label>
        <label className="field"><span>Item type</span><select value={item.kind} onChange={event=>replace(item.id,{kind:event.target.value as Furnishing["kind"]})}>
          {["Table","Chair","Stage","Obstacle"].map(value=><option key={value}>{value}</option>)}</select></label>
        {(["x","y","width","height","seats"] as const).map(key=><label className="field" key={key}>
          <span>{key[0].toUpperCase()+key.slice(1)}</span><input type="number" min={key==="width"||key==="height"?0.5:0}
            step={key==="seats"?1:.5} max={key==="seats"?30:key==="width"||key==="height"?200:1000} value={item[key]}
            onChange={event=>{ if(event.target.value==="") return; const number=Number(event.target.value); if(event.target.validity.valid)replace(item.id,{[key]:number}); }}/>
        </label>)}
        <button type="button" className="button subtle" onClick={()=>change(JSON.stringify(items.filter(row=>row.id!==item.id)))}>Remove item</button>
      </div>
    </details>)}
  </section>;
}
