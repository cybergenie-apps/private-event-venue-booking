import { createHash } from "node:crypto";
import { z } from "zod";
import { admin,must } from "./database";
import { csvCell,readCsv } from "./csv";
import type { Profile } from "./model";
import { importRecords } from "./operations";
import { assertOperator,entityFor } from "./records";
import { AppError,parse,uuid } from "./validation";

const kindName=z.string().min(2).max(40);
export async function venueImportSettings(profile:Profile,kind:string) {
  assertOperator(profile);
  entityFor(kind);
  const db=admin();
  const [mappings,batches]=await Promise.all([
    db.from("app_import_maps").select("name,columns").eq("owner_id",profile.id).eq("kind",kind).order("name").limit(50).then(must),
    db.from("app_import_batches").select("id,created_at,undone_at").eq("owner_id",profile.id).eq("kind",kind)
      .order("created_at",{ascending:false}).limit(10).then(must),
  ]);
  return {mappings,batches};
}

export async function importMapped(profile:Profile,input:unknown) {
  assertOperator(profile);
  const form=parse(z.object({
    kind:kindName,csv:z.string().max(60000),preview:z.boolean(),batch:uuid,
    mapping:z.record(z.string().max(120),z.string().max(180)),name:z.string().trim().max(80).default(""),
  }),input);
  const entity=entityFor(form.kind);
  const targets=new Set(["title","status","import_key",...entity.fields.map(row=>row.key)]);
  const columns=Object.keys(form.mapping).filter(key=>form.mapping[key]);
  if(!columns.includes("title")||columns.some(key=>!targets.has(key))) throw new AppError("Map the title and choose valid destination fields.");
  const incoming=readCsv(form.csv,false);
  if(!incoming.length||columns.some(key=>!(form.mapping[key] in incoming[0]))) throw new AppError("Choose a source column present in this CSV.");
  const csv=[columns,...incoming.map(row=>columns.map(key=>row[form.mapping[key]]))]
    .map(row=>row.map(csvCell).join(",")).join("\r\n");
  const db=admin();
  if(!form.preview) {
    const fingerprint=createHash("sha256").update(csv).digest("hex");
    must(await db.from("app_import_batches").upsert({id:form.batch,owner_id:profile.id,kind:form.kind,digest:fingerprint},
      {onConflict:"id",ignoreDuplicates:true}));
    const saved=must(await db.from("app_import_batches").select("digest,kind,owner_id,undone_at").eq("id",form.batch).maybeSingle());
    if(!saved||saved.owner_id!==profile.id||saved.kind!==form.kind||saved.digest!==fingerprint||saved.undone_at)
      throw new AppError("This import batch changed. Preview the file again.",409);
    if(form.name) must(await db.from("app_import_maps").upsert({owner_id:profile.id,kind:form.kind,name:form.name,columns:form.mapping},
      {onConflict:"owner_id,kind,name"}));
  }
  return importRecords(form.kind,csv,form.preview,profile,form.preview?undefined:form.batch);
}

export async function undoVenueImport(profile:Profile,batch:string) {
  assertOperator(profile);
  return must(await admin().rpc("app_undo_import",{p_actor:profile.id,p_batch:parse(uuid,batch)}));
}
