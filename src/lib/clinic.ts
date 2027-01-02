import { toStoredPhone } from "./phone";

/** The name patients and staff see on every screen and in every message. */
export const CLINIC_NAME = process.env.NEXT_PUBLIC_CLINIC_NAME || "Clínica";

/** Opens a chat with the clinic that asks for a person. Null when no number is set. */
const whatsapp = process.env.NEXT_PUBLIC_CLINIC_WHATSAPP;
export const CLINIC_WHATSAPP_URL = whatsapp
  ? `https://wa.me/${toStoredPhone(whatsapp)}?text=${encodeURIComponent("Olá! Quero falar com uma pessoa da equipe.")}`
  : null;
