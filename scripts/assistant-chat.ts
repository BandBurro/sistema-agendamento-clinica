/**
 * Talk to the assistant in the terminal: the configured AI model, a local
 * database, no WhatsApp. Bookings are really written to that database, and the
 * model provider may charge for each message.
 *
 *   npm run assistant:chat -- 5511999990001                  interactive
 *   npm run assistant:chat -- 5511999990001 "oi" "segunda"   sends these and exits
 */
import { createInterface } from "node:readline/promises";
import { schedulingPort } from "../src/connectors";
import { newConversation, runTurn } from "../src/modules/assistant/engine";
import { callModel } from "../src/modules/assistant/llm";

async function main() {
  const [phone, ...script] = process.argv.slice(2);
  const host = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname;
  if (!phone) throw new Error("Usage: npm run assistant:chat -- <phone> [message...]");
  if (!["localhost", "127.0.0.1"].includes(host)) {
    throw new Error(`DATABASE_URL must be a local database, not "${host}"`);
  }

  const terminal = script.length
    ? null
    : createInterface({ input: process.stdin, output: process.stdout });
  let state = newConversation();
  for (;;) {
    const message = terminal ? await terminal.question("\nPaciente: ") : script.shift();
    if (!message) break;
    if (!terminal) console.log(`\nPaciente: ${message}`);
    const result = await runTurn({
      port: schedulingPort(),
      callModel,
      state,
      phone,
      messages: [message],
      now: new Date(),
      deadline: Date.now() + 90_000,
    });
    // Stored as JSON between turns in production, so do the same here
    state = JSON.parse(JSON.stringify(result.state));
    console.log(`\nAssistente: ${result.reply}`);
    if (result.booked) console.log("\n[agendado]", result.booked);
    if (result.handoff) console.log("\n[equipe]", result.handoff);
  }
  terminal?.close();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
