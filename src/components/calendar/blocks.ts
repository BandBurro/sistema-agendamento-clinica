import type { AppointmentStatus } from "@/generated/prisma/client";
import { FREES_TIME, STATUS_STYLES } from "@/types";

/** How an appointment looks on every calendar. */
export const blockClass = (status: AppointmentStatus) =>
  `rounded-md border border-l-[3px] ${STATUS_STYLES[status].soft} ${STATUS_STYLES[status].edge} ${
    FREES_TIME.includes(status) ? "line-through" : ""
  }`;

interface Timed {
  id: string;
  startTime: Date | string;
  endTime: Date | string;
}

/** Part of the column's width, from 0 to 1. */
export interface Lane {
  left: number;
  width: number;
}

/** Puts appointments that overlap side by side instead of on top of each other. */
export function layoutLanes(appointments: Timed[]): Map<string, Lane> {
  const at = (time: Date | string) => new Date(time).getTime();
  const sorted = [...appointments].sort(
    (a, b) => at(a.startTime) - at(b.startTime) || at(b.endTime) - at(a.endTime)
  );
  const lanes = new Map<string, Lane>();
  let group: { id: string; lane: number }[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const { id, lane } of group) {
      lanes.set(id, { left: lane / ends.length, width: 1 / ends.length });
    }
    group = [];
    ends = [];
  };
  for (const { id, startTime, endTime } of sorted) {
    if (ends.every((end) => end <= at(startTime))) close();
    const free = ends.findIndex((end) => end <= at(startTime));
    const lane = free === -1 ? ends.length : free;
    ends[lane] = at(endTime);
    group.push({ id, lane });
  }
  close();
  return lanes;
}

/** A lane as CSS, leaving a gap between neighbours. */
export const laneStyle = ({ left, width }: Lane) => ({
  left: `calc(${left * 100}% + 2px)`,
  width: `calc(${width * 100}% - 4px)`,
});
