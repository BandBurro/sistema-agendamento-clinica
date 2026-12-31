import { fireEvent, render, screen } from "@testing-library/react";
import { NewAppointmentModal } from "@/components/appointments/NewAppointmentModal";
import type { DentistWithUser } from "@/types";

/** The form must show the times it is going to save. */
describe("NewAppointmentModal times", () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [] });
    render(
      <NewAppointmentModal
        dentists={[{ id: "d1", user: { name: "Dra. Ana" } } as DentistWithUser]}
        prefill={{ dentistId: "d1", date: "2027-01-04", startTime: "13:15", endTime: "14:15" }}
        onClose={() => {}}
        onCreated={() => {}}
      />
    );
  });

  it("shows a time dragged on the calendar that is not on the half hour", async () => {
    expect(await screen.findByDisplayValue("13:15")).toBeInTheDocument();
    expect(screen.getByDisplayValue("14:15")).toBeInTheDocument();
  });

  it("moves the end when the start goes past it", async () => {
    fireEvent.change(await screen.findByDisplayValue("13:15"), { target: { value: "16:00" } });
    expect(screen.getByDisplayValue("17:00")).toBeInTheDocument();
  });
});
