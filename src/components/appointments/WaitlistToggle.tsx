"use client";

import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api-error";
import type { AppointmentWithRelations } from "@/types";

/** Puts an upcoming appointment on the list of those who want an earlier time, or takes it off. */
export function WaitlistToggle({
  appointment,
  onUpdated,
}: {
  appointment: AppointmentWithRelations;
  onUpdated: (updated: AppointmentWithRelations) => void;
}) {
  const [saving, setSaving] = useState(false);
  const entry = appointment.waitlistEntry;
  if (!["REQUESTED", "SCHEDULED"].includes(appointment.status)) return null;

  async function toggle() {
    setSaving(true);
    const res = await fetch(entry ? `/api/waitlist/${entry.id}` : "/api/waitlist", {
      method: entry ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      ...(!entry && { body: JSON.stringify({ appointmentId: appointment.id }) }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      toast.error(res ? await errorMessage(res, "Não foi possível salvar.") : "Erro de conexão.");
      return;
    }
    onUpdated({ ...appointment, waitlistEntry: entry ? null : await res.json() });
    toast.success(entry ? "Fora da lista de encaixes." : "Na lista de encaixes.");
  }

  return (
    <button
      onClick={toggle}
      disabled={saving}
      className="block mb-3 text-sm text-indigo-600 hover:text-indigo-800 font-medium disabled:opacity-50"
    >
      {entry ? "Tirar da lista de encaixes" : "Quer um horário antes"}
    </button>
  );
}
