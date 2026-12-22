import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { definition } from "../../lib/definition";
import type { AppRecord, PublicOffer } from "../../lib/model";
import { localInput,toInstant } from "../../lib/validation";
import { weeklyOccurrences } from "../../lib/weekly-occurrences";

const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;vendor:string;ownerEmail:string;vendorEmail:string;guestEmail:string;
  otherEmail:string;scopedEmail:string;password:string;unusedAt:string;unusedEnd:string;
};
const zone = "America/Los_Angeles";
const dialog = (page:Page) => page.getByRole("dialog");
const uniqueEmail = (prefix:string) => prefix+"-"+randomUUID().slice(0,8)+"@example.test";

const testWithGuest = test.extend<{guest:Page}>({
  guest: async ({browser,baseURL},runWithGuest) => {
    const page = await browser.newPage({baseURL,viewport:{width:1360,height:940}});
    try { await runWithGuest(page); }
    finally { await page.close(); }
  },
});

async function signIn(page:Page,email=fixture.ownerEmail) {
  await page.goto("/sign-in");
  await page.getByLabel("Email",{exact:true}).fill(email);
  await page.getByLabel("Password",{exact:true}).fill(fixture.password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible({timeout:30000});
}
async function contact(page:Page,name:string,email:string) {
  await page.getByLabel("Name",{exact:true}).fill(name);
  await page.getByLabel("Email",{exact:true}).fill(email);
}
async function save(page:Page,button:string) {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/record" &&
    response.request().method() === "POST");
  await dialog(page).getByRole("button",{name:button,exact:true}).click();
  const response = await request;
  expect(response.ok(),await response.text()).toBeTruthy();
  return await response.json() as AppRecord;
}
async function chooseRow(page:Page,type:string,title:string) {
  await page.getByTestId("nav-"+type).click();
  await page.locator(".table-record").filter({hasText:title}).click();
  await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible();
}
async function openLink(page:Page) {
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Create customer link",exact:true}).click();
  await expect(dialog(page).getByRole("link",{name:"Open customer link"})).toBeVisible();
  return await dialog(page).getByLabel("Customer link",{exact:true}).inputValue();
}
async function accept(page:Page,button:string) {
  await page.getByRole("button",{name:button,exact:true}).click();
  await page.getByLabel("Full name",{exact:true}).fill("Avery Test Guest");
  await page.getByLabel("I agree to the terms shown above.").check();
  await page.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await expect(page.getByText("Accepted by Avery Test Guest.")).toBeVisible();
}
async function pay(page:Page,button:RegExp) {
  await page.getByRole("button",{name:button}).click();
  await expect(page.getByRole("heading",{name:"Local test checkout"})).toBeVisible();
  await page.getByRole("button",{name:"Complete test payment",exact:true}).click();
  await expect(page.getByText("Test payment recorded. No money was collected.")).toBeVisible();
}
function timeFields(page:Page) {
  return Promise.all([
    dialog(page).getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone)),
    dialog(page).getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone)),
  ]);
}

test("operator workspace and public flow render on desktop and mobile",async ({page}) => {
  mkdirSync("artifacts",{recursive:true});
  const consoleErrors:string[]=[];
  page.on("pageerror",(error)=>consoleErrors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:definition.headline})).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.screenshot({path:"artifacts/desktop-workspace.png",fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("button",{name:"Open navigation"})).toBeVisible();
  await page.getByRole("button",{name:"Open navigation"}).click();
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Overview",exact:true}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({path:"artifacts/mobile-workspace.png",fullPage:true});
  await page.goto("/request");
  await expect(page.getByRole("heading",{name:definition.intake[0].label,exact:true})).toBeVisible();
  if (definition.intake[0] && "catalog" in definition.intake[0]) {
    await expect(page.getByText("Loading availability…")).toHaveCount(0,{timeout:30000});
  }
  await page.screenshot({path:"artifacts/mobile-request.png",fullPage:true});
  expect(consoleErrors).toEqual([]);
});

test("basic CSV preview, repeatable imports, and export through operator API",async ({page}) => {
  await signIn(page);
  const csv = 'import_key,title,email,notes\nfixture_csv,"Import QA Contact",import-qa@example.test,"Test, with punctuation"';
  const preview = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:true}});
  expect(preview.ok(),await preview.text()).toBeTruthy();
  const rows = await preview.json();
  expect(["ready","already imported"]).toContain(rows[0].status);
  await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  const repeated = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  expect((await repeated.json())[0].status).toBe("already imported");
  const result = await page.request.get("/api/export?kind=customer");
  expect(result.ok()).toBeTruthy();
  expect(await result.text()).toContain("Import QA Contact");
});

testWithGuest("category workflow from public form to a persisted outcome",async ({page,guest}) => {
  const email = uniqueEmail("public");
  const slug:string = definition.slug;
  if (slug === "venue-booking") {
    await guest.goto("/request?mode=inquiry");
    await contact(guest,"Avery Event",email);
    await guest.getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone));
    await guest.getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone));
    await guest.getByLabel("Occasion",{exact:true}).fill("Team appreciation");
    await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await expect(guest.getByRole("heading",{name:"Inquiry from Avery Event"})).toBeVisible();

    await signIn(page);
    const all=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
    const inquiry=all.find(row=>row.kind==="inquiry"&&row.title==="Inquiry from Avery Event")!;
    const person=all.find(row=>row.id===inquiry.customer_id)!;
    const confirmed=await page.request.post("/api/record",{data:{id:person.id,kind:person.kind,title:person.title,
      version:person.version,data:{confirm_identity:true}}});
    expect(confirmed.ok(),await confirmed.text()).toBeTruthy();
    await page.reload();
    await chooseRow(page,"inquiry","Inquiry from Avery Event");
    await dialog(page).getByRole("button",{name:"Create event from inquiry",exact:false}).click();
    await dialog(page).getByLabel("Name",{exact:true}).fill("Avery private dinner");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("proposed");
    await dialog(page).getByLabel("Garden Room",{exact:true}).check();
    await dialog(page).getByLabel("Total",{exact:true}).fill("1600");
    await dialog(page).getByLabel("Deposit",{exact:true}).fill("350");
    await dialog(page).getByLabel("Proposal and contract terms",{exact:true}).fill("Please confirm the date and deposit.");
    const event = await save(page,"Create event");
    const shared=await openLink(page);
    await guest.goto(shared);
    const token=new URL(shared,guest.url()).pathname.split("/").at(-1);
    const review=(await (await guest.request.get("/api/portal?token="+token)).json()).review;
    const revised=await page.request.post("/api/record",{data:{id:event.id,kind:event.kind,title:event.title,version:event.version,
      data:{contract:"Please confirm the updated date and deposit."}}});
    expect(revised.ok(),await revised.text()).toBeTruthy();
    const stale=await guest.request.post("/api/portal",{data:{token,command:"accept",text:"Avery Event",review:{...review,consent:true}}});
    expect(stale.status()).toBe(409);
    const before=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
    expect(before.some(row=>row.kind==="invoice" && row.parent_id===event.id)).toBeFalsy();
    await guest.reload();
    await accept(guest,"Accept proposal");
    await guest.screenshot({path:"artifacts/accepted-proposal.png",animations:"disabled",fullPage:true});
    const invoices=guest.getByRole("heading",{name:"Booking invoices",exact:true});
    await expect(invoices).toBeVisible();
    await guest.locator("section").filter({has:invoices}).getByRole("button",{name:/INV-/}).click();
    await pay(guest,/^Pay invoice/);
    await guest.screenshot({path:"artifacts/booking-invoice.png",animations:"disabled",fullPage:true});
    const bookingSummary=await guest.request.get("/api/portal?token="+token);
    expect((await bookingSummary.json())).toMatchObject({paid_cents:35000,unbilled_cents:125000});
    await page.goto("/workspace?record="+event.id);
    await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("accepted");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("confirmed");
    const outcome = await save(page,"Save changes");
    expect(outcome.status).toBe("confirmed");
    const workspace=await page.request.get("/api/workspace");
    expect(workspace.ok()).toBeTruthy();
    const invoiceRows=((await workspace.json()).records as AppRecord[]).filter(row=>row.kind==="invoice" && row.parent_id===event.id);
    expect(invoiceRows.map(row=>[row.status,row.data.paid_cents])).toContainEqual(["paid",35000]);
    await page.goto("/workspace/print?id="+event.id);
    await expect(page.getByRole("heading",{name:"Avery private dinner"})).toBeVisible();
    await expect(page.getByText(/Banquet event order/)).toBeVisible();
    await page.screenshot({path:"artifacts/banquet-event-order.png",animations:"disabled",fullPage:true});
    return;
  }
  if (slug === "home-service-ops") {
    await guest.goto("/request?mode=request");
    await contact(guest,"Avery Home",email);
    await guest.getByLabel("Service address",{exact:true}).fill("77 Demo Service Lane");
    await guest.getByLabel("What needs to be done",{exact:true}).fill("Inspect the filter and thermostat.");
    await guest.getByRole("button",{name:"Send request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await signIn(page);
    await chooseRow(page,"request","Service request from Avery Home");
    await dialog(page).getByRole("button",{name:"Draft an estimate",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("sent");
    await dialog(page).getByLabel("Total",{exact:true}).fill("140");
    const estimate = await save(page,"Create estimate");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept estimate");
    await page.goto("/workspace?record="+estimate.id);
    await dialog(page).getByRole("button",{name:"Schedule a job",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Riley Chen",{exact:true}).check();
    await timeFields(page);
    const job = await save(page,"Create job");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("completed");
    await dialog(page).getByLabel("Work performed",{exact:true}).fill("Replaced filter and verified thermostat.");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Create invoice",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("open");
    const invoice = await save(page,"Create invoice");
    expect(invoice.parent_id).toBe(job.id);
    await guest.goto(await openLink(page));
    await pay(guest,/^Pay invoice/);
    await expect(guest.getByRole("main").getByText("Paid",{exact:true}).first()).toBeVisible();
    return;
  }
  if (slug === "tenant-maintenance") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Suite 204/}).check();
    await contact(guest,"Avery Tenant",email);
    await guest.getByLabel("What needs attention",{exact:true}).fill("The door won’t latch.");
    await guest.getByLabel("Photo (optional)",{exact:true}).setInputFiles("public/cyber-genie.png");
    await guest.getByRole("button",{name:"Submit maintenance request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    const portal = guest.url();
    const title = "Maintenance request · Suite 204 · Executive office";
    await signIn(page);
    await chooseRow(page,"ticket",title);
    await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
    await expect(dialog(page).getByRole("link",{name:"cyber-genie.png"})).toBeVisible();
    await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("triaged");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("awaiting_approval");
    await dialog(page).getByLabel("Requested approval amount",{exact:true}).fill("95");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("approved");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Assigned team member",{exact:true}).selectOption({label:"Sam Rivera"});
    await timeFields(page);
    const ticket = await save(page,"Save changes");
    const vendorContext = await page.context().browser()!.newContext({baseURL:process.env.APP_URL});
    const vendor = await vendorContext.newPage();
    try {
      await signIn(vendor,fixture.vendorEmail);
      const denied = await vendor.request.get("/api/record?id="+fixture.ids.otherRecord);
      expect(denied.status()).toBe(404);
      await vendor.goto("/workspace?record="+ticket.id);
      await dialog(vendor).getByLabel("Status",{exact:true}).selectOption("completed");
      await dialog(vendor).getByLabel("Work completed",{exact:true}).fill("Door closer adjusted.");
      const done = await save(vendor,"Save changes");
      expect(done.data.internal_notes).toBeUndefined();
    } finally { await vendorContext.close(); }
    await guest.goto(portal);
    await expect(guest.getByText("Door closer adjusted.",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "tour-booking") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Evening Harbor Kayak/}).check();
    await contact(guest,"Avery Kayaker",email);
    await guest.getByRole("button",{name:"Reserve places",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
    await guest.getByLabel("Full name",{exact:true}).fill("Avery Kayaker");
    await guest.getByLabel("I agree to the terms shown above.").check();
    await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
    await expect(guest.getByText("Waiver recorded.",{exact:true})).toBeVisible();
    await pay(guest,/^Pay for booking/);
    const unavailable = await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"reservation",
      offer:fixture.ids.offer, name:"Competing guest",email:uniqueEmail("competition"),data:{quantity:1}}});
    expect(unavailable.status()).toBe(409);
    expect((await unavailable.json()).code).toBe("CAPACITY");
    await signIn(page);
    await chooseRow(page,"reservation","Booking · Evening Harbor Kayak");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    const booking = await save(page,"Save changes");
    expect(booking.status).toBe("checked_in");
    await page.goto("/workspace/print?id="+fixture.ids.offer);
    await expect(page.getByRole("heading",{name:"Guest manifest"})).toBeVisible();
    await expect(page.getByText("Signed",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "studio-booking") {
    await guest.goto("/request?mode=plan");
    await guest.getByRole("radio",{name:/Foundations Membership/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Choose this plan",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await pay(guest,/^Buy membership or pack/);
    await guest.getByRole("link",{name:"Book with this pass",exact:true}).click();
    await guest.getByRole("radio",{name:/Evening Flow/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Request a spot",exact:true}).click();
    await expect(guest.getByText(/on the waitlist/)).toBeVisible();
    await signIn(page);
    await chooseRow(page,"enrollment","Existing Evening Flow enrollment");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("cancelled");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Close record",exact:true}).click();
    await chooseRow(page,"enrollment","Enrollment · Evening Flow");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("reserved");
    const reserved = await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    await save(page,"Save changes");
    await page.goto("/workspace?record="+reserved.data.pass);
    await expect(dialog(page).getByText(/1 class credits used.*4 remaining/)).toBeVisible();
    return;
  }
  throw new Error("Unknown application workflow");
});

test("venue prep templates create the event tasks once",async ({page}) => {
  await signIn(page);
  await chooseRow(page,"event","Harbor team dinner");
  const eventEditor = dialog(page);
  await eventEditor.getByRole("button",{name:"Event tasks",exact:true}).click();
  await eventEditor.getByLabel("Task template").selectOption({label:"Private dinner prep"});
  await eventEditor.getByRole("button",{name:"Apply template"}).click();
  await expect(eventEditor.getByText("2 tasks added.",{exact:true})).toBeVisible();
  await expect(eventEditor.getByRole("button",{name:/Confirm the final headcount/})).toBeVisible();
  await expect(eventEditor.getByRole("button",{name:/Share setup instructions with the team/})).toBeVisible();
  await page.screenshot({path:"artifacts/event-prep-template.png",animations:"disabled",fullPage:true});
  await eventEditor.getByRole("button",{name:"Apply template"}).click();
  await expect(eventEditor.getByText("This template was already applied.",{exact:true})).toBeVisible();
  await expect(eventEditor.getByRole("button",{name:/Confirm the final headcount/})).toHaveCount(1);
  const response = await page.request.get("/api/workspace");
  const {records} = await response.json() as {records:AppRecord[]};
  const event = records.find((row) => row.id === fixture.ids.primary)!;
  const task = records.find((row) => row.title === "Confirm the final headcount")!;
  expect(task.parent_id).toBe(event.id);
  expect(task.customer_id).toBeNull();
  const start = localInput(event.starts_at!,zone);
  const due = new Date(Date.parse(start + ":00Z") - 3 * 86400000).toISOString().slice(0,16);
  expect(localInput(task.starts_at!,zone)).toBe(due);
});

test("signed webhook boundary and local outbox reject unauthorized calls",async ({page}) => {
  const badPayment = await page.request.post("/api/webhooks/stripe",{data:{id:"fixture"}});
  expect(badPayment.status()).toBe(400);
  const badText = await page.request.post("/api/webhooks/twilio/sms",{form:{MessageSid:"fixture"}});
  expect(badText.status()).toBe(400);
  expect((await page.request.get("/api/cron")).status()).toBe(401);
  await signIn(page);
  const processed = await page.request.post("/api/outbox/run",{data:{}});
  expect(processed.ok(),await processed.text()).toBeTruthy();
  expect((await processed.json()).claimed).toBeGreaterThan(0);
});


testWithGuest("native signing verifies the invited email and keeps the contract after an addendum",async ({page,guest})=>{
  const { admin }=await import("../../lib/database");
  const db=admin();
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("This signing test requires disposable local Supabase.");
  await signIn(page);
  async function agreement(type:"Contract"|"Addendum",title:string,terms:string,next?:string,end?:string) {
    const created=await page.request.post("/api/record",{data:{kind:"agreement",title,
      data:{event:fixture.ids.primary,terms,agreement_type:type,new_start:next,new_end:end}}});
    expect(created.ok(),await created.text()).toBeTruthy();
    const row=await created.json() as AppRecord;
    const sent=await page.request.post("/api/venue/agreements/send",{data:{id:row.id,version:row.version}});
    expect(sent.ok(),await sent.text()).toBeTruthy();
    const invite=await db.from("app_messages").select("body").eq("record_id",row.id).like("subject","Review and sign%").single();
    expect(invite.error).toBeNull();
    const path=new URL(invite.data?.body.split("\n").at(-1)??"").pathname;
    return {row,path,token:path.split("/").at(-1)};
  }
  async function sign(entry:Awaited<ReturnType<typeof agreement>>,name:string) {
    await guest.goto(entry.path);
    await expect(guest.getByRole("heading",{name:entry.row.title,exact:true})).toBeVisible();
    await guest.getByRole("button",{name:"Email my verification code"}).click();
    await expect(guest.getByText(/verification code was queued/)).toBeVisible();
    const message=await db.from("app_messages").select("body").eq("record_id",entry.row.id).eq("subject","Agreement verification code").single();
    expect(message.error).toBeNull();
    const code=message.data?.body.match(/\b\d{6}\b/)?.[0];
    expect(!!code).toBeTruthy();
    const visible=await page.request.get("/api/record?id="+entry.row.id);
    expect(visible.ok()).toBeTruthy();
    expect((await visible.json()).messages.some((job:{subject:string})=>job.subject==="Agreement verification code")).toBeFalsy();
    await guest.getByLabel("Verification code",{exact:true}).fill(code!);
    await guest.getByLabel("Full name",{exact:true}).fill(name);
    await guest.getByLabel(/I agree to these terms/).check();
    await guest.getByRole("button",{name:"Sign agreement",exact:true}).click();
    await expect(guest.getByText(new RegExp("Signed by "+name))).toBeVisible();
  }
  const contract=await agreement("Contract","Private dinner contract","Venue and guest agree to the original dinner terms.");
  const forwarded=await guest.request.post("/api/signing",{data:{action:"sign",token:contract.token,digest:"0".repeat(64),code:"000000",name:"Wrong guest",consent:true}});
  expect(forwarded.status()).toBe(409);
  await sign(contract,"Avery Event");
  const original=await guest.request.get("/api/signing?token="+contract.token);
  const originalView=await original.json() as {digest:string;terms:string;status:string};
  expect(originalView.status).toBe("signed");
  await guest.screenshot({path:"artifacts/native-signing.png",animations:"disabled",fullPage:true});
  const addendum=await agreement("Addendum","Private dinner date addendum","The parties agree to the new dinner date.",fixture.unusedAt,fixture.unusedEnd);
  await sign(addendum,"Avery Event");
  const after=await guest.request.get("/api/signing?token="+contract.token);
  expect(await after.json()).toMatchObject(originalView);
  const booking=await page.request.get("/api/workspace");
  const result=(await booking.json()).records.find((item:AppRecord)=>item.id===fixture.ids.primary) as AppRecord;
  expect(Date.parse(result.starts_at??"")).toBe(Date.parse(fixture.unusedAt));
});

test("one venue receipt allocates to two invoices and reverses as one entry",async ({page})=>{
  await signIn(page);
  const now=new Date().toISOString().slice(0,10);
  const invoices:AppRecord[]=[];
  for(const description of ["Extra bar service","Additional event staffing"]) {
    const invoice=await page.request.post("/api/venue/invoices",{data:{event:fixture.ids.primary,request:randomUUID(),stage:"extra",
      due:now,scheduled:false,amount:"100",description}});
    expect(invoice.ok(),await invoice.text()).toBeTruthy();
    invoices.push(await invoice.json() as AppRecord);
  }
  await page.goto("/workspace?record="+fixture.ids.primary);
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await expect(dialog(page).getByRole("heading",{name:"Allocate an offline receipt",exact:true})).toBeVisible();
  await page.screenshot({path:"artifacts/venue-invoice-receipt.png",animations:"disabled",fullPage:true});
  const receipt=randomUUID();
  const data={action:"post",event:fixture.ids.primary,receipt,received:now,tender:"check",reference:"Synthetic receipt 101",
    rows:invoices.map(row=>({id:row.id,amount:"40"}))};
  const first=await page.request.post("/api/venue/receipts",{data});
  expect(first.ok(),await first.text()).toBeTruthy();
  const replay=await page.request.post("/api/venue/receipts",{data});
  expect(replay.ok(),await replay.text()).toBeTruthy();
  for(const invoice of invoices) {
    const details=await page.request.get("/api/record?id="+invoice.id);
    const allocated=(await details.json()).payments as {id:string;amount:number;status:string;batch_receipt_id:string}[];
    expect(allocated).toHaveLength(1);
    expect(allocated[0]).toMatchObject({amount:4000,status:"paid",batch_receipt_id:receipt});
    const single=await page.request.post("/api/payments/offline/reverse",{data:{id:invoice.id,payment:allocated[0].id,reason:"Synthetic reversal"}});
    expect(single.status()).toBe(409);
  }
  const reversed=await page.request.post("/api/venue/receipts",{data:{action:"reverse",event:fixture.ids.primary,receipt,reason:"Correct the demo entry"}});
  expect(reversed.ok(),await reversed.text()).toBeTruthy();
  const checked=await page.request.get("/api/venue/receipts?event="+fixture.ids.primary);
  expect((await checked.json())[0].reversed_at).toBeTruthy();
});

testWithGuest("published room search hands off the inquiry and calendar subscriptions can be revoked",async ({page,guest})=>{
  await signIn(page);
  const snapshot=await page.request.get("/api/workspace");
  const rooms=(await snapshot.json()).records as AppRecord[];
  const room=rooms.find(row=>row.id===fixture.ids.space)!;
  const published=await page.request.post("/api/record",{data:{id:room.id,kind:room.kind,title:room.title,version:room.version,data:{public:true}}});
  expect(published.ok(),await published.text()).toBeTruthy();
  const later=(value:string)=>localInput(new Date(Date.parse(value)+2*86400000).toISOString(),zone);
  await guest.goto("/embed?"+new URLSearchParams({location:fixture.ids.site,starts:later(fixture.unusedAt),
    ends:later(fixture.unusedEnd),guests:"12"}));
  await expect(guest.getByRole("link",{name:"Request this room"})).toBeVisible();
  await guest.screenshot({path:"artifacts/venue-room-search.png",animations:"disabled",fullPage:true});
  await guest.getByRole("link",{name:"Request this room"}).click();
  await expect(guest.getByLabel("Estimated guest count",{exact:true})).toHaveValue("12");
  await expect(guest.getByText(room.title+" · ",{exact:false})).toBeVisible();
  await expect(guest.getByText(/Times shown in/)).toContainText("America/Los Angeles");
  await contact(guest,"Avery Room Search",uniqueEmail("room"));
  await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
  await expect(guest.getByText(room.title,{exact:true})).toBeVisible();
  const remoteRoom=await page.request.post("/api/record",{data:{kind:"space",title:"East coast public room",
    data:{location:fixture.ids.remote,capacity:1,guest_capacity:25,public:true}}});
  expect(remoteRoom.ok(),await remoteRoom.text()).toBeTruthy();
  const remote=await remoteRoom.json() as AppRecord;
  await guest.goto("/request?"+new URLSearchParams({mode:"inquiry",location:fixture.ids.remote,space:remote.id,
    starts:later(fixture.unusedAt),ends:later(fixture.unusedEnd),guests:"12"}));
  await expect(guest.getByText(/Times shown in/)).toContainText("America/New York");
  await expect(guest.getByText("East coast public room · North location")).toBeVisible();
  await contact(guest,"Remote room inquiry",uniqueEmail("remote-room"));
  const intake=guest.waitForResponse(response=>new URL(response.url()).pathname==="/api/intake" && response.request().method()==="POST");
  await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
  const created=await intake;
  expect(created.ok(),await created.text()).toBeTruthy();
  const {id:remoteInquiry}=await created.json();
  const all=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(Date.parse(all.find(row=>row.id===remoteInquiry)!.starts_at!)).toBe(Date.parse(toInstant(later(fixture.unusedAt),"America/New_York")));
  const feed=await page.request.post("/api/calendar/feeds",{data:{action:"issue",venue:fixture.ids.site}});
  expect(feed.ok(),await feed.text()).toBeTruthy();
  const url=(await feed.json()).url as string;
  const content=await guest.request.get(url);
  expect(content.ok()).toBeTruthy();
  expect(await content.text()).toContain("SUMMARY:Venue reservation");
  expect(await content.text()).not.toContain("Harbor team dinner");
  const feeds=await page.request.get("/api/calendar/feeds");
  const id=(await feeds.json())[0].id;
  const revoke=await page.request.post("/api/calendar/feeds",{data:{action:"revoke",id}});
  expect(revoke.ok()).toBeTruthy();
  expect((await guest.request.get(url)).status()).toBe(404);
});

test("room calendars include combined bookings on both sides of local midnight",async ({page})=>{
  await signIn(page);
  async function make(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const result=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(result.ok(),await result.text()).toBeTruthy();
    return await result.json() as AppRecord;
  }
  const venue=fixture.ids.site;
  const east=await make("space","East Terrace","active",{location:venue,guest_capacity:30});
  const west=await make("space","West Terrace","active",{location:venue,guest_capacity:30});
  const joined=await make("space","Entire Terrace","active",{location:venue,guest_capacity:60,sections:[east.id,west.id]});
  const today=new Date();
  const starts=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+2,0)).toISOString().slice(0,10);
  const ends=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+2,1)).toISOString().slice(0,10);
  await make("event","Terrace reception","held",{location:venue,customer:fixture.ids.member,spaces:[joined.id],
    starts_at:starts+"T21:00",ends_at:ends+"T01:00",guests:28});
  await page.reload();
  await page.getByRole("button",{name:"Calendar",exact:true}).click();
  const controls=page.locator(".v1-calendar-controls");
  await controls.getByLabel("Room").selectOption(east.id);
  const booking=page.getByRole("button",{name:/Terrace reception/});
  await page.getByRole("button",{name:"Day",exact:true}).click();
  await controls.getByLabel("Date",{exact:true}).fill(ends);
  await expect(booking).toBeVisible();
  await page.getByRole("button",{name:"Week",exact:true}).click();
  await expect(booking.first()).toBeVisible();
  await page.getByRole("button",{name:"Month",exact:true}).click();
  await expect(booking).toBeVisible();
  await controls.getByLabel("Date",{exact:true}).fill(starts);
  await expect(booking).toBeVisible();
  await controls.getByLabel("Room").selectOption(west.id);
  await expect(booking).toBeVisible();
  await controls.getByLabel("Room").selectOption(fixture.ids.space);
  await expect(booking).toHaveCount(0);
  await controls.getByLabel("Room").selectOption(east.id);
  await page.getByRole("button",{name:"Day",exact:true}).click();
  await controls.getByLabel("Date",{exact:true}).fill(ends);
  await page.screenshot({path:"artifacts/combined-room-calendar.png",animations:"disabled",fullPage:true});
  await booking.click();
  await expect(dialog(page).getByRole("heading",{name:"Terrace reception",exact:true})).toBeVisible();
});

test("mapped CSV commits once and retains records edited after the import",async ({page})=>{
  await signIn(page);
  const body={kind:"customer",preview:true,batch:randomUUID(),mapping:{title:"Client",email:"Email address",import_key:"External ID"},
    name:"Synthetic source",csv:"Client,Email address,External ID\nTest mapped A,mapped-a@example.test,example-a\nTest mapped B,mapped-b@example.test,example-b"};
  const preview=await page.request.post("/api/venue/imports",{data:body});
  expect(preview.ok(),await preview.text()).toBeTruthy();
  expect((await preview.json()).map((row:{status:string})=>row.status)).toEqual(["ready","ready"]);
  body.preview=false;
  for(const status of ["imported","already imported"]) {
    const uploaded=await page.request.post("/api/venue/imports",{data:body});
    expect(uploaded.ok(),await uploaded.text()).toBeTruthy();
    expect((await uploaded.json()).map((row:{status:string})=>row.status)).toEqual([status,status]);
  }
  const snapshot=await page.request.get("/api/workspace");
  const records=(await snapshot.json()).records as AppRecord[];
  const amended=records.find(row=>row.title==="Test mapped A")!;
  const edit=await page.request.post("/api/record",{data:{id:amended.id,kind:"customer",title:"Updated mapped A",version:amended.version}});
  expect(edit.ok(),await edit.text()).toBeTruthy();
  const undo=await page.request.post("/api/venue/imports/undo",{data:{batch:body.batch}});
  expect(undo.ok(),await undo.text()).toBeTruthy();
  const results=await undo.json() as {status:string}[];
  expect(results.map(row=>row.status).sort()).toEqual(["kept","removed"]);
});

test("approved floor plans print with the event and overlapping layouts are rejected",async ({page})=>{
  await signIn(page);
  const rows=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const event=rows.find(row=>row.id===fixture.ids.primary)!;
  const space=(event.data.spaces as string[])[0];
  const created=await page.request.post("/api/record",{data:{kind:"floor_plan",title:"Synthetic dinner floor plan",status:"draft",
    data:{event:event.id,space,width:65,depth:50,clearance:3}}});
  expect(created.ok(),await created.text()).toBeTruthy();
  const layout=await created.json() as AppRecord;
  await page.goto("/workspace?record="+layout.id);
  await dialog(page).getByRole("button",{name:"Build starting layout",exact:true}).click();
  await expect(dialog(page).getByRole("img",{name:"Floor plan",exact:true})).toBeVisible();
  await page.screenshot({path:"artifacts/event-floor-plan.png",animations:"disabled",fullPage:true});
  const status=dialog(page).getByLabel("Status",{exact:true});
  await status.selectOption("approved");
  const approved=await save(page,"Save changes");
  expect(approved.status).toBe("approved");
  const items=JSON.parse(String(approved.data.layout));
  items[1].x=items[0].x;
  items[1].y=items[0].y;
  const overlap=await page.request.post("/api/record",{data:{id:approved.id,kind:approved.kind,title:approved.title,
    version:approved.version,data:{layout:JSON.stringify(items)}}});
  expect(overlap.status()).toBe(400);
  await page.goto("/workspace/print?id="+event.id);
  await expect(page.getByRole("heading",{name:layout.title,exact:true})).toBeVisible();
});

testWithGuest("the booking widget loads on an allowed origin and is blocked on a second origin",async ({page,guest})=>{
  await signIn(page);
  const list=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const venue=list.find(row=>row.id===fixture.ids.site)!;
  const allowed="https://approved-venue.example.test";
  const unapproved="https://unapproved-venue.example.test";
  const frame="https://booking-widget.example.test/embed";
  const saved=await page.request.post("/api/record",{data:{id:venue.id,kind:venue.kind,version:venue.version,title:venue.title,
    data:{embed_origins:allowed}}});
  expect(saved.ok(),await saved.text()).toBeTruthy();
  const respond=await page.request.get("/embed?location="+venue.id);
  expect(respond.ok()).toBeTruthy();
  const policy=respond.headers()["content-security-policy"];
  expect(policy).toContain("frame-ancestors "+allowed);
  const content=await respond.text();
  await guest.route(frame,route=>route.fulfill({contentType:"text/html",headers:{"Content-Security-Policy":policy},body:content}));
  const host='<html lang="en"><title>Widget host</title><iframe title="Test booking widget" src="'+frame+'"></iframe></html>';
  for(const origin of [allowed,unapproved]) {
    await guest.route(origin+"/test-widget-host",route=>route.fulfill({contentType:"text/html",body:host}));
  }
  await guest.goto(allowed+"/test-widget-host");
  await expect(guest.frameLocator("iframe").getByRole("heading",{name:venue.title,exact:true})).toBeVisible();
  const blocked=guest.waitForEvent("console",{predicate:message=>message.text().includes("frame-ancestors")});
  await guest.goto(unapproved+"/test-widget-host");
  await blocked;
  await expect(guest.frameLocator("iframe").getByRole("heading",{name:venue.title,exact:true})).toHaveCount(0);
});

test("venue staff can save a personal dashboard layout and reset it",async ({page})=>{
  await signIn(page);
  const layout=page.getByTestId("dashboard-layout");
  const cards=page.getByTestId("dashboard-metrics").getByRole("button");
  await expect(cards.first()).toContainText("New inquiries");
  await layout.getByText("Customize dashboard",{exact:true}).click();
  await layout.getByRole("button",{name:"Move Confirmed events earlier"}).click();
  await layout.getByRole("button",{name:"Move Confirmed events earlier"}).click();
  await layout.getByRole("checkbox",{name:"Tasks to do"}).uncheck();
  await expect(cards.first()).toContainText("Confirmed events");
  await expect(cards).toHaveCount(3);
  await page.reload();
  await expect(cards.first()).toContainText("Confirmed events");
  await expect(cards).toHaveCount(3);
  await layout.getByText("Customize dashboard",{exact:true}).click();
  await page.screenshot({path:"artifacts/personal-dashboard.png",animations:"disabled",fullPage:true});
  await layout.getByRole("button",{name:"Reset dashboard layout"}).click();
  await expect(cards.first()).toContainText("New inquiries");
  await expect(cards).toHaveCount(4);
});

testWithGuest("weekly room bookings skip conflicts and the same request can be retried",async ({page,guest})=>{
  await signIn(page);
  async function put(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const result=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(result.ok(),await result.text()).toBeTruthy();
    return await result.json() as AppRecord;
  }
  const room=await put("space","Boardroom West","active",{location:fixture.ids.site,guest_capacity:30,capacity:1});
  const details={location:fixture.ids.site,customer:fixture.ids.member,spaces:[room.id],guests:16};
  const original=await put("event","Partner planning meeting","confirmed",{...details,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,amount:"950",contract:"Synthetic proposal terms"});
  const [unavailable,available]=weeklyOccurrences(original.starts_at!,original.ends_at!,zone,2);
  await put("event","Room already in use","confirmed",{...details,starts_at:unavailable.startsAt,ends_at:unavailable.endsAt});
  const body={id:original.id,version:original.version,count:2};
  expect((await guest.request.post("/api/venue/repeat",{data:body})).status()).toBe(401);
  await page.goto("/workspace?record="+original.id);
  await dialog(page).getByText("Repeat event weekly",{exact:true}).click();
  await dialog(page).getByRole("spinbutton",{name:"Number of weekly room bookings"}).fill("2");
  await dialog(page).getByRole("button",{name:"Reserve weekly rooms",exact:true}).click();
  const results=dialog(page).getByRole("list",{name:"Weekly reservation results"});
  await expect(results).toContainText("Room conflict");
  await expect(results).toContainText("Reserved");
  await results.scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/weekly-room-bookings.png",animations:"disabled",fullPage:true});
  const retried=await page.request.post("/api/venue/repeat",{data:body});
  expect(retried.ok(),await retried.text()).toBeTruthy();
  expect((await retried.json()).map((entry:{state:string})=>entry.state)).toEqual(["conflict","already_scheduled"]);
  const {records}=await (await page.request.get("/api/workspace")).json() as {records:AppRecord[]};
  const copies=records.filter(row=>row.id!==original.id&&row.title===original.title);
  expect(copies).toHaveLength(1);
  expect(copies[0].starts_at!.slice(0,19)).toBe(available.startsAt.slice(0,19));
  expect(copies[0].amount_cents).toBe(0);
  expect(copies[0].data.contract??"").toBe("");
  const wouldDoubleBook=await page.request.post("/api/record",{data:{kind:"event",title:"Conflicting follow-up",status:"confirmed",
    data:{...details,starts_at:available.startsAt,ends_at:available.endsAt}}});
  expect(wouldDoubleBook.status()).toBe(409);
});

test("public intake retries preserve the original acknowledgement and notification",async ({page})=>{
  const { admin,must }=await import("../../lib/database");
  const db=admin();
  const data={requestId:randomUUID(),mode:"inquiry",name:"Retry fixture",email:uniqueEmail("retry"),data:{guests:10}};
  const invalid=await page.request.post("/api/intake",{data:{...data,offer:fixture.ids.primary}});
  expect(invalid.status()).toBe(409);
  const [first,second]=await Promise.all([page.request.post("/api/intake",{data}),page.request.post("/api/intake",{data})]);
  expect(first.ok(),await first.text()).toBeTruthy();
  expect(second.ok(),await second.text()).toBeTruthy();
  const result=await first.json();
  expect(await second.json()).toEqual(result);
  must(await db.from("app_records").update({status:"qualified"}).eq("id",result.id));
  const retry=await page.request.post("/api/intake",{data});
  expect(await retry.json()).toEqual(result);
  expect((await page.request.post("/api/intake",{data:{...data,data:{guests:11}}})).status()).toBe(409);
  expect(must(await db.from("app_messages").select("id").eq("record_id",result.id))).toHaveLength(1);
  expect(must(await db.from("app_portal_links").select("record_id").eq("record_id",result.id))).toHaveLength(1);
  must(await db.from("app_intake").update({retry_until:new Date(Date.now()-1000).toISOString()}).eq("id",data.requestId));
  expect((await page.request.post("/api/intake",{data})).status()).toBe(409);
});

testWithGuest("package holds require the invited email and preserve returning contact details",async ({page,guest})=>{
  const {admin,first,must}=await import("../../lib/database");
  const db=admin();
  const email=uniqueEmail("verified");
  const contactId=randomUUID();
  must(await db.from("app_records").insert({id:contactId,kind:"customer",title:"Returning guest",status:"active",
    data:{email,phone:"+14155550181",identity_state:"verified",identity_email:email}}));
  const inquiry=await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"inquiry",name:"Unverified fixture",
    email,phone:"+14155550182",smsConsent:true,data:{guests:10}}});
  expect(inquiry.ok(),await inquiry.text()).toBeTruthy();
  const provisional=first(must(await db.from("app_records").select("customer_id").eq("id",(await inquiry.json()).id).single()));
  expect(provisional.customer_id).not.toBe(contactId);
  await guest.goto("/request?mode=package&offer="+fixture.ids.offer);
  await contact(guest,"Returning guest",email);
  const start=new Date(Date.parse(fixture.unusedAt)+7*86400000).toISOString();
  const end=new Date(Date.parse(fixture.unusedEnd)+7*86400000).toISOString();
  await guest.getByLabel("Starts at",{exact:true}).fill(localInput(start,zone));
  await guest.getByLabel("Ends at",{exact:true}).fill(localInput(end,zone));
  await guest.getByRole("button",{name:"Email verification code"}).click();
  await expect(guest.getByLabel("Email verification code",{exact:true})).toBeVisible();
  const pending=first(must(await db.from("app_messages").select("body,challenge_id").eq("recipient",email)
    .eq("subject","Venue booking verification code").single()));
  expect(must(await db.from("app_intake").select("id").eq("id",pending.challenge_id))).toHaveLength(0);
  const code=pending.body.match(/\b\d{6}\b/)?.[0];
  expect(code).toBeTruthy();
  await guest.getByLabel("Email verification code",{exact:true}).fill(code==="000000"?"111111":"000000");
  await guest.getByRole("button",{name:"Verify and hold package"}).click();
  await expect(guest.getByRole("alert").filter({hasText:"incorrect or expired"})).toBeVisible();
  await guest.getByLabel("Email verification code",{exact:true}).fill(code!);
  await guest.getByRole("button",{name:"Verify and hold package"}).click();
  await expect(guest).toHaveURL(/\/portal\//);
  const booking=first(must(await db.from("app_intake").select("record_id").eq("id",pending.challenge_id).single()));
  const event=first(must(await db.from("app_records").select("customer_id,status,hold_until").eq("id",booking.record_id).single()));
  expect(event.customer_id).toBe(contactId);
  expect(event.status).toBe("proposed");
  expect(Date.parse(event.hold_until)-Date.now()).toBeGreaterThan(23*3600000);
  const person=first(must(await db.from("app_records").select("data").eq("id",contactId).single()));
  expect(person.data.phone).toBe("+14155550181");
  expect(must(await db.from("app_allocations").select("record_id").eq("record_id",booking.record_id))).toHaveLength(1);
  const nextStart=new Date(Date.parse(start)+86400000).toISOString();
  const nextEnd=new Date(Date.parse(end)+86400000).toISOString();
  const catalog=(await (await guest.request.get("/api/public")).json()).catalog.package as PublicOffer[];
  const offerRevision=catalog.find(item=>item.id===fixture.ids.offer)?.revision;
  expect(offerRevision).toBeTruthy();
  const requests=Array.from({length:2},()=>({requestId:randomUUID(),mode:"package",offer:fixture.ids.offer,name:"Capacity fixture",
    offerRevision,email:uniqueEmail("capacity"),data:{starts_at:nextStart,ends_at:nextEnd,guests:10}}));
  for(const input of requests) {
    const issued=await guest.request.post("/api/intake",{data:input});
    expect(await issued.json()).toMatchObject({verification:"required"});
  }
  const verified=await Promise.all(requests.map(async input=>{
    const job=first(must(await db.from("app_messages").select("body").eq("challenge_id",input.requestId).single()));
    return {...input,verificationCode:job.body.match(/\b\d{6}\b/)![0]};
  }));
  const outcomes=await Promise.all(verified.map(input=>guest.request.post("/api/intake",{data:input})));
  expect(outcomes.filter(response=>response.ok())).toHaveLength(1);
  expect(outcomes.filter(response=>response.status()===409)).toHaveLength(1);
  expect(must(await db.from("app_intake").select("record_id").in("id",requests.map(input=>input.requestId)))).toHaveLength(1);
  const wrongVenue=randomUUID(),crossEmail=uniqueEmail("other-venue");
  must(await db.from("app_records").insert({id:wrongVenue,kind:"customer",title:"Verified at another venue",status:"active",
    location_id:fixture.ids.remote,data:{email:crossEmail,identity_state:"verified",identity_email:crossEmail,location:fixture.ids.remote}}));
  const crossInput={requestId:randomUUID(),mode:"package",offer:fixture.ids.offer,offerRevision,name:"Another venue guest",email:crossEmail,
    data:{starts_at:new Date(Date.parse(nextStart)+86400000).toISOString(),ends_at:new Date(Date.parse(nextEnd)+86400000).toISOString(),guests:10}};
  const challengeResponse=await guest.request.post("/api/intake",{data:crossInput});
  expect(await challengeResponse.json()).toMatchObject({verification:"required"});
  const crossCode=first(must(await db.from("app_messages").select("body").eq("challenge_id",crossInput.requestId).single())).body.match(/\b\d{6}\b/)![0];
  const crossHold=await guest.request.post("/api/intake",{data:{...crossInput,verificationCode:crossCode}});
  expect(crossHold.ok(),await crossHold.text()).toBeTruthy();
  const crossId=(await crossHold.json()).id;
  await signIn(page,fixture.scopedEmail);
  const scopedWorkspace=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const crossEvent=scopedWorkspace.find(item=>item.id===crossId)!;
  expect(crossEvent.customer_id).not.toBe(wrongVenue);
  expect(scopedWorkspace.find(item=>item.id===crossEvent.customer_id)?.location_id).toBe(fixture.ids.site);
  const updated=await page.request.post("/api/record",{data:{id:crossEvent.id,kind:crossEvent.kind,title:crossEvent.title,version:crossEvent.version,
    data:{production:"Synthetic venue staff update"}}});
  expect(updated.ok(),await updated.text()).toBeTruthy();

});

testWithGuest("a changed package requires a fresh review before the email code can allocate a room",async ({guest})=>{
  const {admin,first,must}=await import("../../lib/database");
  const db=admin();
  const existing=first(must(await db.from("app_records").select("*").eq("id",fixture.ids.offer).single())) as AppRecord;
  const offer=randomUUID(),email=uniqueEmail("changed-package");
  must(await db.from("app_records").insert({id:offer,kind:"package",title:"Synthetic package review",status:"active",
    data:existing.data,amount_cents:existing.amount_cents,location_id:existing.location_id}));
  try {
    await guest.goto("/request?mode=package&offer="+offer);
    await contact(guest,"Package review guest",email);
    const start=localInput(new Date(Date.parse(fixture.unusedAt)+15*86400000).toISOString(),zone);
    const end=localInput(new Date(Date.parse(fixture.unusedEnd)+15*86400000).toISOString(),zone);
    await guest.getByLabel("Starts at",{exact:true}).fill(start);
    await guest.getByLabel("Ends at",{exact:true}).fill(end);
    await guest.getByRole("button",{name:"Email verification code"}).click();
    await expect(guest.getByLabel("Email verification code",{exact:true})).toBeVisible();
    const pending=first(must(await db.from("app_messages").select("body,challenge_id").eq("recipient",email).single()));
    const code=pending.body.match(/\b\d{6}\b/)![0];
    must(await db.from("app_records").update({title:"Updated synthetic package review",version:2}).eq("id",offer));
    await guest.getByLabel("Email verification code",{exact:true}).fill(code);
    await guest.getByRole("button",{name:"Verify and hold package"}).click();
    await expect(guest.getByRole("alert").filter({hasText:"package changed"})).toBeVisible();
    await expect(guest.getByRole("radio",{name:/Updated synthetic package review/})).toBeVisible();
    await expect(guest.getByLabel("Email verification code",{exact:true})).toHaveCount(0);
    await expect(guest.getByLabel("Starts at",{exact:true})).toHaveValue(start);
    expect(must(await db.from("app_intake").select("id").eq("id",pending.challenge_id))).toHaveLength(0);
  } finally {
    must(await db.from("app_records").delete().eq("id",offer));
  }
});

testWithGuest("signed-out workspace links recover the authorized record and logout can be retried",async ({guest})=>{
  await guest.goto("/workspace?record="+fixture.ids.primary);
  await expect(guest).toHaveURL(/\/sign-in\?next=/);
  await guest.getByLabel("Email",{exact:true}).fill(fixture.ownerEmail);
  await guest.getByLabel("Password",{exact:true}).fill(fixture.password);
  await guest.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(guest).toHaveURL(/\/workspace\?record=/);
  await expect(dialog(guest)).toBeVisible();
  await dialog(guest).getByRole("button",{name:"Close record"}).click();
  const external=await guest.request.post("/api/auth",{data:{command:"password",returnTo:"https://example.test",email:fixture.ownerEmail,password:fixture.password}});
  expect(external.status()).toBe(400);
  await guest.route("**/api/auth",route=>route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"Sign-out unavailable"})}));
  await guest.getByRole("button",{name:"Sign out",exact:true}).click();
  await expect(guest.getByRole("alert").filter({hasText:"retry"})).toBeVisible();
  await expect(guest).toHaveURL(/\/workspace/);
  await guest.unroute("**/api/auth");
  await guest.getByRole("button",{name:"Sign out",exact:true}).click();
  await expect(guest).toHaveURL(/\/sign-in/);
  expect((await guest.request.get("/api/workspace")).status()).toBe(401);
  await guest.goto("/workspace?record="+fixture.ids.primary);
  await expect(guest).toHaveURL(/\/sign-in\?next=/);
});

testWithGuest("catalog failure recovers while package dates and capacity remain actionable",async ({guest})=>{
  let attempts=0;
  await guest.route("**/api/public",route=>{
    if (++attempts===1) return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"Availability temporarily unavailable"})});
    return route.continue();
  });
  await guest.goto("/request?mode=package&offer="+fixture.ids.offer);
  await expect(guest.getByRole("alert").filter({hasText:"Availability temporarily unavailable"})).toBeVisible();
  await guest.getByRole("button",{name:"Retry availability"}).click();
  await expect(guest.getByRole("radio",{name:/Supper Club Package/})).toBeChecked();
  await expect(guest.getByLabel("Starts at",{exact:true})).toHaveAttribute("required","");
  await expect(guest.getByLabel("Ends at",{exact:true})).toHaveAttribute("required","");
  await expect(guest.getByLabel("Guaranteed guest count",{exact:true})).toHaveAttribute("max",/\d+/);
  await guest.getByRole("button",{name:"Request an event",exact:true}).click();
  await expect(guest.getByRole("button",{name:"Send inquiry"})).toBeEnabled();
});

test("default installation excludes private and utility routes from search and protects framed pages",async ({page})=>{
  const paths=["/","/request","/sign-in","/workspace","/workspace/print","/portal/"+"x".repeat(43),"/signing/"+"x".repeat(43),
    "/api/public","/api/portal?token="+"x".repeat(43),"/api/calendar/feed?key=invalid","/embed?location="+fixture.ids.site,
    "/auth/callback"];
  for(const path of paths) {
    const response=await page.request.get(path,{maxRedirects:0});
    expect(response.headers()["x-robots-tag"],path).toContain("noindex");
    if (!path.startsWith("/embed")) expect(response.headers()["content-security-policy"],path).toContain("frame-ancestors 'none'");
    if (!path.startsWith("/api/")&&!path.startsWith("/embed")&&!path.startsWith("/auth/")) {
      expect(await response.text(),path).toMatch(/name="robots" content="noindex, nofollow"/);
      expect(response.headers()["content-security-policy"],path).toMatch(/script-src[^;]*nonce-/);
    }
  }
  const robots=await page.request.get("/robots.txt");
  expect(await robots.text()).toContain("Disallow: /");
  const sitemap=await page.request.get("/sitemap.xml");
  expect(await sitemap.text()).not.toContain("<loc>");
  const first=await page.request.get("/request");
  const next=await page.request.get("/request");
  expect(first.headers()["content-security-policy"]).not.toBe(next.headers()["content-security-policy"]);
  const csp:string[]=[];
  page.on("console",message=>{
    if (message.type()==="error" && /Content Security Policy|Refused to execute inline script/i.test(message.text())) csp.push(message.text());
  });
  await page.goto("/request");
  await page.getByLabel("Name",{exact:true}).fill("Synthetic hydration");
  await expect(page.getByLabel("Name",{exact:true})).toHaveValue("Synthetic hydration");
  await page.getByRole("button",{name:"Reserve a package",exact:true}).click();
  await expect(page.getByRole("radio",{name:/Supper Club Package/})).toBeVisible();
  expect(csp).toEqual([]);
});

testWithGuest("scoped staff can confirm a venue inquiry and guest links follow the current audience",async ({page,guest})=>{
  const {admin,must,first}=await import("../../lib/database");
  const db=admin();
  const roomId=randomUUID();
  must(await db.from("app_records").insert({id:roomId,kind:"space",title:"Synthetic scoped room",status:"active",location_id:fixture.ids.site,
    data:{capacity:1,guest_capacity:25,public:true}}));
  const inquiry=await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"inquiry",name:"Scoped intake fixture",
    email:uniqueEmail("scoped"),data:{requested_spaces:[roomId],guests:10}}});
  expect(inquiry.ok(),await inquiry.text()).toBeTruthy();
  const saved=await inquiry.json();
  await signIn(page,fixture.scopedEmail);
  const workspace=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const record=workspace.find(item=>item.id===saved.id)!;
  const person=workspace.find(item=>item.id===record.customer_id)!;
  expect(person.location_id).toBe(fixture.ids.site);
  const confirmed=await page.request.post("/api/record",{data:{id:person.id,kind:person.kind,title:person.title,
    version:person.version,data:{confirm_identity:true}}});
  expect(confirmed.ok(),await confirmed.text()).toBeTruthy();
  const denied=await page.request.post("/api/share",{data:{id:fixture.ids.otherRecord}});
  expect(denied.status()).toBe(404);
  const share=await page.request.post("/api/share",{data:{id:record.id}});
  expect(share.ok(),await share.text()).toBeTruthy();
  const oldToken=(await share.json()).url.split("/").at(-1);
  expect((await guest.request.get("/api/portal?token="+oldToken)).ok()).toBeTruthy();
  const nextContact=first(must(await db.from("app_records").insert({kind:"customer",title:"Synthetic reassigned contact",status:"active",
    location_id:fixture.ids.site,data:{email:uniqueEmail("new-customer"),location:fixture.ids.site}}).select("*").single()));
  const changed=await page.request.post("/api/record",{data:{id:record.id,kind:record.kind,title:record.title,
    version:record.version,data:{customer:nextContact.id}}});
  expect(changed.ok(),await changed.text()).toBeTruthy();
  expect((await guest.request.get("/api/portal?token="+oldToken)).status()).toBe(404);
  const current=await page.request.post("/api/share",{data:{id:record.id}});
  expect(current.ok(),await current.text()).toBeTruthy();
  const newToken=(await current.json()).url.split("/").at(-1);
  expect((await guest.request.get("/api/portal?token="+newToken)).ok()).toBeTruthy();
});

test("refund acknowledgement survives a lost reply and a page reload",async ({page})=>{
  await signIn(page);
  const invoiceResponse=await page.request.post("/api/venue/invoices",{data:{event:fixture.ids.primary,request:randomUUID(),stage:"extra",
    amount:"100",description:"Synthetic refund recovery",due:new Date().toISOString().slice(0,10),scheduled:false}});
  expect(invoiceResponse.ok(),await invoiceResponse.text()).toBeTruthy();
  const invoice=await invoiceResponse.json() as AppRecord;
  const started=await page.request.post("/api/payments/start",{data:{id:invoice.id,purpose:"invoice"}});
  expect(started.ok(),await started.text()).toBeTruthy();
  const payment=(await started.json()).payment;
  const collected=await page.request.post("/api/payments/demo",{data:{id:invoice.id,payment}});
  expect(collected.ok(),await collected.text()).toBeTruthy();
  await page.goto("/workspace?record="+invoice.id);
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Refund",exact:true}).click();
  const amount=dialog(page).getByLabel("Refund amount (blank for remaining)");
  await amount.fill("101");
  expect(await amount.evaluate((input:HTMLInputElement)=>input.checkValidity())).toBe(false);
  await amount.fill("75");
  await page.route("**/api/payments/refund",async route=>{
    await route.fetch();
    await route.abort("failed");
  });
  await dialog(page).getByRole("button",{name:"Confirm refund",exact:true}).click();
  await expect(dialog(page).locator(".notice.error")).toBeVisible();
  await page.unroute("**/api/payments/refund");
  await page.reload();
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Review refund",exact:true}).click();
  await expect(dialog(page).getByText("Refund recorded.",{exact:true})).toBeVisible();
  await page.route("**/api/payments/refund/ack",async route=>{
    await route.fetch();
    await route.abort("failed");
  });
  await dialog(page).getByRole("button",{name:"Acknowledge refund status",exact:true}).click();
  await expect(dialog(page).locator(".notice.error")).toBeVisible();
  await page.unroute("**/api/payments/refund/ack");
  await page.reload();
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Refund",exact:true}).click();
  await expect(dialog(page).getByLabel("Refund amount (blank for remaining)")).toHaveValue("75.00");
  await dialog(page).getByRole("button",{name:"Check refund status",exact:true}).click();
  await expect(dialog(page).getByText("Refund recorded.",{exact:true})).toBeVisible();
  await dialog(page).getByRole("button",{name:"Acknowledge refund status",exact:true}).click();
  await expect(dialog(page).getByText("Refund status acknowledged.",{exact:true})).toBeVisible();
  const details=await (await page.request.get("/api/record?id="+invoice.id)).json();
  expect(details.payments[0].refunded).toBe(7500);
  expect(details.payments[0].refund_request).toBeUndefined();
  await expect(dialog(page).getByRole("button",{name:/Pay invoice.*75\.00/})).toBeEnabled();
});
