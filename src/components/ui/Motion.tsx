"use client";

import { AnimatePresence, MotionConfig, animate, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";

const CALM = [0.22, 1, 0.36, 1] as const;

/** One speed for the whole app, and none for people whose device asks for less motion. */
export function MotionRoot({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.36, ease: CALM }}>
      {children}
    </MotionConfig>
  );
}

const TAGS = { div: motion.div, li: motion.li, tr: motion.tr, section: motion.section };

/** Comes in the first time it is scrolled into view. `index` staggers the first screenful. */
export function Reveal({
  as = "div",
  index = 0,
  className,
  children,
}: {
  as?: keyof typeof TAGS;
  index?: number;
  className?: string;
  children: ReactNode;
}) {
  const Tag = TAGS[as];
  return (
    <Tag
      className={className}
      initial={{ opacity: 0, y: 14 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.4, ease: CALM, delay: index < 12 ? index * 0.03 : 0 }}
    >
      {children}
    </Tag>
  );
}

/**
 * Opens and closes its content, so that what is below moves instead of jumping.
 * `gap` is the pixels its parent's `space-y` puts after it.
 */
export function Expand({
  open,
  gap = 0,
  children,
}: {
  open: boolean;
  gap?: number;
  children: ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, marginBottom: 0, opacity: 0, overflow: "hidden" }}
          // Visible once open: focus rings and menus reach past the edge
          animate={{
            height: "auto",
            marginBottom: gap,
            opacity: 1,
            transitionEnd: { overflow: "visible" },
          }}
          exit={{ height: 0, marginBottom: 0, opacity: 0, overflow: "hidden" }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Marks the chosen item of a menu, and slides to the next one chosen. */
export function ActiveMark({ group, className }: { group: string; className: string }) {
  return (
    <motion.span
      layoutId={group}
      aria-hidden="true"
      className={`absolute ${className}`}
      transition={{ type: "spring", stiffness: 500, damping: 40 }}
    />
  );
}

/** Counts up to a number the first time it is shown. */
export function CountUp({ value }: { value: number }) {
  const still = useReducedMotion();
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (still) return;
    const run = animate(from.current, value, {
      duration: 0.7,
      ease: CALM,
      onUpdate: (v) => {
        from.current = v;
        setShown(Math.round(v));
      },
    });
    return () => run.stop();
  }, [value, still]);
  return <>{still ? value : shown}</>;
}

/**
 * Slides an element in the direction its date moved. It keeps the element, and
 * with it the scroll position, which a new `key` would lose.
 */
export function useSlide<T extends HTMLElement>(position: number) {
  const ref = useRef<T>(null);
  const last = useRef(position);
  useEffect(() => {
    const direction = Math.sign(position - last.current);
    last.current = position;
    if (!direction || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    ref.current?.animate(
      [
        { opacity: 0, transform: `translateX(${direction * 28}px)` },
        { opacity: 1, transform: "none" },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }, [position]);
  return ref;
}
