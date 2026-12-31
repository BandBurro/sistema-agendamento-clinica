"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Brand } from "@/components/ui/Brand";
import { useClinicNow } from "@/hooks/useClinicNow";
import { clinicNow } from "@/lib/clinic-time";
import type { Call } from "@/modules/appointments/visit";

const REFRESH_MS = 3_000;

/** Two soft notes, made here so that there is no sound file to load. */
function chime(audio: AudioContext) {
  [660, 880].forEach((frequency, i) => {
    const at = audio.currentTime + i * 0.28;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.0001, at);
    volume.gain.exponentialRampToValueAtTime(0.25, at + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.75);
  });
}

export function CallScreen() {
  const [calls, setCalls] = useState<Call[]>([]);
  const [offline, setOffline] = useState(false);
  // Browsers only play sound after someone clicks
  const [audio, setAudio] = useState<AudioContext | null>(null);
  const latest = useRef<string | null>(null);
  const now = useClinicNow();

  useEffect(() => {
    let current = true;
    async function refresh() {
      const res = await fetch("/api/front-desk/calls").catch(() => null);
      if (!current) return;
      setOffline(!res?.ok);
      if (!res?.ok) return;
      const next: Call[] = await res.json();
      if (!current) return;
      const newest = next[0]?.calledAt ?? "";
      // Nothing to announce when the screen has just been opened
      if (audio && latest.current !== null && newest > latest.current) chime(audio);
      latest.current = newest;
      setCalls(next);
    }
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [audio]);

  const [first, ...before] = calls;
  return (
    <main className="h-dvh flex flex-col bg-gray-50 overflow-hidden">
      <header className="flex items-center justify-between px-8 py-5 border-b border-gray-200 bg-white">
        <Brand />
        <div className="flex items-center gap-6">
          <button
            onClick={() => (audio ? (audio.close(), setAudio(null)) : setAudio(new AudioContext()))}
            className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 px-3 py-2 rounded-lg hover:bg-gray-100"
          >
            {audio ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {audio ? "Som ligado" : "Ligar som"}
          </button>
          <time suppressHydrationWarning className="text-3xl font-bold tabular-nums text-gray-900">
            {now.toTimeString().slice(0, 5)}
          </time>
        </div>
      </header>

      <section
        aria-live="assertive"
        className="flex-1 min-h-0 flex items-center justify-center p-8 text-center"
      >
        <AnimatePresence mode="wait">
          {first ? (
            <motion.div
              key={`${first.id} ${first.calledAt}`}
              initial={{ opacity: 0, scale: 0.92, y: 30 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, y: -30 }}
              transition={{ type: "spring", stiffness: 220, damping: 24 }}
            >
              <p className="text-[clamp(3rem,11vw,10rem)] font-bold leading-none text-indigo-700">
                {first.name}
              </p>
              <p className="mt-8 text-[clamp(1.5rem,4vw,3.5rem)] font-semibold text-gray-900">
                {first.room ?? first.professional}
              </p>
              {first.room && (
                <p className="mt-2 text-[clamp(1rem,2vw,1.75rem)] text-gray-500">
                  {first.professional}
                </p>
              )}
            </motion.div>
          ) : (
            <motion.p
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="text-3xl text-gray-500"
            >
              Aguarde, você será chamado por aqui.
            </motion.p>
          )}
        </AnimatePresence>
      </section>

      {before.length > 0 && (
        <footer className="border-t border-gray-200 bg-white px-8 py-5">
          <h2 className="text-sm font-medium text-gray-500 mb-3">Chamados antes</h2>
          <ul className="flex gap-10 overflow-hidden">
            {before.map((c) => (
              <li key={c.id} className="shrink-0">
                <p className="text-xl font-semibold text-gray-900">{c.name}</p>
                <p className="text-sm text-gray-500 tabular-nums">
                  {c.room ?? c.professional}, {clinicNow(new Date(c.calledAt)).time}
                </p>
              </li>
            ))}
          </ul>
        </footer>
      )}
      {offline && (
        <p role="alert" className="bg-red-600 text-white text-center text-sm py-2">
          Sem conexão. Novas chamadas não vão aparecer até a internet voltar.
        </p>
      )}
    </main>
  );
}
