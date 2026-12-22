"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { definition } from "@/lib/definition";
import type { AppDefinition, AppRecord, Conversion, Entity, Profile, RecordDraft } from "@/lib/model";
import { closedStates, isOperator, labelFor, stringValue } from "@/lib/model";
import { workspaceDestination,workspaceSignIn } from "@/lib/auth-return";
import { fieldToDraft } from "@/lib/validation";
import { ApiError, displayDate, Failure, Glyph, messageOf, Money, requestJson, Status } from "./ui";
import { RecordEditor } from "./record-editor";
import { Dashboard, Team } from "./workspace-views";

const app:AppDefinition = definition;
type WorkspaceData = {profile:Profile;records:AppRecord[];team:Profile[];zone:string;mode:"live"|"demo"|"disabled"};
type Editing = {key:string;kind:string;record?:AppRecord;initial?:RecordDraft};

import { ProductionBoard,VenueAvailability } from "./venue-operations";

import { OperationsCalendar } from "./operations-calendar";

import { WorkspaceSearch } from "./workspace-search";
import { EquipmentStocktake } from "./equipment-stocktake";
import { VenueImportPanel } from "./venue-import-panel";
import { VenueFeeds, VenueReports } from "./venue-reports";

export function Workspace() {
  const router = useRouter();
  const [data,setData] = useState<WorkspaceData|null>(null);
  const [screen,setScreen] = useState("overview");
  const [search,setSearch] = useState("");
  const [filter,setFilter] = useState("");
  const [nav,setNav] = useState(false);
  const [error,setError] = useState("");
  const [editing,setEditing] = useState<Editing|null>(null);
  const [showOlder,setShowOlder] = useState(false);
  const [limit,setLimit] = useState(35);
  const [update,setUpdate] = useState("");
  const [signingOut,setSigningOut]=useState(false);

  useEffect(() => {
    let active = true;
    const destination=workspaceDestination(window.location.pathname+window.location.search);
    const signInHref=workspaceSignIn(destination);
    const restore=(event:PageTransitionEvent)=>{if(event.persisted)window.location.reload();};
    window.addEventListener("pageshow",restore);
    requestJson<WorkspaceData>("workspace").then((value) => {
      if (!active) return;
      setData(value);
      const target = new URLSearchParams(window.location.search).get("record");
      const record = value.records.find(({id}) => id === target);
      if (record) {setScreen(record.kind);setEditing({key:record.id,kind:record.kind,record});}
      else if (target) setError("This record is unavailable or you do not have access.");
    }).catch((error) => {
      if (!active) return;
      if (error instanceof ApiError && error.status === 401) router.replace(signInHref);
      else setError(messageOf(error));
    });
    return () => { active = false;window.removeEventListener("pageshow",restore); };
  },[router]);

  async function refresh() {
    const next = await requestJson<WorkspaceData>("workspace");
    setData(next);
    return next;
  }
  function navigate(screen:string) {
    setScreen(screen);setSearch("");setFilter("");setLimit(35);setShowOlder(false);setNav(false);setUpdate("");
  }
  function open(record:AppRecord) {
    setEditing({key:record.id,kind:record.kind,record});
  }
  function begin(kind:string,initial?:RecordDraft) {
    setEditing({key:kind+"-"+Date.now(), kind,initial});
  }
  function convert(record:AppRecord, action:Conversion) {
    const entity = app.entities.find(({key}) => key === action.target)!;
    const next:Record<string,unknown> = {};
    for (const [destination,source] of Object.entries(action.copy)) {
      const value = source === "$id" ? record.id : record.data[source];
      const field = entity.fields.find(({key}) => key === destination);
      if (field && value !== undefined) next[destination]=fieldToDraft(field,value);
    }
    begin(action.target,{kind:action.target,title:record.title,status:action.status,data:next});
  }
  async function saved(record:AppRecord) {
    setUpdate(labelFor(record.status) + " · " + record.title);
    setData((current) => current ? {...current,records:[record,...current.records.filter(({id}) => id!==record.id)]}:current);
    setEditing({key:record.id,kind:record.kind,record});
    await refresh().catch((error) => setError(messageOf(error)));
  }
  async function logout() {
    setSigningOut(true);setError("");
    try {
      await requestJson("auth",{command:"logout"});
      setData(null);setEditing(null);
      window.location.replace("/sign-in");
    } catch (error) {
      setError(messageOf(error)+" Use Sign out to retry.");
      setSigningOut(false);
    }
  }

  if (!data) return <div className="workspace-loading">
    <Image src="/cyber-genie.png" width={44} height={44} alt=""/>
    {error ? <><Failure>{error}</Failure><Link href="/sign-in" className="button subtle">Sign in</Link></>
      : <p role="status">Opening {app.title}…</p>}
  </div>;

  const {profile,records,team,zone,mode} = data;
  const operator = isOperator(profile);
  const entity = app.entities.find((entry) => entry.key === screen);
  const current = entity ? records.filter((item) => item.kind === entity.key) : [];
  const totals = new Map(app.entities.map(({key}) => [
    key,records.filter((row) => row.kind === key && !closedStates.has(row.status)).length,
  ]));
  const filtered = current.filter((row) => {
    if (filter && row.status !== filter) return false;
    if (!showOlder && !filter && closedStates.has(row.status)) return false;
    const query = search.trim().toLowerCase();
    return !query || [row.title,row.status,records.find(({id}) => id === row.customer_id)?.title,
      records.find(({id}) => id === row.location_id)?.title].some((value) => value?.toLowerCase().includes(query));
  });
  const screenName = entity?.plural ?? ({overview:"Overview",availability:"Find a space",production:"Production board",search:"Search workspace",calendar:"Calendar",reports:"Reports",team:"Team access"}[screen] || app.title);
  const editorEntity = editing && app.entities.find(({key}) => key === editing.kind);
  const sections = [
    {id:"operations",label:"Operations"},
    {id:"people",label:"People"},
    {id:"configure",label:"Settings"},
  ];

  return <div className="workspace-shell">
    {nav ? <button type="button" className="nav-shade" onClick={() => setNav(false)} aria-label="Close menu"/>:null}
    <aside className={"sidebar"+(nav?" open":"")}>
      <Link className="side-product" href="/">
        <Image src="/cyber-genie.png" width={38} height={38} alt=""/>
        <span><strong>{app.title}</strong><small>Cyber Genie</small></span>
      </Link>
      <nav aria-label="Workspace navigation">
        <div className="nav-group">
          <button className={screen==="overview"?"selected":""} aria-current={screen==="overview"?"page":undefined}
            onClick={() => navigate("overview")}><Glyph name="overview"/><span>Overview</span></button>
          {operator ? <>
            <button type="button" className={screen==="availability"?"selected":""} onClick={()=>navigate("availability")}><Glyph name="search"/><span>Find a space</span></button>
            <button type="button" className={screen==="production"?"selected":""} onClick={()=>navigate("production")}><Glyph name="clock"/><span>Production board</span></button>
          </>:null}
          {operator?<button type="button" className={screen==="search"?"selected":""} onClick={()=>navigate("search")}>
            <Glyph name="search"/><span>Search workspace</span></button>:null}
          <button className={screen==="calendar"?"selected":""} aria-current={screen==="calendar"?"page":undefined}
            onClick={() => navigate("calendar")}><Glyph name="calendar"/><span>Calendar</span></button>
        </div>
        {sections.map((group) => {
          const items = app.entities.filter((item) => item.section === group.id && (operator || records.some((row) => row.kind === item.key)));
          return items.length ? <div className="nav-group" key={group.id}>
            <p>{group.label}</p>
            {items.map((entry) => <button key={entry.key} type="button" data-testid={"nav-"+entry.key}
              className={screen===entry.key?"selected":""} aria-current={screen===entry.key?"page":undefined}
              onClick={() => navigate(entry.key)} title={entry.plural}>
              <Glyph name={entry.icon}/><span>{entry.plural}</span>
              {app.focus.includes(entry.key) && totals.get(entry.key) ? <small>{totals.get(entry.key)}</small>:null}
            </button>)}
          </div> : null;
        })}
        {operator ? <div className="nav-group extra">
          <button className={screen==="reports"?"selected":""} onClick={() => navigate("reports")}><Glyph name="activity"/><span>Reports</span></button>
          {["owner","manager"].includes(profile.role) ? <button className={screen==="team"?"selected":""}
            onClick={() => navigate("team")}><Glyph name="settings"/><span>Team access</span></button>:null}
        </div>:null}
      </nav>
      <div className="sidebar-footer"><span className="person-mark">{profile.name.slice(0,1)}</span>
        <span><strong>{profile.name}</strong><small>{labelFor(profile.role)}</small></span>
        <button type="button" className="sign-out" disabled={signingOut} onClick={logout}>{signingOut?"Signing out…":"Sign out"}</button>
      </div>
    </aside>
    <div className="workspace-main">
      <header className="workspace-header">
        <div className="breadcrumb"><button className="button icon subtle nav-trigger" aria-label="Open navigation" onClick={() => setNav(true)}>
          <Glyph name="menu"/></button><span>Workspace</span><Glyph name="chevron" size={13}/><strong>{screenName}</strong></div>
        <div className="header-actions">
          {mode === "demo" ? <span className="environment"><span/>Local demo</span> : null}
          <Link className="button subtle small" href="/request">Public page <Glyph name="right" size={15}/></Link>
        </div>
      </header>
      <main className="workspace-content">
        {error ? <Failure>{error}</Failure> : null}
        {update ? <div className="notice subtle-note" role="status"><Glyph name="check" size={16}/>{update}
          <button className="icon plain" aria-label="Dismiss status" onClick={() => setUpdate("")}><Glyph name="close" size={14}/></button></div>:null}
        {screen==="overview" ? <Dashboard profile={profile} records={records} zone={zone} onOpen={open} onNavigate={navigate}
          onAdd={() => begin(app.focus[0])}/>:null}
        {screen==="availability" && operator ? <VenueAvailability records={records} onChoose={begin}/>:null}
        {screen==="production" && operator ? <ProductionBoard records={records} zone={zone} onOpen={open}/>:null}
        {screen==="search" && operator?<WorkspaceSearch onOpen={open}/>:null}
        {screen==="calendar" ? <><OperationsCalendar records={records} zone={zone} onOpen={open}/>{operator?<VenueFeeds records={records}/>:null}</>:null}
        {screen==="reports" && operator ? <VenueReports records={records} onOpen={open}/>:null}
        {screen==="team" && operator ? <Team team={team} records={records} profile={profile} mode={mode} refresh={refresh}/>:null}
        {entity ? <>
          <div className="view-heading">
            <div><h1>{entity.plural}</h1><p>{entity.description}</p></div>
            {operator ? <button className="button primary" type="button" onClick={() => begin(entity.key)}>
              <Glyph name="plus"/> New {entity.label.toLowerCase()}</button> : null}
          </div>
          {entity.key==="equipment"&&operator?<EquipmentStocktake records={records} onOpen={open} zone={zone}/>:null}
          <RecordsTable key={entity.key} entity={entity} records={records} filtered={filtered} search={search} filter={filter}
            zone={zone} operator={operator} older={showOlder} limit={limit} onSearch={setSearch} onFilter={setFilter}
            onOlder={setShowOlder} onLimit={() => setLimit((value) => value+35)} onOpen={open} reload={refresh}/>
        </>:null}
      </main>
    </div>
    {editing && editorEntity ? <RecordEditor key={editing.key} entity={editorEntity} record={editing.record}
      initial={editing.initial} records={records} people={team} profile={profile} zone={zone} mode={mode}
      onClose={() => setEditing(null)} onSave={saved} onConvert={convert} onOpen={open} reload={refresh}/> : null}
  </div>;
}

type TableProps = {
  entity:Entity; records:AppRecord[]; filtered:AppRecord[]; search:string;filter:string;zone:string;operator:boolean;older:boolean;limit:number;
  onSearch:(value:string)=>void;onFilter:(value:string)=>void;onOlder:(value:boolean)=>void;onLimit:()=>void;
  onOpen:(record:AppRecord)=>void;reload:()=>Promise<unknown>;
};


function RecordsTable({entity,records,filtered,search,filter,zone,operator,older,limit,onSearch,onFilter,onOlder,onLimit,onOpen,reload}:TableProps) {
  const [importOpen,setImportOpen] = useState(false);
  const hasSchedule = entity.fields.some((field) => field.key === "starts_at") || !!entity.reserve?.occurrence;
  const hasMoney = entity.fields.some((field) => field.key === "amount") || !!entity.payments;
  return <div className="panel records-panel">
    <div className="table-toolbar">
      <label className="search-box"><Glyph name="search"/><input aria-label={"Search "+entity.plural.toLowerCase()}
        placeholder={"Search "+entity.plural.toLowerCase()+"…"} value={search} onChange={(event) => onSearch(event.target.value)}/></label>
      <select aria-label="Filter by status" value={filter} onChange={(event) => onFilter(event.target.value)}>
        <option value="">All active statuses</option>
        {entity.states.map((state) => <option key={state} value={state}>{labelFor(state)}</option>)}
      </select>
      <label className="toggle-line toolbar-toggle"><input type="checkbox" checked={older} onChange={(event) => onOlder(event.target.checked)}/><span>Archived</span></label>
      {operator ? <div className="table-actions">
        <button className="button subtle small" onClick={()=>setImportOpen(!importOpen)}>Import CSV</button>
        <a className="button subtle small" href={"/api/export?kind="+entity.key}><Glyph name="download" size={16}/> Export</a>
      </div>:null}
    </div>
    {importOpen?<VenueImportPanel entity={entity} reload={reload}/>:null}
    {filtered.length ? <div className="table-scroll"><table>
      <thead><tr><th scope="col">{entity.label}</th><th scope="col">Status</th>
        {hasSchedule ? <th scope="col">Scheduled</th>:null}
        {hasMoney ? <th scope="col" className="numeric">Total</th>:null}
        <th scope="col" className="column-updated">Updated</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
      <tbody>{filtered.slice(0,limit).map((row) => {
        const detail = records.find(({id}) => id === row.customer_id)?.title ??
          records.find(({id}) => id === row.location_id)?.title ?? stringValue(row.data.description);
        return <tr key={row.id}>
          <td><button type="button" className="table-record" onClick={() => onOpen(row)}>
            <span className="record-mark"><Glyph name={entity.icon} size={17}/></span>
            <span><strong>{row.title}</strong>{detail ? <small>{detail}</small>:null}</span></button></td>
          <td><Status value={row.status}/></td>
          {hasSchedule ? <td className="nowrap">{displayDate(row.starts_at,stringValue(row.data.timezone)||zone)}</td>:null}
          {hasMoney ? <td className="numeric">{row.amount_cents ? Money(row.amount_cents) : "—"}</td>:null}
          <td className="muted nowrap column-updated">{displayDate(row.updated_at,zone,false)}</td>
          <td><button className="button quiet icon" aria-label={"Open "+row.title} onClick={() => onOpen(row)}><Glyph name="chevron" size={16}/></button></td>
        </tr>;
      })}</tbody>
    </table></div> : <div className="empty-state"><span className="feature-icon"><Glyph name={entity.icon} size={22}/></span>
      <h2>No {entity.plural.toLowerCase()} to show</h2><p>{search||filter ? "Try another search or status.":"New records will appear here as they are created."}</p></div>}
    {filtered.length > limit ? <div className="table-footer"><button className="button subtle" onClick={onLimit}>Show more</button></div>:null}
    {filtered.length ? <div className="record-count">{filtered.length} {filtered.length === 1 ? "record" : "records"}</div>:null}
  </div>;
}
