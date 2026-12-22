import { prepareTwilioSms, submitTwilioSms, twilioInboundMessageTime } from "../lib/twilio";
import { publicIndexOrigin } from "../lib/site-visibility";
import { taskTitles } from "../lib/validation";
import assert from "node:assert/strict";
import test from "node:test";
import { definition } from "../lib/definition";
import type { AppDefinition, AppRecord, Entity } from "../lib/model";
import { allowedPayments,bookingInvoiceTotals,venueInvoiceCheckoutAllowed } from "../lib/payment-rules";
import { csvCell, readCsv } from "../lib/csv";
import { e164, localInput, moneyCents, normalizeDraft, toInstant, totalAmount,venueDate } from "../lib/validation";

const app:AppDefinition = definition;
test("vertical forms and transitions only reference supported business records", () => {
  const kinds = new Set(app.entities.map(({key})=>key));
  assert.equal(kinds.size,app.entities.length);
  for (const entity of app.entities) {
    for (const field of entity.fields) if(field.target) assert.ok(kinds.has(field.target),entity.key+"."+field.key);
    for (const next of Object.values(entity.flow ?? {})) {
      assert.ok(next.every((state)=>entity.states.includes(state)),entity.key);
    }
    if(entity.reserve?.occurrence) assert.ok(entity.fields.some(({key})=>key===entity.reserve?.occurrence),entity.key);
    for(const link of entity.conversion ?? []) assert.ok(kinds.has(link.target),entity.key);
  }
  for (const mode of app.intake) {
    const entity = app.entities.find(({key})=>key===mode.kind)!;
    assert.ok(entity?.states.includes(mode.status),mode.key);
    assert.ok(mode.fields.every((key)=>entity.fields.some((field)=>field.key===key)),mode.key);
    if (mode.catalog) assert.ok(kinds.has(mode.catalog));
  }
});
test("locations normalize daylight-saving gaps and overlaps", () => {
  assert.equal(toInstant("2026-03-08T01:30","America/Los_Angeles"),"2026-03-08T09:30:00.000Z");
  assert.throws(()=>toInstant("2026-03-08T02:30","America/Los_Angeles"),/does not occur/);
  assert.throws(()=>toInstant("2026-02-31T12:00","America/Los_Angeles"),/calendar date/);
  assert.equal(toInstant("2026-11-01T01:30","America/Los_Angeles"),"2026-11-01T08:30:00.000Z");
  assert.equal(localInput("2026-11-01T09:30:00Z","America/Los_Angeles"),"2026-11-01T01:30");
});
test("totals use integer cents and enforce bounds", () => {
  assert.equal(moneyCents("10.03"),1003);
  assert.throws(()=>moneyCents("1.001"),/two decimals/);
  assert.equal(totalAmount({discount:500,tax_percent:10,fees:250,line_items:[
    {description:"Work",quantity:3,unit_cents:2050},
  ]}),6465);
});
test("form normalization rejects empty required fields and preserves server-derived fields", () => {
  const entity:Entity = {key:"sample",label:"Sample",plural:"Samples",description:"Demo",icon:"inbox",section:"operations",
    fields:[{key:"guest",label:"Guest",type:"text",required:true}],states:["new"]};
  assert.throws(()=>normalizeDraft(entity,{title:"Sample",kind:"sample",data:{guest:""}},"UTC"),/required/);
  const previous = {data:{guest:"Avery",paid_cents:340}};
  assert.deepEqual(normalizeDraft(entity,{title:"Sample",kind:"sample",data:{paid_cents:0}},"UTC",previous),
    {guest:"Avery",paid_cents:340,timezone:"UTC"});
});
test("CSV round trips quoted values safely and blocks spreadsheet formula execution", () => {
  assert.deepEqual(readCsv('title,note\r\n"Avery, Casey","Line 1\nLine ""2"""'),[{title:"Avery, Casey",note:'Line 1\nLine "2"'}]);
  assert.throws(()=>readCsv("title,title\nA,B"),/unique/);
  assert.equal(csvCell("=SUM(A1:A2)"),'"\'=SUM(A1:A2)"');
});
test("deposit and balance rules use posted payments and exclude expired holds", () => {
  const entity:Pick<Entity,"payments"> = {payments:[{purpose:"deposit",label:"Deposit",states:["accepted"],amount:"deposit"},
    {purpose:"balance",label:"Balance",states:["accepted"],amount:"balance"}]};
  const row = {status:"accepted",amount_cents:1500,hold_until:null,data:{deposit:300,paid_cents:300}};
  assert.deepEqual(allowedPayments(entity,row).map(({amount})=>amount),[1200]);
  assert.equal(allowedPayments(entity,{...row,hold_until:"2000-01-01T00:00:00Z"}).length,0);
});
test("phone numbers normalize country codes for transactional consent", () => {
  assert.equal(e164("(415) 555-0101"),"+14155550101");
  assert.equal(e164("+44 20 7946 0018"),"+442079460018");
  assert.equal(e164("not a phone"),"");
});

test("event task templates normalize and validate checklist titles", () => {
  assert.deepEqual(taskTitles(" Final count \r\n\r\n Set the tables "), ["Final count","Set the tables"]);
  assert.throws(() => taskTitles("Final count\nfinal count"), /different title/);
  assert.throws(() => taskTitles("  "), /1 to 20/);
});

test("Twilio sends a form request and separates accepted, retryable, and unknown results", async (t) => {
  const environment = {
    APP_URL: "https://example.invalid",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const job = {
    id: "54fa5f34-1ccb-47c1-8a91-939f98a43607",
    recipient: "+14155550113",
    body: "A & B. Reply STOP to opt out.",
  };
  assert.throws(() => prepareTwilioSms({ ...job, body: "x".repeat(1601) }), /1,600 characters/);
  const message = prepareTwilioSms(job);
  const sid = "SM" + "1".repeat(32);
  let response: Response | Error = Response.json({ sid, status: "queued" }, { status: 201 });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + environment.TWILIO_ACCOUNT_SID + "/Messages.json");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), {
      From: environment.TWILIO_PHONE_NUMBER,
      To: job.recipient,
      Body: job.body,
      StatusCallback: environment.APP_URL + "/api/webhooks/twilio/status?job=" + job.id,
    });
    if (response instanceof Error) throw response;
    return response;
  });

  assert.deepEqual(await submitTwilioSms(message), { status: "sent", id: sid, error: null });
  response = new Response(null, { status: 429 });
  assert.equal((await submitTwilioSms(message)).status, "retry");
  response = new Response(null, { status: 400 });
  assert.equal((await submitTwilioSms(message)).status, "failed");
  response = new Response(null, { status: 503 });
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  response = new Error("Synthetic connection failure");
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  assert.equal(fetchMock.mock.callCount(), 5);
});

test("Twilio consent uses the verified inbound Message resource time", async (t) => {
  const environment = {
    INTEGRATIONS_MODE: "live",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const message = {
    sid: "SM" + "1".repeat(32),
    account_sid: environment.TWILIO_ACCOUNT_SID,
    direction: "inbound",
    from: "+14155550113",
    to: environment.TWILIO_PHONE_NUMBER,
    date_created: "Sun, 29 Nov 2026 10:25:00 +0000",
  };
  let response = Response.json(message);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + message.account_sid + "/Messages/" + message.sid + ".json");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    return response;
  });

  assert.equal(await twilioInboundMessageTime(message.sid, message.from), "2026-11-29T10:25:00.000Z");
  response = Response.json({ ...message, to: "+14155550121" });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = Response.json({ ...message, date_created: null });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = new Response(null, { status: 503 });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
});

test("booking totals distinguish booking invoices, extras and amounts not yet invoiced",()=>{
  const event:AppRecord={id:"event",kind:"event",status:"accepted",title:"Synthetic booking",
    customer_id:"customer",location_id:null,assignee_id:null,parent_id:null,amount_cents:10000,data:{},
    starts_at:null,ends_at:null,hold_until:null,version:1,created_at:"",updated_at:""};
  const invoice=(stage:string,amount:number,paid:number,customer=event.customer_id,status="open")=>({
    ...event,id:"invoice",kind:"invoice",parent_id:event.id,customer_id:customer,amount_cents:amount,status,data:{invoice_stage:stage,paid_cents:paid},
  });
  const deposit=invoice("deposit",3000,2000);
  assert.deepEqual(bookingInvoiceTotals(event,[deposit,invoice("installment",3000,1000),invoice("extra",1000,250),
    invoice("balance",5000,5000,"other"),invoice("deposit",5000,0,event.customer_id,"void")]),
    {paid:3000,unbilled:4000,additional:750});
  assert.deepEqual(bookingInvoiceTotals(event,[deposit,invoice("installment",3000,1000,event.customer_id,"void")]),
    {paid:3000,unbilled:6000,additional:0});
  assert.equal(venueInvoiceCheckoutAllowed(deposit,event),true);
  assert.equal(venueInvoiceCheckoutAllowed(deposit,{...event,status:"expired"}),false);
  assert.equal(venueInvoiceCheckoutAllowed(invoice("extra",1000,0),{...event,status:"cancelled"}),true);
  assert.equal(venueInvoiceCheckoutAllowed(deposit,{...event,customer_id:"other"}),false);
});

test("venue date is evaluated at the venue’s local midnight",()=>{
  const now=Date.parse("2026-07-01T02:00:00Z");
  assert.equal(venueDate("America/Los_Angeles",now),"2026-06-30");
  assert.equal(venueDate("Pacific/Kiritimati",Date.parse("2026-06-30T12:00:00Z")),"2026-07-01");
});

test("public indexing requires explicit verified-origin configuration and excludes previews",()=>{
  const base={APP_PUBLIC_INDEXING:"true",APP_URL:"https://booking.example.com",INTEGRATIONS_MODE:"live",NODE_ENV:"production"};
  assert.equal(publicIndexOrigin(base),"https://booking.example.com");
  for(const changes of [{APP_PUBLIC_INDEXING:"false"},{INTEGRATIONS_MODE:"demo"},{VERCEL_ENV:"preview"},
    {NODE_ENV:"development"},{APP_URL:"http://booking.example.com"},{APP_URL:"https://booking.example.com/path"},
    {APP_URL:"https://127.0.0.1"},{APP_URL:"https://user@booking.example.com"}]) {
    assert.equal(publicIndexOrigin({...base,...changes}),null);
  }
});
