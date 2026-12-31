import { layoutLanes } from "@/components/calendar/blocks";

const appt = (id: string, start: string, end: string) => ({
  id,
  startTime: `1970-01-01T${start}:00Z`,
  endTime: `1970-01-01T${end}:00Z`,
});

describe("layoutLanes", () => {
  it("gives an appointment on its own the whole width", () => {
    const lanes = layoutLanes([appt("a", "08:00", "09:00"), appt("b", "09:00", "10:00")]);
    expect(lanes.get("a")).toEqual({ left: 0, width: 1 });
    expect(lanes.get("b")).toEqual({ left: 0, width: 1 });
  });

  it("splits the width between overlapping appointments", () => {
    const lanes = layoutLanes([appt("a", "08:00", "10:00"), appt("b", "08:00", "09:00")]);
    expect(lanes.get("a")).toEqual({ left: 0, width: 0.5 });
    expect(lanes.get("b")).toEqual({ left: 0.5, width: 0.5 });
  });

  it("reuses a lane once it is free, within the same overlapping group", () => {
    const lanes = layoutLanes([
      appt("long", "08:00", "11:00"),
      appt("first", "08:00", "09:00"),
      appt("second", "09:30", "10:30"),
    ]);
    expect(lanes.get("second")).toEqual({ left: 0.5, width: 0.5 });
  });
});
