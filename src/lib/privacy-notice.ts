import type { PrivacyChannel } from "@/generated/prisma/client";

/** The date of the text in src/app/privacy/page.tsx. Patients keep the version they accepted. */
export const PRIVACY_VERSION = "2026-12-31";

/** What to store on a patient who has just accepted the notice. */
export const acceptedNow = (via: PrivacyChannel, version = PRIVACY_VERSION, at = new Date()) => ({
  privacyAcceptedAt: at,
  privacyVersion: version,
  privacyVia: via,
});

/** The notice patients are sent, or nothing when the app does not know its own address. */
export const privacyNotice = () =>
  process.env.NEXTAUTH_URL
    ? { url: new URL("/privacy", process.env.NEXTAUTH_URL).href, version: PRIVACY_VERSION }
    : undefined;
