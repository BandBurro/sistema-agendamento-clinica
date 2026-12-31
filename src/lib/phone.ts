/** E.164 from digits that already include the country code, as WhatsApp sends them. */
export function toE164(digits: string): string {
  return `+${digits.replace(/\D/g, "")}`;
}

/**
 * Every way the same Brazilian mobile may be stored, digits only: with or
 * without the 55 country code, and with or without the ninth digit, which
 * WhatsApp omits for many older numbers.
 */
export function phoneVariants(phone: string): string[] {
  const digits = phone.replace(/\D/g, "");
  const national = /^55\d{10,11}$/.test(digits) ? digits.slice(2) : null;
  if (!national) return [digits];

  const area = national.slice(0, 2);
  const subscriber = national.slice(2);
  const numbers = new Set([national]);
  if (subscriber.length === 9 && subscriber.startsWith("9"))
    numbers.add(area + subscriber.slice(1));
  if (subscriber.length === 8 && /^[6-9]/.test(subscriber)) numbers.add(`${area}9${subscriber}`);
  return [...numbers].flatMap((n) => [`55${n}`, n]);
}

/** Digits with the country code, as stored. Area code 55 is not taken for the country's. */
export const toStoredPhone = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return digits.length > 11 ? digits : `55${digits}`;
};
