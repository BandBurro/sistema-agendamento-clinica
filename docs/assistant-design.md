# WhatsApp assistant: design

This document extends the architecture kickoff. Where the two disagree, the section
"Changes to the kickoff rules" says which one wins.

## Status: first version built

The assistant for package A runs end to end: WhatsApp webhook, conversation, slot
search, booking, reply. Where the code differs from the design below, the code wins:

- **Bookings are confirmed directly** (`ASSISTANT_BOOKING=confirmed`). Set it to
  `pending` to have staff approve each one.
- **No AI provider is fixed.** `llm.ts` defines a neutral interface and calls any API
  in the "chat completions" format, set by `ASSISTANT_LLM_URL`, `ASSISTANT_LLM_MODEL`
  and `ASSISTANT_LLM_KEY`. Mentions of Claude below are the original proposal.
- **One clinic, one WhatsApp number.** The route is `/api/webhooks/whatsapp`, settings
  are environment variables (see `.env.example`), and the only new tables are
  `AssistantConversation` and `AssistantMessage`.
- **Patients look after their own appointments:** cancel, reschedule, register a new number
  and confirm attendance after the reminder. Cancelling and rescheduling need a yes to a
  summary, like booking, and staff get a note on `ASSISTANT_STAFF_PHONE`. Set
  `ASSISTANT_CHANGE_NOTICE_HOURS` to stop changes shortly before the appointment.
- **Handoff to staff** covers everything else, including appointments with a special
  length. The assistant then stays silent there for 12 hours.
- **National holidays are closed.** Add others in `ASSISTANT_CLOSED_DATES`.
- **Staff inbox:** `/conversations` shows every conversation, read-only, and hands it to
  staff or back to the assistant. Staff answer on the clinic's own WhatsApp.
- **Package B is built, and tested only against this app's own server** of the same
  contract, not a customer's system. Set `SCHEDULING_API_URL` and `SCHEDULING_API_KEY`
  to use the customer's calendar (`connectors/rest.ts`). They serve the routes below, and
  post changes to `/api/v1/events` with the header
  `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<seconds>.<body>">`. `/api/v1` with
  `SCHEDULING_SERVER_KEY` set is a working reference. Lists in GET queries are comma-separated.
  Reminders for Package B go out at 08:00 the day before, when `/api/cron/outbox` runs.
- **Each clinic has its own installation** (`docs/clinic-setup.md`); several sharing one is not planned.
- **Not built:** polling for customers who cannot send
  events, and package A's own events (its messages come from `services/notification.ts`).

## What is being built

One assistant that talks to patients over WhatsApp: it answers, books, reschedules, cancels, and
sends confirmations and reminders. It is sold two ways.

| Package | What the customer gets                                       | Where appointments live |
| ------- | ------------------------------------------------------------ | ----------------------- |
| A       | The clinic app and the assistant                             | Our database            |
| B       | The assistant only, connected to the system they already use | Their system            |

The assistant is the same code in both. It never knows which package it is running in, because it
only ever talks to a scheduling system through the contract.

```
patient on WhatsApp
        |
  notifications      sends and receives messages, one WhatsApp account per clinic
        |
    assistant        conversations, the model loop, reminders
        |
    contract.ts      the only thing the assistant knows about scheduling
        |
  +-----+--------------------+
  |                          |
connectors/internal.ts    connectors/rest.ts
calls our modules         calls the customer's API
(package A)               (package B)
```

## The scheduling contract

The contract is defined once, in `contract.ts`, as Zod schemas plus the `SchedulingPort`
interface. This document does not repeat the fields. Read the file.

### Methods

Package B exposes the same methods over HTTP. The schemas in `contract.ts` are the request and
response bodies. Package A serves the same routes as its public API, so the internal and external
contracts cannot drift apart.

| Method                | Purpose                             | HTTP route (v1)                           |
| --------------------- | ----------------------------------- | ----------------------------------------- |
| `describe`            | Clinic name, timezone, capabilities | `GET /v1/scheduling`                      |
| `findPatientsByPhone` | Who is writing to us                | `POST /v1/patients/lookup`                |
| `registerPatient`     | Register an unknown number          | `POST /v1/patients`                       |
| `listProfessionals`   | Who takes appointments              | `GET /v1/professionals`                   |
| `findSlots`           | Free slots in a date range          | `GET /v1/slots`                           |
| `book`                | Create an appointment               | `POST /v1/appointments`                   |
| `listAppointments`    | The patient's appointments          | `GET /v1/appointments?patientId=`         |
| `reschedule`          | Move an appointment                 | `POST /v1/appointments/{id}/reschedule`   |
| `cancel`              | Cancel an appointment               | `POST /v1/appointments/{id}/cancel`       |
| `confirmAttendance`   | Patient says they will attend       | `POST /v1/appointments/{id}/confirm`      |
| `askEarlierTime`      | Tell me if an earlier time frees up | `POST /v1/appointments/{id}/earlier-time` |

- **Phone lookup is a POST.** The phone number goes in the body, so it never appears in a URL or an
  access log.
- **The idempotency key is a body field,** exactly as in the schemas. There is no separate header.
- **Errors** use the body `{ code, message }` with these status codes: `NOT_FOUND` 404, `FORBIDDEN`
  403, `INVALID` 422, `CONFLICT` 409, `UNSUPPORTED` 501, `UNAVAILABLE` 503.

### Rules every connector follows

1. **Bound to one clinic.** A connector is built for one clinic. No method takes a clinic id, so
   no call can reach another clinic's data.
2. **Ownership is checked in the connector.** `reschedule`, `cancel` and `confirmAttendance` take
   the patient id and must fail with `FORBIDDEN` when the appointment belongs to someone else. The
   model is never trusted to pass the right appointment.
3. **Writes are idempotent.** Every write takes an idempotency key. The same key returns the first
   result and writes nothing new.
4. **Slots are the scheduling system's decision.** Slot length, working hours and what counts as
   taken are decided behind the contract. The assistant only asks.
5. **Minimal data.** Patient name and ids only. Medical notes, email and address never cross the
   contract.
6. **Clinic-local time.** Dates are `YYYY-MM-DD` and times are `HH:mm` in the clinic's timezone,
   which `describe` returns. The `1970-01-01` conversion the app uses today stays inside the
   internal connector.
7. **Consent before registering.** With `privacyNotice` in `describe()`, the assistant sends that
   link and registers a new patient only if they accept it in a later message. The code checks this,
   not the model. `registerPatient` then carries `acceptedPrivacyVersion`, and the scheduling system
   must store it. Absent means nobody asked: never record it as accepted. A customer's system that
   leaves `privacyNotice` out is responsible for consent itself.
8. **Capabilities, not assumptions.** The assistant reads `describe().capabilities` and offers only
   what the clinic's system supports. Anything else becomes a handoff to a person.

### How package A maps onto it

| Contract               | Clinic app today                                                           |
| ---------------------- | -------------------------------------------------------------------------- |
| `pending`              | `REQUESTED`                                                                |
| `confirmed`            | `SCHEDULED`                                                                |
| `in_progress`          | `IN_PROGRESS`                                                              |
| `completed`            | `COMPLETED`                                                                |
| `no_show`              | `NO_SHOW`                                                                  |
| `cancelled`            | `CANCELLED`                                                                |
| `Professional`         | `Dentist` joined with its `User` name                                      |
| `capabilities.booking` | `pending`: a patient's booking is created as `REQUESTED`, as in the portal |

The internal connector needs these functions on the module front doors. None exist yet; they are
part of kickoff steps 3 and 4.

| Module         | Function                                         | Note                                                                 |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| `patients`     | `findByPhone(phone)`                             | Needs phones stored in one format (kickoff problem 2)                |
| `dentists`     | `listBookable()`                                 | Only dentists with a profile and working hours                       |
| `appointments` | `findFreeSlots(range, dentistId?)`               | Pure calculation in `rules.ts`: working hours minus booked intervals |
| `appointments` | `request(...)`, `reschedule(...)`, `cancel(...)` | Each takes who is acting, for permissions and events                 |
| `appointments` | `listForPatient(patientId, from)`                |                                                                      |
| `appointments` | `confirmAttendance(id)`                          | Needs one new nullable column, `attendanceConfirmedAt`               |
| `appointments` | `readEvents(afterCursor)`                        | Returns recorded events in order; see Events                         |

### Gaps in the clinic app that the contract exposes

- **No source for slot length.** There is no service or procedure table, and the portal form lets
  the patient pick any start and end from fixed half-hour options. `findFreeSlots` needs a slot
  length. Default: one clinic setting, `slotMinutes`, 30. A service table with durations is a later,
  additive change (`serviceId` on `findSlots` and `book`).
- **A patient cannot exist without a login.** `User` requires an email and a password, and `Patient`
  requires a date of birth. A person who writes on WhatsApp has neither a password nor, often, an
  email. Default: `capabilities.registerPatient` is `false` in package A, and unknown numbers are
  handed to reception. Lifting this means letting a `Patient` exist without a `User`.
- **Phone numbers are not unique and are stored two ways.** `findPatientsByPhone` returns a list
  for that reason. The contract accepts E.164 only; the connector normalizes.

## Events

The scheduling system tells the assistant what changed. `schedulingEventSchema` in `contract.ts`
defines five events. Each carries the appointment as it is now, its status before the change, the
patient's name and phone, and who acted.

Status changes in the clinic app can go backwards: `VALID_TRANSITIONS` lets a confirmed appointment
return to requested and a cancelled one be reopened. The assistant therefore decides from the two
statuses, not from the event name alone.

| Event                     | Message to the patient                                                           | Reminder           |
| ------------------------- | -------------------------------------------------------------------------------- | ------------------ |
| `appointment.requested`   | Request received; or "awaiting confirmation again" if it was confirmed before    | Dropped            |
| `appointment.confirmed`   | Confirmation. Silent if the previous status was `in_progress` (staff correction) | Scheduled          |
| `appointment.rescheduled` | New date and time                                                                | Moved if confirmed |
| `appointment.cancelled`   | Cancellation                                                                     | Dropped            |
| `appointment.completed`   | None                                                                             | Dropped            |

Two rules apply to every row.

- **No echo.** When the actor is `assistant`, no message is sent: the patient was just told in the
  conversation. The reminder is still scheduled, moved or dropped.
- **A reminder exists only while the appointment is confirmed.** Any event that leaves the
  appointment in another status cancels the queued reminder.

**The assistant owns reminder timing.** It computes the send time from the appointment and a clinic
setting (default: 24 hours before). A package B customer therefore only has to send events; they do
not need to run a reminder job. `/api/cron/reminders` goes away.

**Transport.**

- Package A: `appointments` writes one row to its own `AppointmentEvent` table in the same
  transaction as the change. A scheduled job in the app layer reads new events through
  `appointments.readEvents` and passes each to `assistant.handleEvent`. The assistant records the
  ids it has handled in its own table. No module reads or writes another module's table.
- Package B: the customer posts the same event body to `POST /v1/events`, signed with an HMAC of
  the body and a timestamp. Where their system cannot send events, a polling connector calls
  `listAppointments` on a schedule and produces the events itself.

**What happens to the three messages sent today.** `services/notification.ts` sends a confirmation,
a status update and a reminder directly from the route handler.

- The confirmation and the reminder move to the assistant and are triggered only by events.
- The "status updated" message sent when an appointment moves to in progress or completed is not
  carried over.
- The route handlers stop calling the sender in the same pull request that turns event handling on,
  so no message is sent twice.

## The assistant module

```
src/modules/assistant/
  contract.ts      scheduling contract (exists)
  index.ts         front door: handleInbound, handleEvent, runDueWork
  rules.ts         decisions: who may do what, when to hand off, reminder time
  schema.ts        Zod for settings and the normalized inbound message
  repository.ts    conversations, messages, settings, handled events
  engine.ts        one conversation turn: context, model loop, reply
  tools.ts         the tools the model may call, mapped onto SchedulingPort
  prompts.ts       system prompt and message templates, in Portuguese
  llm.ts           the model provider behind one interface
src/connectors/
  index.ts         schedulingFor(clinic): picks the connector from clinic settings
  internal.ts      package A
  rest.ts          package B
```

`assistant` never imports a connector. The route or job that calls it builds the port with
`schedulingFor(clinic)` and passes it in.

### Tables

Proposed, not created. `prisma/schema.prisma` is untouched because every deploy runs
`migrate deploy`.

Every table below carries a `clinicId`. That assumes the `Clinic` table from the tenancy decision,
which does not exist yet: the app serves one clinic today. Until it does, there is one settings row
and one channel.

| Table                 | Owner           | Holds                                                                                                                                                                                        |
| --------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppointmentEvent`    | `appointments`  | Event id, type, payload, time. Append only                                                                                                                                                   |
| `Channel`             | `notifications` | One WhatsApp account per clinic: provider, credentials (encrypted), webhook secret                                                                                                           |
| `OutboundMessage`     | `notifications` | Queue and send log: recipient, body or template, status, attempts, send-after time, a unique dedupe key. Replaces `Notification`; the appointment reference is plain text, not a foreign key |
| `Conversation`        | `assistant`     | One per clinic and phone: state (active, handed off), linked patient id, opt-out time, pending action                                                                                        |
| `ConversationMessage` | `assistant`     | Every inbound and outbound message, with the provider's message id (unique)                                                                                                                  |
| `HandledEvent`        | `assistant`     | Event ids already processed                                                                                                                                                                  |
| `AssistantSettings`   | `assistant`     | Per clinic: connector type and credentials, reminder lead time, tone, handoff contact, model                                                                                                 |

### An inbound message, step by step

1. **Webhook.** `POST /api/webhooks/whatsapp/{channelId}` checks the channel's secret, asks
   `notifications` to turn the provider's payload into a normalized message, and ignores groups,
   status updates and the clinic's own messages.
2. **Store and acknowledge.** The message is saved with the provider's message id as a unique key,
   so a repeated delivery is dropped. The webhook returns at once.
3. **One turn at a time.** The turn runs after the response (see "What runs when"), under a
   per-conversation lock. Messages that arrive while a turn is running are answered together in the
   next one.
4. **Gates, in `rules.ts`.** Opted out: store and stay silent. Handed off: store and notify staff, no
   model. Not text (audio, image): a fixed reply asking for text, in v1. Too many messages in a
   short time: a fixed reply.
5. **Identify.** `findPatientsByPhone`. One match: bound for this conversation. Several: the
   assistant asks which person, choosing only among the names returned. None: general questions
   only, then handoff or registration, by capability.
6. **Model loop.** System prompt, recent messages and tools, up to a fixed number of tool rounds.
7. **Reply.** Sent through `notifications` and stored.
8. **Failure.** If the model or the scheduling system fails, the patient gets a fixed message and
   the conversation is handed off. A turn never ends in silence.

### What runs when

Nothing may depend on work that is started and forgotten after a response. That is how messages
can be lost today.

| Work                                                       | Trigger                                                | If it is interrupted                     |
| ---------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------- |
| A conversation turn                                        | The webhook route, inside `after()` from `next/server` | The sweep runs it                        |
| Sending due messages and reminders                         | Scheduled job, every minute                            | The row stays pending and is sent later  |
| Delivering appointment events (pkg. A)                     | The same scheduled job                                 | The event stays unhandled and is retried |
| The sweep: inbound messages with no reply after one minute | The same scheduled job                                 | Next run                                 |

- **Time budget.** `after()` runs for at most the route's `maxDuration`. Set it explicitly on the
  webhook route, cap the model loop at a fixed number of tool rounds, and give each model call a
  timeout below the budget. A turn that runs out of time ends as a handoff.
- **The scheduler is a requirement.** `vercel.json` has one daily cron today; this design needs a
  job every minute. Whether the current Vercel plan allows that has not been checked. If it does
  not, an external scheduler calling a route protected by the cron secret does the same job.

### Tools the model gets

The model sees handles, never real ids. The server issues `P1`, `S1`, `A1` and so on when it returns
professionals, slots and appointments, and resolves them back. A handle the server did not issue in
this conversation is rejected, so the model cannot invent a slot or reach another appointment.

| Tool                    | Does                                                   | Writes |
| ----------------------- | ------------------------------------------------------ | ------ |
| `list_professionals`    | `listProfessionals`                                    | No     |
| `find_slots`            | `findSlots` for a date range                           | No     |
| `list_my_appointments`  | `listAppointments` for the bound patient               | No     |
| `propose_booking`       | Saves a pending action and returns the summary to show | No     |
| `propose_reschedule`    | Same, for moving an appointment                        | No     |
| `propose_cancellation`  | Same, for cancelling                                   | No     |
| `commit_pending_action` | Runs the pending action through the port               | Yes    |
| `confirm_attendance`    | `confirmAttendance`                                    | Yes    |
| `handoff_to_human`      | Marks the conversation for staff and tells the patient | No     |

No tool takes a patient id or a phone number. The server adds the bound patient to every call.

### Rules that are enforced in code, not in the prompt

1. **Two steps for every change.** A booking, reschedule or cancellation is first saved as a pending
   action and summarized to the patient. `commit_pending_action` is refused unless the patient has
   sent a message after that summary. The pending action expires after a few minutes.
2. **No way around the clinic's rules.** Every change goes through the connector, which applies the
   same rules as the rest of the system: slot conflicts, working hours, the cancellation cutoff.
   What a patient may do over WhatsApp is set by the capabilities, not by the prompt.
3. **Honest wording.** When `book` returns `pending`, the reply says the request was sent and the
   clinic will confirm. The word "confirmada" is used only for `confirmed`.
4. **No clinical advice.** The assistant does not diagnose or advise on treatment. Anything that
   reads as urgent or clinical is a handoff.
5. **Opt-out.** A stop word ends automated messages for that number until the patient writes again.
6. **What the model receives.** The patient's first name, their appointments, and the conversation.
   Nothing else about the patient.

### Handoff

A handed-off conversation stops going to the model and appears in a staff inbox with the reason.
Staff reply from there and hand it back when done. In package A the inbox is a page in the clinic
app. In package B it is a small hosted page, or a forward to a staff WhatsApp number.

## Sending and receiving: the `notifications` module

`notifications` becomes the only code that knows a WhatsApp provider. It no longer decides what to
say or when.

- **Send.** `enqueue({ to, kind, body or template, dedupeKey, sendAfter })` writes an
  `OutboundMessage`. A worker sends due rows, retries with backoff, and records the result. The
  dedupe key (for example `confirmation:{eventId}` or `reminder:{appointmentId}:{date}T{start}`)
  makes a repeated event or a re-run job harmless.
- **Cancel.** `cancelPending({ appointmentRef, kind })` withdraws queued rows that have not been
  sent. The assistant uses it to drop or move a reminder.
- **Receive.** `parseInbound(channel, payload)` returns normalized messages. The exact shape of
  Evolution's inbound payload has not been verified for this design; confirm it against the
  running version when writing the parser.
- **Providers.** One interface, two implementations: Evolution API and the official WhatsApp Cloud
  API. Evolution itself offers an unofficial connection (`WHATSAPP-BAILEYS`, its default) and the
  official one (`WHATSAPP-BUSINESS`). Check which one the current instance uses.
- **Replies and templates are different message kinds.** On the official API a business may send
  free text only within 24 hours of the patient's last message. Outside that window only a
  pre-approved template can be sent. Replies in a conversation are free text. Confirmations and
  reminders are templates, registered with Meta per clinic account.

Sources: Meta's
[send messages guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)
for the 24-hour window, and the
[Evolution API webhook docs](https://www.mintlify.com/EvolutionAPI/evolution-api/concepts/webhooks)
for the connection types.

## The model

- **Where the loop runs.** In our app, calling the Claude Messages API with tools, as a loop we
  write. The two-step rule needs a decision between tool calls that only our code can make, and the
  tools need our database and the connector. Anthropic also offers a hosted agent runtime (Managed
  Agents). It is not used here because it keeps session history on their side and is not available
  under zero data retention, which matters for patient conversations until the legal review is
  done.
- **Model.** `claude-opus-5-6` by default, stored per clinic in `AssistantSettings`. It requires
  30-day data retention on the provider side; under zero data retention the choice is
  `claude-opus-5-5`. A smaller model would cost less per conversation. That is a cost decision to
  take after measuring answer quality on real conversations, not a default.
- **Request settings.** Tool choice `auto` with `strict: true` on every tool. Effort set explicitly,
  starting at `low` for chat turns. The system prompt and tool list are identical on every request
  so they can be cached; the date, the patient's name and the capabilities go after them.
- **Stop reasons.** A tool runs only when the response stops for tool use. A refusal or a schema
  failure ends the turn as a handoff.
- **`llm.ts`** hides the provider, so tests run the engine against a scripted model.

## Changes to the kickoff rules

Rule 4 of the kickoff says `appointments -> patients, dentists, notifications`. That line changes.

```
app -> connectors -> modules -> shared
assistant    -> notifications, shared
appointments -> patients, dentists          (no longer notifications)
connectors/internal.ts -> assistant/contract.ts, appointments, patients, dentists
connectors/rest.ts     -> assistant/contract.ts
```

- `assistant` imports no business module and no connector. The lint rule in kickoff step 8 should
  enforce this.
- `assistant/contract.ts` is a second public entry point of the module, beside `index.ts`.
  Connectors need its schemas and `SchedulingError` at runtime. The lint rule must allow that one
  path.
- `appointments` no longer calls the sender. It records events.
- `notifications` owns `Channel` and `OutboundMessage` and decides nothing.
- The kickoff's step 6 ("split notifications") becomes steps 4 to 6 below.

## Build order

Each step is one branch and leaves the app working. Steps 1 to 3 need kickoff steps 3 and 4.

1. **Slots and events in `appointments`.** `findFreeSlots` in `rules.ts` with tests; the
   `AppointmentEvent` table, written on every change.
2. **Internal connector.** `connectors/internal.ts`, plus one test suite written against
   `SchedulingPort` that every connector must pass.
3. **Sender.** `Channel` and `OutboundMessage`, the worker, per-clinic credentials.
4. **Event messages.** The assistant handles events and sends confirmations and reminders. The route
   handlers and the cron route stop sending. No model yet.
5. **Inbound and inbox.** Webhook, stored conversations, staff inbox. Every message goes to staff.
6. **Model, read only.** The loop with `list_professionals`, `find_slots`, `list_my_appointments`
   and `handoff_to_human`.
7. **Model, writes.** The propose and commit tools, and `confirm_attendance`.
8. **Package B.** The `/v1` routes with per-customer API keys, the event webhook, and
   `connectors/rest.ts`.

The app is useful after step 4 (reliable reminders) and sellable as package A after step 7.

## Decisions taken, with the default chosen

Each can change without touching the contract.

| Question                                          | Default                                                                                                                                                                                                       | Changes if                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Does the assistant confirm bookings itself?       | No. It creates a request and staff approve, as the portal does                                                                                                                                                | The clinic turns on direct booking; then `capabilities.booking` is `confirmed` |
| May a patient cancel or reschedule over WhatsApp? | Yes, up to a clinic-set number of hours before; later than that is a handoff. This goes beyond the portal, where a patient can only request. It is the kickoff's first open question and is yours to overrule | The clinic turns either capability off                                         |
| One deployment for many clinics, or one each?     | One shared deployment with a `clinicId` on every table                                                                                                                                                        | A buyer requires their own database                                            |
| What fires the every-minute job?                  | Not decided. Depends on the hosting plan                                                                                                                                                                      |                                                                                |
| Unknown phone number                              | Handoff to reception                                                                                                                                                                                          | `Patient` can exist without a `User`                                           |
| Slot length                                       | One clinic setting, 30 minutes                                                                                                                                                                                | A service table is added                                                       |
| Timezone                                          | One per clinic, from `describe`                                                                                                                                                                               | Never; it is already per clinic                                                |
| WhatsApp provider                                 | Official Cloud API for anything sold                                                                                                                                                                          | A customer accepts the risk of the unofficial connection                       |
| Audio and images                                  | Fixed reply asking for text                                                                                                                                                                                   | Transcription is added                                                         |
| How long conversations are kept                   | Not decided. Needs the legal review already flagged for health data                                                                                                                                           |                                                                                |
