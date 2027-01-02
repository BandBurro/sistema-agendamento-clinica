/**
 * Creates the first admin of a new clinic (docs/clinic-setup.md). Prints a link,
 * valid for a day, where they choose their password.
 *
 *   npx tsx --env-file=.env.<clinic> scripts/first-admin.ts "Full Name" email@clinic.com
 */
import { prisma } from "../src/lib/prisma";
import { createFirstAdmin } from "../src/modules/first-admin";

async function main() {
  const [name, email, ...rest] = process.argv.slice(2);
  const { DATABASE_URL, NEXTAUTH_URL } = process.env;
  if (!name || !email || rest.length) throw new Error('Give a "Full Name" and an email.');
  if (!DATABASE_URL || !NEXTAUTH_URL) throw new Error("Set DATABASE_URL and NEXTAUTH_URL.");

  const { hostname, pathname } = new URL(DATABASE_URL);
  console.log(`Database: ${pathname.slice(1)} on ${hostname}`);
  const link = await prisma.$transaction((tx) =>
    createFirstAdmin(tx, { name, email }, NEXTAUTH_URL)
  );
  console.log(`\nSend this link only to ${name}. It works once, for 24 hours:\n\n${link}\n`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
