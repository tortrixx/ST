/*
 * calendar-engine.js — the calendar dropdown (calendar.css).
 * Instant CSS-transitioned dropdown without offscreen WebGL canvas overhang.
 */
import { t as translate } from "@/client/i18n/core";

export class CalendarDropdown {
  /**
   * @param {HTMLElement} root the .cal element
   * @param {{ start?: Date | null, end?: Date | null, onChange?: (value: any) => void, mode?: "range" | "single", placeholder?: string, locale?: string }} [options]
   */
  constructor(root, { start, end, onChange, mode = "range", placeholder = translate("fabric.calendar.placeholder"), locale } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.single = mode === "single";
    this.placeholder = placeholder;
    this.locale = locale || (typeof document !== "undefined" && document.documentElement.lang) || "en-US";
    this.today = this.#strip(new Date());
    this.start = start || !this.single ? this.#strip(start ?? this.today) : null;
    this.end = this.start && this.#strip(this.single ? this.start : end ?? this.start);
    this.pending = false;        // true after the first click of a new range
    this.committed = null;       // range to restore if closed mid-pick
    this.view = this.#monthOf(this.start ?? this.today);

    this.trigger = root.querySelector(".cal__trigger");
    this.body = root.querySelector(".cal__body");
    this.shadow = root.querySelector(".cal__shadow");
    this.inner = root.querySelector(".cal__inner");
    this.grid = root.querySelector("[data-grid]");
    this.monthEl = root.querySelector("[data-month]");
    this.labelEl = root.querySelector("[data-label]");
    this.reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.trigger.addEventListener("click", () => this.toggle());
    root.querySelectorAll("[data-step]").forEach(b =>
      b.addEventListener("click", () => this.shiftMonth(+b.dataset.step))
    );
    this.grid.addEventListener("click", e => {
      const btn = e.target.closest(".day");
      if (btn) this.pick(new Date(+btn.dataset.time));
    });
    // Preview the band while choosing the end date (mouse or keyboard)
    const preview = e => {
      const btn = e.target.closest(".day");
      if (btn && this.pending) this.#paint(new Date(+btn.dataset.time));
    };
    this.grid.addEventListener("pointerover", preview);
    this.grid.addEventListener("focusin", preview);
    this.grid.addEventListener("pointerleave", () => this.pending && this.#paint());
    this.grid.addEventListener("keydown", e => this.#onGridKey(e));
    root.querySelectorAll("[data-preset]").forEach(b => b.addEventListener("click", () => {
      const t = this.today;
      this.pick(new Date(t.getFullYear(), t.getMonth(), t.getDate() + +b.dataset.preset));
    }));

    document.addEventListener("pointerdown", e => {
      if (this.isOpen && !root.contains(e.target)) this.close();
    });
    document.addEventListener("keydown", e => {
      // Capture phase: stop Escape from reaching a parent native <dialog> and closing the whole modal.
      if (e.key === "Escape" && this.isOpen) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        this.trigger.focus();
      }
    }, true);

    this.#renderLabel();
    this.#renderGrid();
  }

  get isOpen() { return this.root.hasAttribute("data-open"); }

  get value() { return this.start; }

  open() {
    clearTimeout(this.closeTimer);
    const targetMonth = this.#monthOf(this.start ?? this.today);
    if (this.view.getTime() !== targetMonth.getTime()) {
      this.view = targetMonth;
      this.#renderGrid();
    }
    this.root.setAttribute("data-open", "");
    this.root.setAttribute("data-visible", "");
    this.trigger.setAttribute("aria-expanded", "true");
    this.inner.inert = false;
    if (this.shadow) this.shadow.style.opacity = "1";
    // Move focus into the grid so arrow keys work right away.
    const day =
      this.grid.querySelector('.day[tabindex="0"]') ||
      this.grid.querySelector(".day:not([data-outside])");
    day?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (this.isOpen) this.body?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }

  close() {
    if (this.pending) {
      // Abandoned mid-pick: put the last complete range back
      ({ start: this.start, end: this.end } = this.committed);
      this.pending = false;
      this.#renderLabel();
    }
    this.root.removeAttribute("data-open");
    this.root.removeAttribute("data-visible");
    this.trigger.setAttribute("aria-expanded", "false");
    this.inner.inert = true;
    if (this.shadow) this.shadow.style.opacity = "0";
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  /**
   * (Fabric Kit) Set the value from outside (a controlled component), without
   * calling onChange: a range { start, end }, or a date (single) or null.
   * @param {Date | null | undefined} start
   * @param {Date | null} [end]
   */
  setValue(start, end) {
    this.start = start ? this.#strip(start) : this.single ? null : this.today;
    this.end = this.start && this.#strip(this.single ? this.start : end ?? this.start);
    this.pending = false;
    this.committed = null;
    this.#renderLabel();
    if (!this.isOpen) this.view = this.#monthOf(this.start ?? this.today);
    this.#renderGrid();
  }

  /** (Fabric Kit) Stop timers when the component goes. */
  destroy() {
    clearTimeout(this.closeTimer);
  }

  pick(date) {
    date = this.#strip(date);
    if (this.single) {
      this.start = this.end = date;
      this.onChange?.(date);
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => { this.close(); this.trigger.focus(); }, 220);
    } else if (!this.pending || date < this.start) {
      if (!this.pending) this.committed = { start: this.start, end: this.end };
      this.start = date;
      this.end = null;
      this.pending = true;
    } else {
      this.end = date;
      this.pending = false;
      this.committed = null;
      this.onChange?.({ start: this.start, end: this.end });
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => { this.close(); this.trigger.focus(); }, 220);
    }

    this.#renderLabel();
    const m = this.#monthOf(date);
    if (m.getTime() !== this.view.getTime()) this.shiftMonth(m < this.view ? -1 : 1);
    else this.#paint();
  }

  shiftMonth(dir, focusDay) {
    this.view = new Date(this.view.getFullYear(), this.view.getMonth() + dir, 1);
    this.#renderGrid(focusDay);
    if (!this.reduceMotion) {
      this.grid.getAnimations().forEach(a => a.cancel());
      this.grid.animate(
        [{ opacity: 0, transform: `translateX(${dir * 8}px)` }, { opacity: 1, transform: "none" }],
        { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
      );
    }
  }

  // ---------- helpers ----------
  #strip(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  #monthOf(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  #fmt(d, weekday) { return d.toLocaleDateString(this.locale, { weekday, month: "short", day: "numeric" }); }

  /** Re-render labels after a language switch or placeholder change. */
  setLocale(locale, placeholder) {
    if (locale) this.locale = locale;
    if (placeholder !== undefined) this.placeholder = placeholder;
    this.#renderLabel();
    this.#renderGrid();
  }

  #renderLabel() {
    const el = this.labelEl;
    el.classList.toggle("muted", !this.start);
    if (!this.start) {
      el.textContent = this.placeholder;
    } else if (this.pending) {
      el.innerHTML = "";
      el.append(`${this.#fmt(this.start, "short")} – `);
      const hint = document.createElement("span");
      hint.className = "muted";
      hint.textContent = translate("fabric.calendar.endDate");
      el.append(hint);
    } else if (this.start.getTime() === this.end.getTime()) {
      el.textContent = this.#fmt(this.start, "long");            // "Monday, Dec 15"
    } else if (this.start.getMonth() === this.end.getMonth() && this.start.getFullYear() === this.end.getFullYear()) {
      el.textContent = `${this.#fmt(this.start)} – ${this.end.getDate()}`;   // "Dec 12 – 16"
    } else {
      el.textContent = `${this.#fmt(this.start)} – ${this.#fmt(this.end)}`;  // "Nov 27 – Dec 1"
    }
  }

  #renderGrid(focusDay) {
    const y = this.view.getFullYear(), m = this.view.getMonth();
    this.monthEl.textContent = this.view.toLocaleDateString(this.locale, { month: "long", year: "numeric" });

    const first = new Date(y, m, 1 - new Date(y, m, 1).getDay());
    const frag = document.createDocumentFragment();

    // Always 6 rows so the panel height never jumps between months
    for (let i = 0; i < 42; i++) {
      const d = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "day";
      b.dataset.time = d.getTime();
      b.tabIndex = -1;
      b.setAttribute("aria-label", d.toLocaleDateString(this.locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" }));
      if (d.getMonth() !== m) b.dataset.outside = "";
      if (d.getTime() === this.today.getTime()) b.dataset.today = "";
      const face = document.createElement("span");
      face.className = "day__face";
      face.textContent = d.getDate();
      b.appendChild(face);
      frag.appendChild(b);
    }
    this.grid.replaceChildren(frag);
    this.#paint();

    // Roving tabindex: focus lands on the start date, or the 1st of the month
    const target =
      (focusDay && this.grid.querySelector(`[data-time="${focusDay.getTime()}"]`)) ||
      (this.start && this.grid.querySelector(`.day:not([data-outside])[data-time="${this.start.getTime()}"]`)) ||
      this.grid.querySelector(`.day:not([data-outside])[data-time="${this.today.getTime()}"]`) ||
      this.grid.querySelector(".day:not([data-outside])");
    target.tabIndex = 0;
    if (focusDay) target.focus();
  }

  /** Updates range attributes in place (cheap enough to run on every hover). */
  #paint(hover) {
    for (const b of this.root.querySelectorAll("[data-preset]")) {
      const t = this.today, d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + +b.dataset.preset);
      b.setAttribute("aria-pressed", String(!!this.start && d.getTime() === this.start.getTime()));
    }
    if (this.single) {
      const s = this.start?.getTime() ?? -1;
      for (const b of this.grid.children) b.setAttribute("aria-selected", +b.dataset.time === s);
      return;
    }
    const s = this.start.getTime();
    let e = this.end?.getTime() ?? null;
    let preview = false;
    if (this.pending && hover && hover.getTime() > s) { e = hover.getTime(); preview = true; }

    for (const b of this.grid.children) {
      const t = +b.dataset.time;
      const isStart = t === s;
      const isEnd = e !== null && t === e;
      const span = e !== null && e > s;
      b.setAttribute("aria-selected", isStart || (isEnd && !preview));
      b.toggleAttribute("data-range-start", isStart && span);
      b.toggleAttribute("data-range-end", isEnd && span);
      b.toggleAttribute("data-in-range", span && t > s && t < e);
      b.toggleAttribute("data-preview", preview);
    }
  }

  #onGridKey(e) {
    const btn = e.target.closest(".day");
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (!btn || !(e.key in moves)) return;
    e.preventDefault();
    const cur = new Date(+btn.dataset.time);
    const next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + moves[e.key]);
    if (next.getMonth() !== this.view.getMonth() || next.getFullYear() !== this.view.getFullYear()) {
      this.shiftMonth(next < this.view ? -1 : 1, next);
    } else {
      const target = this.grid.querySelector(`[data-time="${next.getTime()}"]`);
      for (const d of this.grid.children) d.tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
    }
  }
}
