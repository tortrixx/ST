/*
 * dialog-engine.js — Dialog (dialog.css). Moved out of dialog.html so it can be used anywhere.
 */
import { ClothDrop } from "./cloth-drop";

/**
 * Dialog: modal. Opens from its trigger; focus starts on the safe action
 * and stays inside (Tab wraps); Escape or a backdrop click closes; focus
 * goes back to the trigger. The panel is centred with CSS and uses the
 * lightweight (no-WebGL) path so the focus call runs on a visible panel.
 */
export class Dialog {
  /**
   * @param {HTMLElement} root  the .dlg element
   * @param {{ trigger: HTMLElement, backdrop: HTMLElement, onClose?: (reason: string) => void }} options
   */
  constructor(root, { trigger, backdrop, onClose }) {
    Object.assign(this, { root, trigger, backdrop, onClose });
    this.inner = root.querySelector(".dlg__inner");
    this.veil = new ClothDrop({
      root,
      body: root.querySelector(".dlg__body"),
      inner: this.inner,
      stage: root.querySelector(".dlg__cloth"),
      canvas: root.querySelector(".dlg__cloth canvas"),
      tuck: 0,
      cssTransition: true,
    });
    this.veil.prerender();
    this.keyHandler = (e) => this.#onKey(e);

    trigger.addEventListener("click", () => this.open());
    backdrop.addEventListener("click", () => this.close("dismiss"));
    // any [data-close] button, including ones that arrive later, closes it with its reason
    root.addEventListener("click", e => { const b = /** @type {HTMLElement} */ (e.target).closest("[data-close]"); if (b instanceof HTMLElement && root.contains(b)) this.close(b.dataset.close); });
    document.addEventListener("keydown", this.keyHandler);
  }

  get isOpen() { return this.root.hasAttribute("data-open"); }

  open() {
    if (this.isOpen) return;
    this.root.setAttribute("data-open", "");
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.backdrop.dataset.state = "open";
    this.inner.inert = false;
    this.#setBackgroundInert(true);
    this.veil.pop();
    // the safe choice gets focus first
    // (or its first button, if it has no cancel)
    /** @type {HTMLElement | null} */ (this.root.querySelector('[data-close="cancel"]') || this.root.querySelector("button:not([disabled])"))?.focus({ preventScroll: true });
  }

  close(reason = "dismiss") {
    if (!this.isOpen) return;
    this.root.removeAttribute("data-open");
    this.root.removeAttribute("role");
    this.root.removeAttribute("aria-modal");
    this.backdrop.dataset.state = "closed";
    this.inner.inert = true;
    this.veil.unpop();
    this.#setBackgroundInert(false);
    this.trigger.focus({ preventScroll: true });
    this.onClose?.(reason);
  }

  /** Make everything outside the dialog's ancestor chain inert while open (a11y: true modal). */
  #setBackgroundInert(on) {
    if (on) {
      this._inerted = [];
      let node = this.root;
      while (node && node !== document.body) {
        const parent = node.parentElement;
        if (!parent) break;
        for (const sib of Array.from(parent.children)) {
          if (sib === node || sib === this.backdrop || sib === this.root) continue;
          if (sib instanceof HTMLElement && !sib.inert) {
            sib.inert = true;
            this._inerted.push(sib);
          }
        }
        node = parent;
      }
    } else {
      for (const el of this._inerted ?? []) el.inert = false;
      this._inerted = [];
    }
  }

  destroy() {
    document.removeEventListener("keydown", this.keyHandler);
    this.#setBackgroundInert(false);
  }

  #onKey(e) {
    if (!this.isOpen) return;
    if (e.key === "Escape") { e.preventDefault(); this.close("dismiss"); return; }
    if (e.key !== "Tab") return;
    // keep focus inside
    const f = [...this.root.querySelectorAll("button:not([disabled])")];
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && (i <= 0)) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  }
}
