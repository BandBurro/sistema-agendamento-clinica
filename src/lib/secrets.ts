import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Compares without revealing, through its timing, how much of a guess was right. */
export const sameSecret = (given: string, expected: string) =>
  timingSafeEqual(sha256(given), sha256(expected));

const FIVE_MINUTES = 5 * 60;

export const sign = (body: string, secret: string, seconds: number) =>
  `t=${seconds},v1=${createHmac("sha256", secret).update(`${seconds}.${body}`).digest("hex")}`;

/** Checks an "X-Signature: t=<unix seconds>,v1=<hex>" header made by sign(). */
export function isSigned(body: string, header: string | null, secret: string, now = Date.now()) {
  const seconds = Number(/^t=(\d+),v1=[0-9a-f]+$/.exec(header ?? "")?.[1]);
  return (
    Math.abs(now / 1000 - seconds) <= FIVE_MINUTES &&
    sameSecret(header!, sign(body, secret, seconds))
  );
}
