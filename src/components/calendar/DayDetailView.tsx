"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import { format, addDays, isToday } from "date-fns";
import { ptBR } from "date-fns/locale";
import { motion } from "framer-motion";
import type { AppointmentWithRelations } from "@/types";
import { LoadingBar } from "@/components/ui/Loading";
import { useSlide } from "@/components/ui/Motion";
import { StatusIcon } from "@/components/ui/StatusBadge";
import { blockClass, laneStyle, layoutLanes, type Lane } from "./blocks";
import { useClinicNow } from "@/hooks/useClinicNow";
import { getAppointmentDateTime, utcTimeToLocal } from "@/lib/time";

const START_HOUR = 7;
const END_HOUR = 21;
const HOUR_HEIGHT = 56;
const PX_PER_MIN = HOUR_HEIGHT / 60;
const TOTAL_HEIGHT = (END_HOUR - START_HOUR) * HOUR_HEIGHT;
const SNAP = 15;

function setCursorStyle(cursor: "" | "grabbing" | "ns-resize") {
  document.body.style.cursor = cursor;
  document.body.style.userSelect = cursor ? "none" : "";
}

const formatHour = (h: number) => `${String(h).padStart(2, "0")}:00`;

function minsToHHMM(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function getScrollY(scrollEl: HTMLDivElement, clientY: number): number {
  const rect = scrollEl.getBoundingClientRect();
  return clientY - rect.top + scrollEl.scrollTop;
}

function yToTime(y: number) {
  const rawMinutes = y / PX_PER_MIN + START_HOUR * 60;
  const snapped = Math.round(rawMinutes / SNAP) * SNAP;
  const clamped = Math.max(START_HOUR * 60, Math.min(END_HOUR * 60, snapped));
  return {
    minutes: clamped,
    hhmm: minsToHHMM(clamped),
    top: (clamped - START_HOUR * 60) * PX_PER_MIN,
  };
}

function getBlockPosition(appt: AppointmentWithRelations) {
  const start = utcTimeToLocal(appt.startTime);
  const end = utcTimeToLocal(appt.endTime);
  const startMins = start.getHours() * 60 + start.getMinutes() - START_HOUR * 60;
  const endMins = end.getHours() * 60 + end.getMinutes() - START_HOUR * 60;
  return {
    top: Math.max(0, startMins * PX_PER_MIN),
    height: Math.max((endMins - startMins) * PX_PER_MIN, 24),
  };
}

type Ghost =
  | {
      kind: "reschedule";
      apptId: string;
      top: number;
      height: number;
      startHHMM: string;
      endHHMM: string;
    }
  | {
      kind: "create";
      column: number;
      top: number;
      height: number;
      startHHMM: string;
      endHHMM: string;
    };

type DragData =
  | {
      kind: "reschedule";
      apptId: string;
      durationMinutes: number;
      grabOffsetY: number;
      startClientX: number;
      startClientY: number;
    }
  | {
      kind: "create";
      column: number;
      anchorY: number;
    };

interface Props {
  day: Date;
  appointments: AppointmentWithRelations[];
  loading: boolean;
  onBack: () => void;
  onDayChange: (newDay: Date) => void;
  onAppointmentClick: (appt: AppointmentWithRelations) => void;
  selectedId?: string;
  onReschedule?: (id: string, date: string, startTime: string, endTime: string) => void;
  onCreateRequest?: (date: string, startTime: string, endTime: string, dentistId?: string) => void;
  /** Each gets a column, even on a day off. Others appear when they have appointments. */
  dentists?: { id: string; name: string; specialty: string }[];
  canInteract?: boolean;
}

export function DayDetailView({
  day,
  appointments,
  loading,
  onBack,
  onDayChange,
  onAppointmentClick,
  selectedId,
  onReschedule,
  onCreateRequest,
  canInteract,
  dentists,
}: Props) {
  const slide = useSlide<HTMLDivElement>(day.getTime());
  const now = useClinicNow();
  const today = isToday(day);
  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);

  const dayStr = format(day, "yyyy-MM-dd");
  const dayAppts = useMemo(
    () => appointments.filter((a) => String(a.date).slice(0, 10) === dayStr),
    [appointments, dayStr]
  );

  const columns = useMemo(() => {
    const people = new Map(dentists?.map((d) => [d.id, d]));
    for (const { dentistId: id, dentist } of dayAppts) {
      people.set(id, { id, name: dentist.user.name, specialty: dentist.specialty });
    }
    return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [dentists, dayAppts]);
  const columnCount = Math.max(columns.length, 1);
  const lanes = useMemo(() => {
    const all = new Map<string, Lane>();
    columns.forEach(({ id: dentistId }, i) => {
      const own = layoutLanes(dayAppts.filter((a) => a.dentistId === dentistId));
      for (const [id, { left, width }] of own) {
        all.set(id, { left: (i + left) / columnCount, width: width / columnCount });
      }
    });
    return all;
  }, [columns, columnCount, dayAppts]);

  const nowTop = (now.getHours() + now.getMinutes() / 60 - START_HOUR) * HOUR_HEIGHT;

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragData | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  const [ghost, setGhostState] = useState<Ghost | null>(null);

  const liveRef = useRef({
    day,
    columns,
    appointments,
    onAppointmentClick,
    onReschedule,
    onCreateRequest,
  });
  useEffect(() => {
    liveRef.current = {
      day,
      columns,
      appointments,
      onAppointmentClick,
      onReschedule,
      onCreateRequest,
    };
  });

  function setGhost(g: Ghost | null) {
    ghostRef.current = g;
    setGhostState(g);
  }

  function handleApptMouseDown(e: React.MouseEvent, appt: AppointmentWithRelations) {
    if (!canInteract || !onReschedule) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;
    const contentY = getScrollY(scrollEl, e.clientY);

    const start = utcTimeToLocal(appt.startTime);
    const end = utcTimeToLocal(appt.endTime);
    const durationMinutes =
      end.getHours() * 60 + end.getMinutes() - (start.getHours() * 60 + start.getMinutes());
    const { top, height } = getBlockPosition(appt);

    dragRef.current = {
      kind: "reschedule",
      apptId: appt.id,
      durationMinutes,
      grabOffsetY: contentY - top,
      startClientX: e.clientX,
      startClientY: e.clientY,
    };

    setGhost({
      kind: "reschedule",
      apptId: appt.id,
      top,
      height,
      startHHMM: `${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`,
      endHHMM: `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`,
    });

    setCursorStyle("grabbing");
  }

  function handleColumnMouseDown(e: React.MouseEvent) {
    if (!canInteract || !onCreateRequest) return;
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-appt]")) return;
    e.preventDefault();

    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;
    const contentY = getScrollY(scrollEl, e.clientY);
    const snapped = yToTime(contentY);

    const area = e.currentTarget.getBoundingClientRect();
    const column = Math.min(
      columnCount - 1,
      Math.floor(((e.clientX - area.left) / area.width) * columnCount)
    );
    dragRef.current = { kind: "create", column, anchorY: snapped.top };

    setGhost({
      kind: "create",
      column,
      top: snapped.top,
      height: SNAP * PX_PER_MIN,
      startHHMM: snapped.hhmm,
      endHHMM: minsToHHMM(snapped.minutes + SNAP),
    });

    setCursorStyle("ns-resize");
  }

  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!dragRef.current) return;
      const scrollEl = scrollContainerRef.current;
      if (!scrollEl) return;
      const contentY = getScrollY(scrollEl, e.clientY);

      if (dragRef.current.kind === "reschedule") {
        const { durationMinutes, grabOffsetY, apptId } = dragRef.current;
        const startTime = yToTime(contentY - grabOffsetY);
        const endMins = Math.min(END_HOUR * 60, startTime.minutes + durationMinutes);
        const newGhost: Ghost = {
          kind: "reschedule",
          apptId,
          top: startTime.top,
          height: durationMinutes * PX_PER_MIN,
          startHHMM: startTime.hhmm,
          endHHMM: minsToHHMM(endMins),
        };
        ghostRef.current = newGhost;
        setGhostState(newGhost);
      } else {
        const { anchorY, column } = dragRef.current;
        const anchorMins = anchorY / PX_PER_MIN + START_HOUR * 60;
        const curMins = yToTime(contentY).minutes;
        const rawStart = Math.min(anchorMins, curMins);
        const rawEnd = Math.max(anchorMins, curMins);
        const snappedStart = Math.max(START_HOUR * 60, Math.round(rawStart / SNAP) * SNAP);
        const snappedEnd = Math.min(
          END_HOUR * 60,
          Math.max(Math.round(rawEnd / SNAP) * SNAP, snappedStart + SNAP)
        );
        const newGhost: Ghost = {
          kind: "create",
          column,
          top: (snappedStart - START_HOUR * 60) * PX_PER_MIN,
          height: Math.max((snappedEnd - snappedStart) * PX_PER_MIN, SNAP * PX_PER_MIN),
          startHHMM: minsToHHMM(snappedStart),
          endHHMM: minsToHHMM(snappedEnd),
        };
        ghostRef.current = newGhost;
        setGhostState(newGhost);
      }
    }

    function onUp(e: MouseEvent) {
      if (!dragRef.current) return;
      const drag = dragRef.current;
      const g = ghostRef.current;
      const { day, columns, appointments, onAppointmentClick, onReschedule, onCreateRequest } =
        liveRef.current;
      const dateStr = format(day, "yyyy-MM-dd");

      if (drag.kind === "reschedule") {
        const moved =
          Math.abs(e.clientX - drag.startClientX) > 6 ||
          Math.abs(e.clientY - drag.startClientY) > 6;
        if (!moved) {
          const appt = appointments.find((a) => a.id === drag.apptId);
          if (appt) onAppointmentClick(appt);
        } else if (g?.kind === "reschedule" && onReschedule) {
          onReschedule(drag.apptId, dateStr, g.startHHMM, g.endHHMM);
        }
      } else if (drag.kind === "create" && g?.kind === "create" && onCreateRequest) {
        onCreateRequest(dateStr, g.startHHMM, g.endHHMM, columns[g.column]?.id);
      }

      dragRef.current = null;
      ghostRef.current = null;
      setGhostState(null);
      setCursorStyle("");
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const isDraggable = !!(canInteract && onReschedule);
  const isCreatable = !!(canInteract && onCreateRequest);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-white min-w-0">
      {/* Header */}
      <div className="relative flex items-center gap-2 px-4 py-2.5 border-b border-gray-200 shrink-0">
        <button
          onClick={onBack}
          className="flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-800 font-medium px-2 py-1 rounded hover:bg-indigo-50 transition-colors shrink-0"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 19l-7-7 7-7"
            />
          </svg>
          Semana
        </button>

        <div className="h-4 w-px bg-gray-200 mx-1 shrink-0" />

        <button
          onClick={() => onDayChange(addDays(day, -1))}
          className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </button>

        <span className="text-sm font-semibold text-gray-700 inline-block first-letter:uppercase select-none min-w-0 truncate">
          <span className="sm:hidden">{format(day, "EEEEEE, d 'de' MMM", { locale: ptBR })}</span>
          <span className="hidden sm:inline">
            {format(day, "EEEE, d 'de' MMMM 'de' yyyy", { locale: ptBR })}
          </span>
        </span>

        <button
          onClick={() => onDayChange(addDays(day, 1))}
          className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>

        {today && (
          <span className="text-xs font-semibold bg-indigo-600 text-white rounded-full px-2 py-0.5 shrink-0">
            Hoje
          </span>
        )}

        <LoadingBar show={loading} />
      </div>

      {/* Scrolls sideways where the dentists do not fit */}
      <div ref={slide} className="flex-1 min-h-0 overflow-x-auto">
        <div className="h-full flex flex-col" style={{ minWidth: 56 + columnCount * 120 }}>
          {columns.length > 0 && (
            <div className="flex border-b border-gray-200 shrink-0">
              <div className="w-14 shrink-0 border-r border-gray-200" />
              {columns.map(({ id, name, specialty }) => (
                <p
                  key={id}
                  className="flex-1 min-w-0 px-2 py-2 text-xs font-semibold text-gray-700 text-center truncate border-l border-gray-200 first-of-type:border-l-0"
                >
                  {name}
                  <span className="block truncate font-normal text-gray-500">{specialty}</span>
                </p>
              ))}
            </div>
          )}
          {/* Time grid — always visible so drag-create works on empty days */}
          <div className="flex-1 overflow-y-auto" ref={scrollContainerRef}>
            <div className="flex" style={{ height: TOTAL_HEIGHT }}>
              {/* Time gutter */}
              <div className="w-14 shrink-0 relative border-r border-gray-200">
                {hours.map((h) => (
                  <div
                    key={h}
                    className="absolute w-full text-right pr-2"
                    style={{ top: (h - START_HOUR) * HOUR_HEIGHT - 9 }}
                  >
                    <span className="text-xs text-gray-400">{formatHour(h)}</span>
                  </div>
                ))}
              </div>

              {/* Day column */}
              <div
                className={`flex-1 relative ${today ? "bg-indigo-50/20" : ""} ${isCreatable ? "cursor-cell" : ""}`}
                style={{ height: TOTAL_HEIGHT }}
                onMouseDown={handleColumnMouseDown}
              >
                {columns.slice(1).map(({ id }, i) => (
                  <div
                    key={id}
                    className="absolute inset-y-0 border-l border-gray-200 pointer-events-none"
                    style={{ left: `${((i + 1) / columnCount) * 100}%` }}
                  />
                ))}

                {/* Hour lines */}
                {hours.map((h) => (
                  <div
                    key={h}
                    className="absolute left-0 right-0 border-t border-gray-200 pointer-events-none"
                    style={{ top: (h - START_HOUR) * HOUR_HEIGHT }}
                  />
                ))}

                {/* Half-hour lines */}
                {hours.map((h) => (
                  <div
                    key={`${h}-half`}
                    className="absolute left-0 right-0 border-t border-dashed border-gray-100 pointer-events-none"
                    style={{ top: (h - START_HOUR) * HOUR_HEIGHT + HOUR_HEIGHT / 2 }}
                  />
                ))}

                {/* Current-time indicator */}
                {today && nowTop >= 0 && nowTop <= TOTAL_HEIGHT && (
                  <div
                    className="absolute left-0 right-0 z-20 pointer-events-none flex items-center"
                    style={{ top: nowTop }}
                  >
                    <div className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                    <div className="flex-1 border-t-2 border-rose-500" />
                  </div>
                )}

                {/* Empty state hint */}
                {!loading && dayAppts.length === 0 && !ghost && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <p className="text-sm text-gray-400">
                      {isCreatable
                        ? "Clique e arraste para criar um agendamento."
                        : "Nenhum agendamento neste dia."}
                    </p>
                  </div>
                )}

                {/* Appointment blocks */}
                {dayAppts.map((appt, idx) => {
                  const { top, height } = getBlockPosition(appt);
                  const isSelected = appt.id === selectedId;
                  const isPast = getAppointmentDateTime(appt.date, appt.endTime) < now;
                  const isBeingDragged = ghost?.kind === "reschedule" && ghost.apptId === appt.id;
                  return (
                    <motion.button
                      key={appt.id}
                      data-appt="true"
                      style={{
                        position: "absolute",
                        top,
                        height,
                        ...laneStyle(lanes.get(appt.id)!),
                      }}
                      className={`px-2.5 py-1 text-left overflow-hidden z-10 transition-opacity ${blockClass(appt.status)} ${
                        isSelected ? "ring-2 ring-indigo-400 ring-inset" : ""
                      } ${
                        isDraggable ? "cursor-grab" : "cursor-pointer"
                      } ${isBeingDragged ? "opacity-30" : ""}`}
                      initial={{ opacity: 0, scale: 0.94 }}
                      animate={{ opacity: isBeingDragged ? 0.3 : isPast ? 0.65 : 1, scale: 1 }}
                      transition={{ duration: 0.18, delay: idx * 0.05, ease: "easeOut" }}
                      whileHover={!isDraggable ? { scale: 1.015, zIndex: 20 } : undefined}
                      whileTap={!isDraggable ? { scale: 0.97 } : undefined}
                      onMouseDown={isDraggable ? (e) => handleApptMouseDown(e, appt) : undefined}
                      onClick={
                        !isDraggable
                          ? (e) => {
                              e.stopPropagation();
                              onAppointmentClick(appt);
                            }
                          : undefined
                      }
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold leading-snug flex items-center gap-1 min-w-0">
                          <StatusIcon status={appt.status} />
                          <span className="truncate">{appt.patient.user.name}</span>
                        </p>
                        <p className="text-xs leading-snug whitespace-nowrap shrink-0">
                          {format(utcTimeToLocal(appt.startTime), "HH:mm")}
                        </p>
                      </div>
                      {height >= 40 && appt.notes && (
                        <p className="text-xs truncate mt-0.5">{appt.notes}</p>
                      )}
                    </motion.button>
                  );
                })}

                {/* Reschedule ghost */}
                {ghost?.kind === "reschedule" && (
                  <div
                    className="absolute z-30 pointer-events-none rounded-md border-l-[3px] border-l-indigo-500 bg-indigo-100/80 shadow-lg"
                    style={{
                      top: ghost.top,
                      height: ghost.height,
                      ...laneStyle(lanes.get(ghost.apptId) ?? { left: 0, width: 1 }),
                    }}
                  >
                    <p className="text-xs text-indigo-700 font-semibold px-1.5 pt-0.5 truncate">
                      {ghost.startHHMM} – {ghost.endHHMM}
                    </p>
                  </div>
                )}

                {/* Create ghost */}
                {ghost?.kind === "create" && (
                  <div
                    className="absolute z-30 pointer-events-none rounded-md border border-dashed border-indigo-400 bg-indigo-50/80"
                    style={{
                      top: ghost.top,
                      height: ghost.height,
                      ...laneStyle({ left: ghost.column / columnCount, width: 1 / columnCount }),
                    }}
                  >
                    <p className="text-xs text-indigo-500 font-medium px-1.5 pt-0.5 truncate">
                      {ghost.startHHMM} – {ghost.endHHMM}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
