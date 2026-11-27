# Venue Booking features

Self-hostable private-event sales, schedules, proposals, and event orders. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Daily work

- Capture public inquiries and fixed-package holds. Track lead source, guest count, location, space, and follow-up.
- Convert inquiries to events. Hold one or more spaces against a shared calendar, prepare menus and packages, and coordinate setup, food service, and event tasks.
- Share itemized proposals with taxes, fees, contracts, and customer acceptance. Record the typed name and time in the activity log. Collect a deposit or remaining balance through Stripe and print a banquet event order with linked work.
- Track active inquiries, held dates, confirmed events, booked payments, and recurring work from the workspace and reports.

## Workflow screenshots

These screenshots show the app in the seeded demo with fictional records.

### Staff overview

Venue staff can see new inquiries, held dates, confirmed events, and upcoming work.

![Venue staff dashboard with inquiries, tentative events, confirmed events, and upcoming tasks](screenshots/desktop-workspace.png)

### Submit a private-event inquiry

A guest submits a preferred date, estimated headcount, and occasion from their phone.

![Mobile event request form with contact details, requested dates, and estimated guest count](screenshots/mobile-request.png)

### Accept a proposal

After reviewing the proposal, the guest accepts it from their link and can pay the deposit.

![Guest portal showing the accepted private-dinner proposal and the option to pay a deposit](screenshots/accepted-proposal.png)

### Prepare the banquet event order

The confirmed event becomes a printable order for the team preparing the event.

![Printable banquet event order for a confirmed private dinner with schedule and payment details](screenshots/banquet-event-order.png)

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

The browser test submits an inquiry, creates a proposal, accepts it in the guest portal, posts a signed test deposit, confirms the event, and opens the event order. The database suite verifies row access and concurrent booking and reconciliation behavior. Automated tests use local Auth and database services with synthetic records, a simulated Stripe Checkout, and a local delivery queue.

## Workflow references

[Tripleseat event features](https://tripleseat.com/features/) · [Perfect Venue workflow](https://www.perfectvenue.com/about-us)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.
