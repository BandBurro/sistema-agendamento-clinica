# Setting up a new clinic

**Each clinic has its own installation**: its own database, web address, settings and secrets,
all running the same code. Nothing in the database says which clinic a row belongs to, so two
clinics must never share one database.

The steps below are for Package A (the whole system) on Vercel with a hosted PostgreSQL, such as
Neon. [Package B](#package-b) differs at the end. Every setting is described in
[`.env.example`](../.env.example).

## Before you start

| Needed                                        | For                                      | Without it                                                           |
| --------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| The clinic's name, as patients should read it | Every screen and message                 | Shows "Clínica"                                                      |
| A web address, such as `agenda.clinic.com.br` | Links in emails and messages             | Required                                                             |
| A hosting account that allows commercial use  | Running the app                          | Vercel's terms limit its free plan to personal or non-commercial use |
| An email service (SMTP)                       | Online sign-up and password resets       | Patients cannot sign up online, nobody can reset a password          |
| A WhatsApp number on an Evolution API server  | Confirmations, reminders, the assistant  | No messages are sent                                                 |
| An AI provider account                        | The assistant                            | WhatsApp messages get no automatic answer                            |
| A phone for staff alerts                      | Requests the assistant hands to a person | The assistant stays off                                              |
| A lawyer's review of `/privacy`               | LGPD                                     | The text has not been reviewed by one                                |

## 1. Create the database

Create an empty PostgreSQL database for this clinic only, close to where the app runs. Patient data
is health data: turn on automatic backups, and try restoring one before the clinic depends on it.

Keep both addresses if the provider gives two:

- **Pooled** (on Neon its host contains `-pooler`): `DATABASE_URL`, used by the app.
- **Direct**: `MIGRATION_DATABASE_URL`, used only to update the tables. Leave it out if there is
  a single address.

Do not run `npm run db:seed`. It **erases the database** and adds sample people whose password is
public.

## 2. Create the app

Create a new Vercel project from this repository, one per clinic, and add these settings for the
Production environment. Do not reuse a secret from another clinic; make each one with
`openssl rand -hex 32`.

| Setting                                  | Value                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`, `MIGRATION_DATABASE_URL` | From step 1                                                                                                                           |
| `NEXTAUTH_SECRET`                        | A new secret. It signs the logins                                                                                                     |
| `NEXTAUTH_URL`                           | The clinic's address, with `https://`. **Without it the assistant registers people without asking them to accept the privacy notice** |
| `CRON_SECRET`                            | A new secret. Without it no reminder is sent                                                                                          |
| `NEXT_PUBLIC_CLINIC_NAME`                | The clinic's name                                                                                                                     |
| `NEXT_PUBLIC_CLINIC_WHATSAPP`            | The number patients can write to                                                                                                      |
| `NEXT_PUBLIC_CLINIC_TIMEZONE`            | Only outside São Paulo time, such as `America/Manaus`                                                                                 |
| `SMTP_URL`, `EMAIL_FROM`                 | From the email service                                                                                                                |
| `ERROR_WEBHOOK_URL`                      | Optional: where server errors are announced                                                                                           |

Settings that start with `NEXT_PUBLIC_` are read when the app is built, so deploy again after
changing one.

Outside Vercel, also set `AUTH_TRUST_HOST=true`, run `npx prisma migrate deploy` before each
`npm run build`, start with `npm start`, and call `/api/cron/reminders` once a day with the header
`Authorization: Bearer <CRON_SECRET>`.

Deploy. The build creates the tables. Then point the clinic's address at the project.

## 3. Create the first admin

On your computer, in this repository after `npm install`, write `.env.<clinic>` with this clinic's
`DATABASE_URL` and `NEXTAUTH_URL`. Git ignores the file. Then run:

```bash
npx tsx --env-file=.env.<clinic> scripts/first-admin.ts "Full Name" email@clinic.com
```

It names the database it is using and prints a link, valid for 24 hours, where that person chooses
their password. Send it only to them. Running it again makes a new link until the password is
chosen. After that it refuses, and admins add everyone else in the app. Delete the file when you
are done.

## 4. Fill in the clinic

The admin signs in and opens **Admin**:

1. **Usuários:** add reception and the professionals. An owner who also sees patients ticks
   "Atende pacientes" on their own account.
2. **Profissionais:** set each one's specialty, room and working hours. A new professional has no
   working hours, and **patients cannot book them until they do**.
3. **Serviços:** durations and prices.
4. **Folgas:** days off of the clinic and of each professional. National holidays are already
   closed to patients.

## 5. Connect WhatsApp

One Evolution server can serve several clinics, with one instance each. Create an instance for this
clinic, connect its number, and set:

| Setting              | Value                                                |
| -------------------- | ---------------------------------------------------- |
| `EVOLUTION_API_URL`  | The server's address, without a slash at the end     |
| `EVOLUTION_API_KEY`  | This instance's own key, not the server's master key |
| `EVOLUTION_INSTANCE` | The instance's name                                  |

Deploy again. Confirmations and reminders now go out.

## 6. Turn on the assistant

| Setting                                                         | Value                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| `ASSISTANT_WEBHOOK_SECRET`                                      | A new secret                                                       |
| `ASSISTANT_LLM_URL`, `ASSISTANT_LLM_MODEL`, `ASSISTANT_LLM_KEY` | From the AI provider. The model must support tool calling          |
| `ASSISTANT_STAFF_PHONE`                                         | The staff phone, digits with 55                                    |
| `ASSISTANT_BOOKING`                                             | `confirmed` (the default) books at once, `pending` waits for staff |
| `ASSISTANT_CHANGE_NOTICE_HOURS`                                 | How long before a visit patients can still change it               |
| `ASSISTANT_SLOT_MINUTES`, `ASSISTANT_CLOSED_DATES`              | Length of a visit without a service, extra closed days             |

The last two rows also apply to the patient portal. `ASSISTANT_BOOKING` does not: what patients
book on the portal always waits for staff.

Deploy again, then set the instance's webhook in Evolution:

- **Address:** `https://<address>/api/webhooks/whatsapp`, one address for all events
- **Event:** `MESSAGES_UPSERT`
- **Header:** `Authorization: Bearer <ASSISTANT_WEBHOOK_SECRET>`

## 7. Check before opening

Use your own phone and a made-up patient.

- [ ] The sign-in page shows the clinic's name, and `/privacy` has the reviewed text.
- [ ] `/register` sends the confirmation email, and its link opens the clinic's address.
- [ ] "Esqueci a senha" sends an email.
- [ ] A patient can book every professional on the portal, and only in their working hours.
- [ ] When staff accept that request, the patient gets a WhatsApp confirmation.
- [ ] This answers `"ok":true`. It sends tomorrow's real reminders:
      `curl -H "Authorization: Bearer <CRON_SECRET>" https://<address>/api/cron/reminders`
- [ ] A message from an unknown number gets the privacy notice before the person is registered.
- [ ] Asking the assistant for a person alerts the staff phone.
- [ ] Each role sees only its own screens.

Cancel the test appointments and remove the made-up patient's data afterwards.

## Keeping clinics up to date

- Every project connected to this repository deploys when `main` changes, so **one merge updates
  every clinic**, and each build updates that clinic's tables. Check all the projects afterwards:
  a clinic whose build failed stays on the old version.
- To try a change on one clinic first, give the others a different production branch.
- Vercel calls the reminders once a day (`vercel.json`, shared by all clinics). Failed messages are
  retried at the next appointment change or daily run. For quicker retries, have a scheduler call
  `/api/cron/outbox` every 5 minutes with the same header as the reminders.
- When a clinic leaves, export what it must keep, then delete its database, project, Evolution
  instance and keys.

## Package B

The clinic keeps its own system, and only the assistant is installed. It still needs its own
database, for the conversations, and an admin, for the **Conversas** screen. Follow steps 1 to 3, 5
and 6, and set:

| Setting                                    | Value                                                              |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `SCHEDULING_API_URL`, `SCHEDULING_API_KEY` | The customer's system, serving the [contract](assistant-design.md) |
| `SCHEDULING_EVENTS_SECRET`                 | Signs the changes they send to `/api/v1/events`                    |

Reminders go out at 08:00 the day before, when `/api/cron/outbox` runs, so here the 5-minute
scheduler is required. Package B has been tested only against this app, not against a customer's
system.
