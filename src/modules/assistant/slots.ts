import type { Professional, SchedulingPort, Slot } from "./contract";

type Query = Parameters<SchedulingPort["findSlots"]>[0];

/** Free times of several professionals together, soonest first. */
export async function findSlotsAmong(
  port: SchedulingPort,
  professionals: Professional[],
  query: Omit<Query, "professionalId"> & { limit: number }
): Promise<Slot[]> {
  const found = await Promise.all(
    professionals.map((p) => port.findSlots({ ...query, professionalId: p.id }))
  );
  return found
    .flat()
    .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
    .slice(0, query.limit);
}
