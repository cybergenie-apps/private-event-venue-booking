import { z } from "zod";
import { AppError,parse } from "./validation";

const furnishing=z.object({
  id:z.string().min(1).max(40),label:z.string().trim().min(1).max(50),
  kind:z.enum(["Table","Chair","Stage","Obstacle"]),
  x:z.number().min(0).max(1000),y:z.number().min(0).max(1000),width:z.number().min(.5).max(200),
  height:z.number().min(.5).max(200),seats:z.number().int().min(0).max(30),
});
export type Furnishing=z.infer<typeof furnishing>;
export function floorItems(value:unknown) {
  try {
    return parse(z.array(furnishing).max(100),typeof value==="string"?JSON.parse(value||"[]"):value??[]);
  }catch{throw new AppError("Check the floor plan and use at most 100 items.");}
}

function intersects(a:Furnishing,b:Furnishing,clearance:number) {
  return a.x<b.x+b.width+clearance && a.x+a.width+clearance>b.x &&
    a.y<b.y+b.height+clearance && a.y+a.height+clearance>b.y;
}

export function floorWarnings(items:Furnishing[],room:{width:number;depth:number;clearance:number},guestCount:number,capacity:number) {
  const problems:string[]=[];
  if(room.width<=0 || room.depth<=0) problems.push("Set the room width and depth.");
  if(capacity && guestCount>capacity) problems.push("The guest count exceeds the room capacity.");
  const seats=items.reduce((total,item)=>total+item.seats,0);
  if(guestCount>seats) problems.push("There are "+seats+" seats for "+guestCount+" guests.");
  for(const [index,item] of items.entries()) {
    const margin=item.kind==="Obstacle"?0:room.clearance;
    if(item.x<margin||item.y<margin||item.x+item.width>room.width-margin||
      item.y+item.height>room.depth-margin) problems.push(item.label+" is outside the wall clearance.");
    for(const other of items.slice(0,index)) {
      if(intersects(item,other,room.clearance))
        problems.push(item.label+" conflicts with "+other.label+".");
    }
  }
  return problems;
}
export function starterFloor(room:{width:number;depth:number;clearance:number},guests:number,obstacles:Furnishing[]) {
  const items=[...obstacles];
  const stepX=6+room.clearance,stepY=4+room.clearance;
  let count=0;
  for(let y=room.clearance;y+4<=room.depth-room.clearance;y+=stepY) {
    for(let x=room.clearance;x+6<=room.width-room.clearance;x+=stepX) {
      if(count*6>=guests || items.length>=100) return items;
      const candidate:Furnishing={id:"table-"+(count+1),label:"Table "+(count+1),kind:"Table",x,y,width:6,height:4,seats:6};
      if(obstacles.some(other=>intersects(candidate,other,room.clearance)))continue;
      items.push(candidate);count++;
    }
  }
  return items;
}
