"use client";

import { clinicToday } from "@/lib/clinic-time";
import {
  CalendarDays,
  CalendarOff,
  ChartColumn,
  ClipboardList,
  ConciergeBell,
  History,
  ListPlus,
  MessageCircle,
  Plus,
  Settings,
  SquareKanban,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import type { Role } from "@/generated/prisma/client";
import type { DentistWithUser } from "@/types";
import { ActiveMark } from "./Motion";
import { NewPatientModal } from "./NewPatientModal";
import { NewAppointmentModal } from "@/components/appointments/NewAppointmentModal";

interface Props {
  role: Role;
}

interface NavLink {
  href: string;
  label: string;
  roles: Role[];
  icon: LucideIcon;
  /** For the bar at the bottom of a phone, where the name does not fit. */
  short?: string;
}

const navLinks: NavLink[] = [
  {
    href: "/dashboard",
    label: "Calendário",
    short: "Agenda",
    roles: ["ADMIN", "RECEPTIONIST", "DENTIST"],
    icon: CalendarDays,
  },
  {
    href: "/front-desk",
    label: "Fila do dia",
    short: "Fila",
    roles: ["ADMIN", "RECEPTIONIST", "DENTIST"],
    icon: ConciergeBell,
  },
  { href: "/waitlist", label: "Encaixes", roles: ["ADMIN", "RECEPTIONIST"], icon: ListPlus },
  { href: "/kanban", label: "Kanban", roles: ["ADMIN", "RECEPTIONIST"], icon: SquareKanban },
  {
    href: "/patients",
    label: "Pacientes",
    roles: ["ADMIN", "RECEPTIONIST", "DENTIST"],
    icon: Users,
  },
  {
    href: "/conversations",
    label: "Conversas",
    roles: ["ADMIN", "RECEPTIONIST"],
    icon: MessageCircle,
  },
  { href: "/time-off", label: "Folgas", roles: ["RECEPTIONIST", "DENTIST"], icon: CalendarOff },
  { href: "/portal", label: "Meus Agendamentos", roles: ["PATIENT"], icon: ClipboardList },
  { href: "/reports", label: "Relatórios", roles: ["ADMIN"], icon: ChartColumn },
  { href: "/history", label: "Histórico", roles: ["ADMIN"], icon: History },
  { href: "/admin", label: "Administração", short: "Admin", roles: ["ADMIN"], icon: Settings },
];

const tabClass =
  "flex-1 min-w-16 min-h-14 flex flex-col items-center justify-center gap-1 text-[11px] font-medium";

export function Sidebar({ role }: Props) {
  const pathname = usePathname();
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [showNewAppt, setShowNewAppt] = useState(false);
  const [dentists, setDentists] = useState<DentistWithUser[]>([]);

  const links = navLinks.filter((l) => l.roles.includes(role));
  const canRegisterPatient = role === "ADMIN" || role === "RECEPTIONIST";

  async function openNewAppt() {
    if (dentists.length === 0) {
      const res = await fetch("/api/dentists");
      if (res.ok) setDentists(await res.json());
    }
    setShowNewAppt(true);
  }

  return (
    <>
      <aside className="hidden md:flex w-52 shrink-0 h-full flex-col bg-gray-50 border-r border-gray-200 overflow-y-auto">
        <nav className="isolate flex-1 px-2 py-3 space-y-0.5">
          {links.map((link) => {
            const active = pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex items-center gap-2.5 px-3 py-2 rounded-md text-sm font-medium ${
                  active ? "text-indigo-700" : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                {active && (
                  <ActiveMark group="menu" className="inset-0 -z-10 rounded-md bg-indigo-100" />
                )}
                <link.icon
                  aria-hidden="true"
                  className={`w-4 h-4 shrink-0 ${active ? "text-indigo-600" : "text-gray-400"}`}
                />
                {link.label}
              </Link>
            );
          })}
        </nav>

        {canRegisterPatient && (
          <div className="px-3 pb-3 pt-2 border-t border-gray-200 space-y-2">
            <button
              onClick={openNewAppt}
              className="w-full flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium px-3 py-2 rounded-md transition-colors"
            >
              <Plus aria-hidden="true" className="w-4 h-4" />
              Nova Consulta
            </button>
            <button
              onClick={() => setShowNewPatient(true)}
              className="w-full flex items-center justify-center gap-1.5 bg-white hover:bg-gray-50 active:bg-gray-100 text-gray-700 border border-gray-300 text-sm font-medium px-3 py-2 rounded-md transition-colors"
            >
              <Plus aria-hidden="true" className="w-4 h-4" />
              Novo Paciente
            </button>
          </div>
        )}
      </aside>

      {links.length > 1 && (
        <nav className="md:hidden shrink-0 flex overflow-x-auto border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)]">
          {links.map((link) => {
            const active = pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? "page" : undefined}
                className={`relative ${tabClass} ${active ? "text-indigo-600" : "text-gray-500"}`}
              >
                {active && (
                  <ActiveMark
                    group="menu-phone"
                    className="top-0 h-0.5 w-10 rounded-full bg-indigo-600"
                  />
                )}
                <link.icon aria-hidden="true" className="w-5 h-5" />
                {link.short ?? link.label}
              </Link>
            );
          })}
          {canRegisterPatient && (
            <button onClick={openNewAppt} className={`${tabClass} text-indigo-600`}>
              <Plus aria-hidden="true" className="w-5 h-5" />
              Agendar
            </button>
          )}
        </nav>
      )}

      {showNewPatient && (
        <NewPatientModal
          onClose={() => setShowNewPatient(false)}
          onCreated={() => setShowNewPatient(false)}
        />
      )}

      {showNewAppt && dentists.length > 0 && (
        <NewAppointmentModal
          dentists={dentists}
          prefill={{
            dentistId: dentists[0].id,
            date: clinicToday(),
            startTime: "09:00",
            endTime: "10:00",
          }}
          onClose={() => setShowNewAppt(false)}
          onCreated={() => setShowNewAppt(false)}
        />
      )}
    </>
  );
}
