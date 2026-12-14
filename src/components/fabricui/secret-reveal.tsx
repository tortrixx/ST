"use client";

import * as React from "react";
import { Veil } from "@/lib/fabricui/veil";
import { useT } from "@/client/i18n";
import "./secret-reveal.css";

// A layout effect places the cloth before the browser paints (no stand-in
// frame at all when the component appears after the page has loaded); on the
// server it's a plain effect.
const useIsoLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

export type SecretRevealProps = {
  /** What lies under the veil. Mark the parts to hide with `data-veil-cell`. */
  children: React.ReactNode;
  /** Revealed (controlled). Leave out to let the veil keep its own state. */
  revealed?: boolean;
  /** Called when the veil comes off (true) or goes back on (false). */
  onRevealedChange?: (revealed: boolean) => void;
  /** How far past its own box the cloth may be drawn as it's pulled away, px. */
  bleed?: number;
  /** How high the cloth lifts over a hovering pointer, px. */
  lift?: number;
  /** Seconds for the cloth to settle back after a tug that didn't take it off. */
  settle?: number;
  /** The keyboard label for taking the veil off. */
  label?: string;
  className?: string;
};

/**
 * Secret Reveal. A sheer knit veil lies over the content: hover and it lifts
 * over your finger, drag and it slides off behind your hand, click and it's
 * whipped away. Each `data-veil-cell` blurs by how much cloth covers it.
 * Keyboard: Tab to the veil, Enter to reveal.
 */
export function SecretReveal({
  children,
  revealed,
  onRevealedChange,
  bleed = 160,
  lift = 6,
  settle = 1.6,
  label,
  className,
}: SecretRevealProps) {
  const t = useT();
  const resolvedLabel = label ?? t("fabric.secret.reveal");
  const stage = React.useRef<HTMLDivElement>(null);
  const target = React.useRef<HTMLDivElement>(null);
  const veil = React.useRef<Veil | null>(null);
  const [open, setOpen] = React.useState(false);
  const [standIn, setStandIn] = React.useState(true);
  // the latest callback and value, for the engine to call and check against
  const onChange = React.useRef(onRevealedChange);
  const want = React.useRef(revealed);
  useIsoLayoutEffect(() => { onChange.current = onRevealedChange; want.current = revealed; });
  const syncing = React.useRef(false);

  // controlled: show the prop (no onRevealedChange: it's the parent's own value)
  const sync = React.useCallback(() => {
    const v = veil.current, r = want.current;
    if (!v || r === undefined || r === v.revealed) return;
    syncing.current = true;
    if (r) v.reveal(); else v.cover();
    syncing.current = false;
  }, []);

  useIsoLayoutEffect(() => {
    const tgt = target.current!;
    const find = () => [...tgt.querySelectorAll<HTMLElement>("[data-veil-cell]")];
    let cells = find(), back = 0;
    const v = new Veil(stage.current!, tgt, {
      cells,
      bleed,
      lift,
      settle,
      onChange: (r: boolean) => {
        setOpen(r);
        if (syncing.current) return;
        onChange.current?.(r);
        // controlled, and the parent kept its value: back to it
        clearTimeout(back);
        back = window.setTimeout(sync, 0);
      },
    });
    veil.current = v;
    // cells that come (or go) later are blurred by the cloth too
    const mo = new MutationObserver(() => {
      const now = find();
      if (now.length === cells.length && now.every((c, i) => c === cells[i])) return;
      cells = now;
      v.setCells(cells);
    });
    mo.observe(tgt, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-veil-cell"] });
    // the cloth is drawn: it takes over from the stand-in
    const el = stage.current!;
    let t: ReturnType<typeof setTimeout> | undefined;
    // server-rendered (data-ssr survives hydration): the stand-in has been on
    // screen, so the cloth cross-fades over it; rendered here: it never showed
    if (!el.hasAttribute("data-ssr")) {
      el.setAttribute("data-cloth", "");
      setStandIn(false);
    } else {
      el.removeAttribute("data-ssr");
      v.canvas.style.opacity = "0";
      requestAnimationFrame(() => requestAnimationFrame(() => {
        v.canvas.style.opacity = "";
        el.setAttribute("data-cloth", "");
        t = setTimeout(() => setStandIn(false), 320);
      }));
    }
    sync();
    return () => { clearTimeout(t); clearTimeout(back); mo.disconnect(); v.destroy(); };
    // rebuilt only when the cloth's own settings change (revealed is synced below)
  }, [bleed, lift, settle, sync]);

  React.useEffect(() => { sync(); }, [revealed, sync]);

  return (
    <div ref={stage} className={["fui-veil", className].filter(Boolean).join(" ")} data-revealed={open ? "" : undefined}
      // marks markup that came from the server (kept as is by hydration)
      data-ssr={typeof window === "undefined" ? "" : undefined}
      suppressHydrationWarning
    >
      <div ref={target} className="fui-veil__target" tabIndex={-1}>
        {children}
        {standIn && <Creases />}
        {!open && (
          <button type="button" className="fui-veil__btn" aria-label={resolvedLabel} onClick={() => {
            // this button goes once it's revealed: focus moves to what it uncovered first
            target.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
            veil.current?.reveal();
          }} />
        )}
      </div>
    </div>
  );
}

/**
 * The veil's resting creases for the first paint, before the engine runs:
 * the same crease map (Veil.CREASES), raised as a bump map and lit from the
 * same top-left light by an SVG filter, so the stand-in already looks like
 * the cloth that replaces it.
 */
function Creases() {
  const id = React.useId().replace(/:/g, "");
  // one layer for the shaded sides (multiplied in), one for the lit sides (screened on)
  const layer = (k: "s" | "l") => (
    <svg key={k} className={`fui-veil__creases ${k === "s" ? "fui-veil__shade" : "fui-veil__sheen"}`} viewBox="0 0 372 180" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        {Veil.CREASES.map(([u0, v0, , , u2, v2], i) => (
          <linearGradient key={i} id={`${id}${k}t${i}`} gradientUnits="userSpaceOnUse" x1={u0} y1={v0} x2={u2} y2={v2}>
            <stop offset="0" stopOpacity="0" />
            <stop offset="0.5" stopOpacity="1" />
            <stop offset="1" stopOpacity="0" />
          </linearGradient>
        ))}
        <filter id={`${id}${k}`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceAlpha" stdDeviation="3.2" result="h" />
          {/* lit from the cloth's own key light (top left); a flat sheet comes out exactly 0.5, leaving room above it for the lit sides */}
          <feDiffuseLighting in="h" surfaceScale="5" diffuseConstant="0.626" lightingColor="#fff" result="l">
            <feDistantLight azimuth="233" elevation="53" />
          </feDiffuseLighting>
          {k === "s" ? (
            // shadows: 1 − (0.5 − l) × 0.7 (flat stays 1)
            <feComponentTransfer in="l">
              <feFuncR type="linear" slope="0.7" intercept="0.65" />
              <feFuncG type="linear" slope="0.7" intercept="0.65" />
              <feFuncB type="linear" slope="0.7" intercept="0.65" />
            </feComponentTransfer>
          ) : (
            // sheen: only what is brighter than flat
            <feComponentTransfer in="l">
              <feFuncR type="linear" slope="2.4" intercept="-1.2" />
              <feFuncG type="linear" slope="2.4" intercept="-1.2" />
              <feFuncB type="linear" slope="2.4" intercept="-1.2" />
            </feComponentTransfer>
          )}
        </filter>
      </defs>
      <g filter={`url(#${id}${k})`}>
        <rect width="372" height="180" fill="none" />
        {Veil.CREASES.map(([u0, v0, u1, v1, u2, v2, H, w], i) => (
          <path key={i} d={`M${u0},${v0}Q${u1},${v1} ${u2},${v2}`} fill="none" stroke={`url(#${id}${k}t${i})`} strokeWidth={w * 2} strokeLinecap="round" opacity={H / 3.4} />
        ))}
      </g>
    </svg>
  );
  return <>{layer("s")}{layer("l")}</>;
}
