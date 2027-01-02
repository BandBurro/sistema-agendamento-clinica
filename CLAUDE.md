s # CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development
npm run dev           # Start dev server (localhost:3000)
npm run build         # Production build
npm run lint          # ESLint
npm run format        # Prettier

# Testing
npm test                                          # All tests
npm test -- --testPathPattern=<file>             # Single test file

# Database (Prisma)
npx prisma migrate dev        # Apply migrations (dev)
npx prisma migrate deploy     # Apply migrations (prod)
npx prisma db seed            # ERASES the database, then adds sample data
npx prisma studio             # GUI database browser
npx prisma generate           # Regenerate Prisma client after schema changes
```

## Architecture

**Next.js 14+ App Router** (TypeScript) full-stack app with:
- **Database:** PostgreSQL + Prisma ORM (`prisma/schema.prisma`)
- **Auth:** NextAuth.js credentials provider, JWT sessions, role-based access control
- **Styling:** Tailwind CSS
- **Notifications:** Evolution API (WhatsApp) behind an abstraction in `src/services/notification.ts`
- **Testing:** Jest + React Testing Library
- **CI:** GitHub Actions — lint → test → build on push/PR

### Roles & Access

Four roles: `ADMIN`, `DENTIST`, `RECEPTIONIST`, `PATIENT`. Route protection is enforced in `middleware.ts` based on role from the JWT session. UI elements are conditionally shown/hidden by role.

- **ADMIN** — full access including user management and system settings
- **RECEPTIONIST** — full kanban + scheduling operations, register patients
- **DENTIST** — own calendar/schedule, update appointment status
- **PATIENT** — request appointments, view own history

Sessions are checked against the database on every request (`auth.ts`): deactivating a user, changing their role or resetting their password signs them out at once. `src/lib/prisma.ts` omits password hashes and tokens from every result; a query that needs one asks with `omit: { password: false }`.

### Appointment Status Flow

`REQUESTED` → `SCHEDULED` → `IN_PROGRESS` → `COMPLETED` | `CANCELLED`

`SCHEDULED` → `NO_SHOW` when the patient did not come. `CANCELLED` and `NO_SHOW` give up their time (`FREES_TIME` in `src/types`).

Status changes trigger WhatsApp notifications via the notification service. The same status-to-color mapping is used across all views (calendar, kanban, day view).

### Front Desk

`src/modules/appointments/visit.ts`: on the day, reception checks a patient in (`arrivedAt`) and reception or the professional calls them (`calledAt`). The status stays `SCHEDULED` until the visit starts. `/front-desk` is the queue; `/call-screen` is for the waiting-room television and shows only a first name and an initial.

### Waitlist

`src/modules/waitlist.ts` (`/waitlist`, "Encaixes" on screen): patients who want a time that is taken, or one before theirs (`appointmentId`). The free times are worked out when the list is read. Staff offer one over WhatsApp or book it; an offer holds nothing, and its `Notification` has a `patientId` instead of an appointment. A reply within a day hands the conversation to staff (`answerOffer`), because the assistant does not know about offers. Joining and leaving is in `src/modules/waitlist-entries.ts`, used by staff, the portal and the assistant (`askEarlierTime`).

### Reports

`src/modules/reports.ts` counts appointments by outcome for a period (`/reports`, admins only, also as CSV). The no-show rate is no-shows over visits that had an outcome, and `open` counts past ones nobody closed.

### Notification Service

`src/services/notification.ts` is the single integration point for WhatsApp (Evolution API). Messages to patients go through a queue (the `Notification` table):
- `queueAppointmentNews(tx, appointment, …)` — stores the message in the same transaction as the change; replaces news still waiting
- `queueReminders()` — tomorrow's reminders, one per appointment
- `deliverNotifications()` — sends what is due, retries failures for up to about 3 hours, and records SENT, FAILED or SKIPPED

Routes call `deliverNotifications` inside `after()`, so an unreachable Evolution API never breaks the appointment flow. Retries need something to run them: the next appointment change, the daily reminders cron, or `/api/cron/outbox`.

### WhatsApp Assistant

`src/modules/assistant/` books appointments over WhatsApp with an AI model. The model provider is not fixed: `llm.ts` is the only file that calls it, configured by `ASSISTANT_LLM_*`. It reaches scheduling only through `SchedulingPort` (`contract.ts`), implemented in `src/connectors/internal.ts`. With `SCHEDULING_API_URL` set, `src/connectors/rest.ts` uses a customer's own system instead (Package B); `/api/v1` serves the same contract and receives signed events. Entry point: `POST /api/webhooks/whatsapp`. Design and current status: `docs/assistant-design.md`.

Appointment dates and times are stored as the clinic's wall clock in UTC fields. Write them with `src/lib/clinic-time.ts` and display them with `src/lib/time.ts`; never use `new Date(startTime).getHours()` directly.

Database tests need `TEST_DATABASE_URL` (a disposable database with migrations applied) and are skipped without it.

### One Installation per Clinic

Each clinic has its own database and deployment of the same code, so no table has a clinic id. `docs/clinic-setup.md` is the setup guide: update it when a setting is added or changes. `scripts/first-admin.ts` creates a new clinic's first admin.

### Any Health Specialty

The product serves clinics of any specialty, not only dental ones. In code and in the database a professional is still called `Dentist` (role `DENTIST`); everything people read says "profissional". The clinic name is `CLINIC_NAME` (`src/lib/clinic.ts`, from `NEXT_PUBLIC_CLINIC_NAME`): never write a clinic name in a screen or message. Specialties are free text, compared with `sameSpecialty` (`src/lib/specialties.ts`).

### Clinic Data

- An `ADMIN` can also see patients (`Dentist.seesPatients`, a choice on the admin screen): one login, full access, and a calendar of their own. Professionals who stop keep their `Dentist` row with it false. List who can be booked with `BOOKABLE` from `src/modules/professionals.ts`, never by role or `user.active` alone.
- Medical notes (`Patient.medicalNotes`) are for admins and for professionals who have an appointment with the patient, never the front desk (`seesMedicalNotes`, `visibleTo` in `src/modules/patients/list.ts`). What staff write on an appointment (`notes`) never reaches the patient's screens or own download (`forViewer`); the copy an admin exports has it.
- Patients need no login: `User.email` and `User.password` are null for people staff registered without one.
- `Service` (duration, price) and `TimeOff` (one dentist, or the whole clinic when `dentistId` is null). Time off blocks every booking through `src/modules/appointments/time-off.ts`.
- Changes to appointments, people, services and time off are recorded with `audit(tx, …)` from `src/lib/audit.ts`. Never put health information in its details.
- Deleting a user, patient or dentist who still has records is refused by the database. Deactivate people instead.
- Patients act through `internalScheduling()` (`src/connectors/index.ts`) from both WhatsApp and the portal (`src/modules/portal.ts`), so both follow the same rules. Staff routes use `src/modules/appointments/booking.ts`, which may book on holidays.
- Removing a patient's data (`src/modules/patients/privacy.ts`) keeps the row without anything personal. New personal fields must be added to its export and removal.
- Patients accept the privacy notice (`/privacy`) at online sign-up, over WhatsApp before the assistant registers them, or by telling staff, who record it (`Patient.privacyVia`). The assistant can only ask when `NEXTAUTH_URL` is set, since it sends a link; without it, people it registers are left pending. Staff may register someone without it: the record stays empty and shows as "Aceite pendente", never filled in by guess. Store it with `acceptedNow` (`src/lib/privacy-notice.ts`), and change the notice's text and `PRIVACY_VERSION` together: each patient keeps the version they accepted.
- `/history` shows admins the audit log in words (`src/modules/history.ts`). A new audit entity or detail needs its words there.
- Report unexpected server errors with `reportError` from `src/lib/report-error.ts`.
- Validate request bodies with the schemas in `src/lib/validations/`.

### External Services

`src/services/viacep.ts` — public ViaCEP API wrapper used during patient registration to auto-fill address fields from a Brazilian CEP. Public API, no secret required. Returns `null` on any failure (malformed CEP, not-found `{ erro: true }`, non-200 status, or network error) so the form falls back to manual entry.

Address fields are persisted on the `Patient` model: `cep`, `logradouro`, `numero`, `complemento`, `bairro`, `cidade`, `uf`. All optional. The CEP is stored as 8 digits (no dash); `uf` is uppercase 2 letters. Empty strings from the form are normalized to `null` at the API boundary.

## Folder Structure

```
src/
  app/
    (auth)/        # /login, /register pages
    dashboard/     # Monthly calendar view (main screen post-login)
    day/           # Day view — hourly schedule per dentist
    kanban/        # Kanban board — drag-and-drop status columns
    portal/        # Patient portal — request appointment, view own schedule
    admin/         # Admin panel — user/dentist management
    api/           # API route handlers
  components/      # Shared UI components
  lib/             # Prisma client singleton, NextAuth config, utility functions
  services/        # notification.ts and other external service integrations
  hooks/           # Custom React hooks
  types/           # Shared TypeScript types/interfaces
prisma/
  schema.prisma    # Data model
  seed.ts          # Sample data: admin, dentists, receptionist, patients, appointments
```

## Environment Variables

```env
DATABASE_URL=
MIGRATION_DATABASE_URL= # optional, direct address when DATABASE_URL is pooled
NEXT_PUBLIC_CLINIC_NAME= # read at build time, defaults to "Clínica"
NEXT_PUBLIC_CLINIC_WHATSAPP= # read at build time, portal link to the clinic; empty hides it
NEXTAUTH_SECRET=
NEXTAUTH_URL=
EVOLUTION_API_URL=
EVOLUTION_API_KEY=
EVOLUTION_INSTANCE=  # defaults to "clinica"
ERROR_WEBHOOK_URL= # optional, announces server errors
CRON_SECRET=      # reminders are refused in production without it
SCHEDULING_API_URL= # Package B only, see .env.example
SMTP_URL=         # with EMAIL_FROM; production refuses online sign-up without both
EMAIL_FROM=
```
