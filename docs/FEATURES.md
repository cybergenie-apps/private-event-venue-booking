# Venue Booking features

Self-hostable private-event sales, schedules, proposals, and event orders. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Contents

- [Feature overview](#feature-overview)
- [Daily work](#daily-work)
- [Reusable event prep templates](#reusable-event-prep-templates)
- [Workflow screenshots](#workflow-screenshots)
- [Shared features](#shared-features)
- [How to verify](#how-to-verify)
- [Workflow references](#workflow-references)
- [Availability, invoices and production](#availability-invoices-and-production)
- [Website booking widget](#website-booking-widget)
- [Sign an agreement or addendum](#sign-an-agreement-or-addendum)
- [Tentative holds, installments and equipment](#tentative-holds-installments-and-equipment)
- [Sales and event operations](#sales-and-event-operations)
- [Updated workflow screenshots](#updated-workflow-screenshots)
- [Supported features](#supported-features)

## Feature overview

- **Sell private events**. Capture inquiries and package reservations, find rooms, and turn tentative dates into confirmed events.
- **Collect agreements and payments**. Send itemized proposals, obtain signatures, and invoice deposits, installments and balances.
- **Prepare the event**. Coordinate menus, equipment, room layouts, run sheets and staff tasks in a printable banquet event order.

## Daily work

- Capture public inquiries and fixed-package holds. Track lead source, guest count, location, space, and follow-up.
- Review new guest contacts before attaching their inquiries to an existing customer. A signed-in customer can submit using the email on their linked contact.
- Convert inquiries to events. Hold one or more spaces against a shared calendar, prepare menus and packages, and coordinate setup, food service, and event tasks.
- Share itemized proposals with taxes, fees, contracts, and customer acceptance. Record the typed name and time in the activity log. Collect a deposit or remaining balance through Stripe and print a banquet event order with linked work.
- Track active inquiries, held dates, confirmed events, booked payments, and recurring work from the workspace and reports.

## Reusable event prep templates

Open **Settings → Task templates** and enter up to 20 distinct tasks, one per line. Set how many days before the event they are due. Use separate templates for different deadlines, such as a week-before checklist and day-of setup.

On an upcoming event with a start time, open **Event tasks**, choose the template, and apply it. The app creates linked staff tasks due at the event’s local start time on the chosen day. Each template can be applied once per event. If the event moves, update its existing task deadlines as needed.

Leave the template location blank for use across venues by staff with access to all locations. For location-scoped staff, set the template to that venue.

## Workflow screenshots

These screenshots show the app in the seeded demo with fictional records.

### Staff overview

Venue staff can see new inquiries, held dates, confirmed events, and upcoming work.

![Venue staff dashboard with inquiries, tentative events, confirmed events, and upcoming tasks](screenshots/desktop-workspace.png)

### Submit a private-event inquiry

A guest submits a preferred date, estimated headcount, and occasion from their phone.

![Mobile event request form with contact details, requested dates, and estimated guest count](screenshots/mobile-request.png)

### Accept a proposal

After reviewing the proposal, the guest accepts it from their link and opens the booking invoice to pay the deposit.

![Guest portal showing the accepted private-dinner proposal and the link to its booking invoices](screenshots/accepted-proposal.png)

### Prepare the banquet event order

The confirmed event becomes a printable order for the team preparing the event.

![Printable banquet event order for a confirmed private dinner with schedule and payment details](screenshots/banquet-event-order.png)

### Apply an event prep template

The event team can apply a template and open each newly linked task.

![Event tasks view with the Private dinner prep template and linked tasks with due dates](screenshots/event-prep-template.png)

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender enables live email. Twilio supports consent-based SMS, delivery updates, replies on existing records, and STOP and START handling with Advanced Opt-Out. The same business number can forward incoming calls to a configured phone. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite exercises inquiries and invoices, native signing with a verified email and a date addendum, allocation and reversal of one receipt across two invoices, mapped CSV undo, widget framing, calendar revocation and floor-plan approval.

## Workflow references

See the [comparison with other tools](COMPARISON.md) for examples of where the workflows overlap.

## Availability, invoices and production

Use **Find a space** to check a venue, time window and guest count. Select an available room to start a held event. The save still checks the booking against the current room allocations.

An accepted event with a deposit creates its deposit invoice. Open **Customer tools** on an event to issue a final balance or an approved extra. Guests can open published invoices from the event link. Record offline receipts or collect the remaining balance through Stripe. On an invoice, enable reminders and enter the days past due when reminders are sent. Scheduled invoices open on their due date.

Create **Run sheet** items for setup, arrivals and service. Set each item relative to the event start or at a fixed time, and assign a department and owner. **Production board** shows scheduled items for the next two weeks.

## Website booking widget

Edit a location and list the HTTPS website origins allowed to frame its booking widget. Copy the embed snippet from that record. The widget shows published options from the location and links to the app to finish booking. Room inquiries carry the selected dates and venue time zone into the form. If the room is no longer published at that venue, review the times before sending a general inquiry. Capacity and price are checked again during booking.

## Sign an agreement or addendum

Create an **Agreement** linked to an event and enter the exact terms to be signed. Optionally enter a separate venue countersigner. Select **Email signing invitations**. Signers open their individual link, request a one-time code sent to the invited address, and accept the displayed terms using their name.

A signed version keeps its terms and document reference and can be printed or saved as PDF. Use an addendum for changes. Once all signers accept, proposed schedule changes are saved through the space capacity check. Conflicts are flagged for review.

Issue a new agreement if the booking changes customers or an invited email address changes. A pending agreement for an earlier customer can still retain its signature history. Any booking changes from that agreement go to staff review.

## Tentative holds, installments and equipment

Use **Tentative** to queue an event without blocking a room. Scheduled processing offers the earliest eligible room hold when capacity opens and emails the contact. Define combined rooms by selecting their physical sections. Set room hours, duration limits, lead time, blackout dates and setup or teardown buffers in **Spaces**.

Use **Payment installments** to set a fixed amount, percentage or final remainder for an event. The due installment creates its own invoice. Track reservable gear in **Equipment stock**. A held or issued equipment reservation reserves its quantity for the event window until returned or canceled.

## Sales and event operations

Open **Reports** to compare the weighted pipeline with committed event value. Filter by event date, venue and stage. Adjust the probability of each open stage on the venue record. Use **Invoice aging** to open current and overdue balances.

On an event, use **Customer tools** to allocate a single check, transfer or cash receipt across open invoices. Select **View allocated receipts** to reconcile or reverse the entire receipt. The invoice balance and collection link use the same ledger.

Use **Floor plans** to enter the dimensions of a reserved room, its clearance requirements and fixed obstacles. Build an initial table arrangement from the guest count and adjust positions using the numeric controls. Resolve the displayed warnings before approving the plan. An approved plan prints with the event’s banquet order.

Use **Equipment stock → Stocktake** to compare on-hand, unavailable and reserved units. Choose a venue and date before printing. Record temporary or damaged stock against the equipment item and check affected reservations.

Use **Calendar subscriptions** for a venue or room. Copy its private subscription URL when generated. Links can expire or be revoked by the staff account that issued them. Reservation names in subscribed feeds are generic. To open an individual invitation, use the event’s **Open calendar invite** link.

Use **Import CSV** to match incoming columns to Cyber Genie fields. Preview the mapping and enter a name to reuse it. **Recent imports** offers an undo for unedited rows that other items do not use. The result reports how many rows were retained.

Rooms marked **List in public room search** appear in the website widget when they fit a requested date and group. A guest can carry their selection over to the hosted inquiry. Only an authorized hold or confirmed booking claims a room.

## Updated workflow screenshots

### Filter the calendar by a physical room

When you filter **Calendar** by a room, day, week, and month views include bookings for any combination that occupies that room. The date view uses the venue’s local time. An overnight booking appears on each day it occupies, and an event ending at midnight appears only on the days before that boundary. Select the booking to open its event details.

![The East Terrace day calendar includes a reception booked in the combined Entire Terrace.](screenshots/combined-room-calendar.png)

### Guest invoice

![The customer opens a published booking invoice and sees the payable balance.](screenshots/booking-invoice.png)

### Signed contract

![The signed agreement keeps the customer’s signature and document reference.](screenshots/native-signing.png)

### Event floor plan

![The event team can review an editable room diagram and clearance warnings.](screenshots/event-floor-plan.png)

### Widget room search

![The booking widget checks published room availability and hands the choice off to an inquiry.](screenshots/venue-room-search.png)

### Allocated venue receipt

![The event team can allocate one receipt to multiple open invoices.](screenshots/venue-invoice-receipt.png)

### Personal dashboard layout

Open **Customize dashboard** on Overview to show, hide, or reorder summary cards and activity panels. The setting belongs to the signed-in profile in this browser. Use **Reset dashboard layout** to bring back the standard order.

![Venue staff choose the order and visibility of their own dashboard cards.](screenshots/personal-dashboard.png)

### Reserve rooms on future weeks

Open an upcoming confirmed event and expand **Repeat event weekly**. Preview up to twelve future dates in the venue’s time zone. Each result reports whether the rooms were reserved, already copied, or unavailable. Retrying uses the same copy for each original event and date. Each new reservation has its own record and starts with its own financial and agreement workflow.

![The weekly reservation preview reports a room conflict and an available week.](screenshots/weekly-room-bookings.png)

## Supported features

- **Inquiry and booking**. Public event requests and fixed-package reservations, source tracking, inquiry-to-event conversion, approved website embeds, published room search, one or multiple spaces per event, combined-room conflict checks, bookings that cross midnight, room hours and blackout dates, setup and teardown buffers, tentative queues with capacity offers, calendar room filters, repeat weekly room reservations.
- **Proposals and agreements**. Itemized proposals with fees and taxes, menus and packages, customer acceptance, email-code signing, optional venue countersigner, versioned agreements and addenda, capacity recheck on date changes, printable signed documents.
- **Billing**. Deposits, scheduled invoices, installments, extras and final balances, customer invoice links, reminders and aging, Stripe checkout, offline receipts, allocation across invoices and full receipt reversal.
- **Event production**. Banquet event orders, relative and fixed run-sheet times, departments and owners, two-week production board, reusable prep checklists, floor-plan geometry and clearance warnings, equipment holds, stocktake and availability.
- **Calendar and records**. Event calendar invites, revocable room and venue calendar feeds, weighted pipeline and committed value reports, CSV import mappings and undo for unused unedited rows, exports, personal dashboard layout.
- **Access and communication**. Private staff workspace and scoped locations and roles, invite-based Supabase email or optional Google sign-in, responsive pages, expiring customer links, activity logs, private attachments, record-level access, Resend email, consent-based two-way Twilio SMS with delivery status and STOP/START, optional forwarding to a business phone, mapped CSV previews and exports, and local provider simulation.
