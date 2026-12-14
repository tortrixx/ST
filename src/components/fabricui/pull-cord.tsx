"use client";

import * as React from "react";
import { mount } from "@/lib/fabricui/mount";
import { PullCord as PullCordEngine } from "@/lib/fabricui/pull-cord-engine";
import "./pull-cord.css";

const useIsoLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

export type PullCordProps = Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "defaultChecked"> & {
  /** On or off (controlled). Leave out to let the cord keep its own state. */
  checked?: boolean;
  /** The starting state when uncontrolled. */
  defaultChecked?: boolean;
  /** Called each time a pull clicks it over. */
  onCheckedChange?: (checked: boolean) => void;
  /** How far the cord hangs, from its mount to the bead, in px. */
  length?: number;
  /** What screen readers call it. */
  label?: string;
  /** The click of the switch, made in the browser (no files). */
  sound?: boolean;
};

/**
 * Pull cord: a switch on a cord, hanging from a small mount. Pull the bead
 * down until it clicks and it flips; let go and the cord's reeled back in,
 * bobbing and swaying until it settles. Tap the bead and it's pulled for you;
 * brush past it and it swings. Enter and Space pull it from the keyboard.
 * It clicks as it flips, and again, lighter, as the cord goes back up.
 * Put it at the top of what it hangs from.
 */
export function PullCord({ checked, defaultChecked = false, onCheckedChange, length = 140, label = "Toggle", sound = true, className, style, ...props }: PullCordProps) {
  const root = React.useRef<HTMLDivElement>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const onChange = React.useRef(onCheckedChange);
  const controlled = React.useRef(checked);
  useIsoLayoutEffect(() => { onChange.current = onCheckedChange; controlled.current = checked; });

  const engine = React.useRef<PullCordEngine | null>(null);
  useIsoLayoutEffect(() => {
    const m = mount(() => new PullCordEngine(root.current!, {
      length,
      sound,
      onChange: on => {
        onChange.current?.(on);
        // controlled, and the parent didn't take the change: back to the value it was given
        setTimeout(() => {
          const want = controlled.current;
          if (want !== undefined && want !== on && btn.current) btn.current.setAttribute("aria-checked", String(want));
        });
      },
    }));
    engine.current = m.instance;
    return () => { m.dispose(); engine.current = null; };
    // made again only for a new length; sound is passed on below
  }, [length]);
  useIsoLayoutEffect(() => { engine.current?.set({ sound }); }, [sound]);

  // controlled: follow the prop (the engine sets the attribute itself on a pull)
  React.useEffect(() => {
    const b = btn.current!;
    if (checked !== undefined && b.getAttribute("aria-checked") !== String(checked)) b.setAttribute("aria-checked", String(checked));
  }, [checked]);

  return (
    <div
      ref={root}
      className={["fui fui-pull-cord pcd", className].filter(Boolean).join(" ")}
      style={{ "--pcd-len": `${length}px`, ...style } as React.CSSProperties}
      {...props}
    >
      <span className="pcd-mount" aria-hidden="true" />
      <svg className="pcd-svg" aria-hidden="true">
        <path className="pcd-hit" d={`M0 0V${length}`} />
        <path className="pcd-cord" d={`M0 0V${length}`} />
        <path className="pcd-twist" d={`M0 0V${length}`} />
      </svg>
      <button ref={btn} type="button" role="switch" aria-checked={checked ?? defaultChecked} aria-label={label} className="pcd-pull" />
    </div>
  );
}
