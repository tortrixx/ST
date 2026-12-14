/*
 * pull-cord-engine.js — the Pull Cord engine (components/fabricui/pull-cord.tsx
 * renders the markup and starts it; see pull-cord.css).
 *
 * The cord is a chain of points (Verlet) hanging from its mount, with a heavy
 * bead on the end. Pull the bead down and the cord draws out of the mount
 * against a spring; far enough and the switch clicks over (once per pull). Let
 * go and the mount reels it back in, so the bead bobs up and settles, swaying.
 * A mouse brushing past pushes it. The switch is heard: a latch snapping over
 * as it clicks, a lighter one as the cord goes back up (made in the browser).
 */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const f1 = v => (Math.round(v * 10) / 10).toString();

/** The switch's sound, synthesized: a snap of plastic and a knock of its body; on and off a little apart in pitch. */
class CordSound {
  constructor() { this.ctx = null; }
  #ready() {
    if (this.ctx) return this.ctx.state !== "closed";
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return false;
    const ctx = (this.ctx = new AC());
    this.out = ctx.createGain();
    this.out.gain.value = 0.8;
    this.out.connect(ctx.destination);
    const n = Math.round(ctx.sampleRate * 0.05);
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return true;
  }
  /** Called from a pointer or key press: browsers only let sound start from one. */
  wake() { if (this.#ready() && this.ctx.state === "suspended") this.ctx.resume(); }
  get #live() { return !!this.ctx && this.ctx.state === "running"; }
  /** A short burst of filtered noise: the snap. */
  #snap(t, freq, q, gain, len) {
    const { ctx } = this, src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noise;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = q;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0005, t + len);
    src.connect(bp).connect(g).connect(this.out);
    src.start(t, Math.random() * 0.02);
    src.stop(t + len + 0.01);
  }
  /** A falling tone: the switch's body knocked. */
  #knock(t, from, to, gain, len) {
    const { ctx } = this, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + len * 0.7);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, t + len);
    o.connect(g).connect(this.out);
    o.start(t); o.stop(t + len + 0.01);
  }
  /** The latch going over: on is a touch brighter than off. */
  click(on) {
    if (!this.#live) return;
    const t = this.ctx.currentTime + 0.002, k = on ? 1 : 0.86;
    this.#snap(t, 3400 * k, 4, 0.3, 0.02);
    this.#snap(t + 0.007, 6200 * k, 7, 0.1, 0.012);
    this.#knock(t, 520 * k, 170, 0.2, 0.06);
  }
  /** The cord let back in: the latch's spring, lighter. */
  release() {
    if (!this.#live) return;
    const t = this.ctx.currentTime + 0.002;
    this.#snap(t, 2600, 5, 0.11, 0.014);
    this.#knock(t, 380, 160, 0.06, 0.04);
  }
  close() { this.ctx?.close?.(); this.ctx = null; }
}

export class PullCord {
  static N = 16;       // points along the cord
  static HZ = 240;     // physics steps a second
  static G = 2400;     // gravity, px/s²
  static CLICK = 22;   // how far it's drawn out of its mount before the switch clicks, px
  static GIVE = 60;    // the most it gives, however hard it's pulled

  /**
   * @param {HTMLElement} root  the .pcd element
   * @param {{ length?: number, sound?: boolean, onChange?: (on: boolean) => void }} [options]
   */
  constructor(root, { length = 140, sound = true, onChange } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.length = length;
    this.sound = sound;
    this.audio = new CordSound();
    this.btn = /** @type {HTMLButtonElement} */ (root.querySelector(".pcd-pull"));
    this.cord = root.querySelector(".pcd-cord");
    this.twist = root.querySelector(".pcd-twist");
    this.hit = root.querySelector(".pcd-hit");
    this.reduce = matchMedia("(prefers-reduced-motion: reduce)");

    const N = PullCord.N;
    this.x = new Float32Array(N); this.y = new Float32Array(N);
    this.ox = new Float32Array(N); this.oy = new Float32Array(N);
    this.im = new Float32Array(N).fill(1);
    this.#rest();

    this.ext = 0; this.ev = 0;   // how far the cord's drawn out of its mount, and how fast
    this.grab = null;            // the pointer holding it
    this.auto = null;            // a pull made for it (a click, Enter, Space)
    this.clicked = false;        // this pull has flipped the switch already
    this.raf = 0; this.last = 0; this.acc = 0;
    this.rect = null; this.mouse = null;
    this.frame = this.frame.bind(this);

    for (const el of [this.btn, this.hit]) el?.addEventListener("pointerdown", e => this.#down(/** @type {PointerEvent} */ (e)));
    root.addEventListener("pointermove", e => this.#move(e));
    root.addEventListener("pointerup", e => this.#up(e));
    root.addEventListener("pointercancel", e => this.#up(e));
    // a click that isn't the end of a press (Enter, Space, a screen reader) pulls it
    this.btn.addEventListener("click", () => {
      if (this.pressed) { this.pressed = false; return; }
      if (this.sound) this.audio.wake();
      this.#pull();
    });
    document.addEventListener("pointermove", e => this.#brush(e), { passive: true });
    const lost = () => { this.rect = null; };
    addEventListener("scroll", lost, { passive: true, capture: true });
    addEventListener("resize", lost, { passive: true });
    this.#draw();
  }

  get checked() { return this.btn.getAttribute("aria-checked") === "true"; }

  /** @param {{ sound?: boolean }} options */
  set({ sound } = {}) {
    if (sound !== undefined) this.sound = sound;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.dead = true;
    this.audio.close();
  }

  /** Hanging straight down, still. */
  #rest() {
    const N = PullCord.N, L = this.length;
    for (let i = 0; i < N; i++) {
      this.x[i] = this.ox[i] = 0;
      this.y[i] = this.oy[i] = (L * i) / (N - 1);
    }
    this.im[0] = 0;          // tied to the mount
    this.im[N - 1] = 0.12;   // the bead, heavier than the cord
  }

  // ------------------------------------------------------------ input

  /** Where the cord hangs from (the mount), on screen. */
  #anchor() {
    if (!this.rect) this.rect = this.root.getBoundingClientRect();
    return { x: this.rect.left + this.rect.width / 2, y: this.rect.top };
  }

  #down(e) {
    if (e.button !== 0 || this.grab) return;
    e.preventDefault();
    this.rect = null;
    const a = this.#anchor(), N = PullCord.N, px = e.clientX - a.x, py = e.clientY - a.y;
    // held where it was taken: the bead keeps its offset from the finger (no jump)
    this.grab = { id: e.pointerId, dx: this.x[N - 1] - px, dy: this.y[N - 1] - py, sx: e.clientX, sy: e.clientY, moved: false, tx: this.x[N - 1], ty: this.y[N - 1] };
    this.pressed = e.currentTarget === this.btn;
    /** @type {Element} */ (e.currentTarget).setPointerCapture(e.pointerId);
    this.auto = null;
    this.clicked = false;
    this.root.setAttribute("data-held", "");
    if (this.sound) this.audio.wake();
    this.#kick();
  }

  #move(e) {
    const g = this.grab;
    if (!g || e.pointerId !== g.id) return;
    const a = this.#anchor();
    g.tx = e.clientX - a.x + g.dx; g.ty = e.clientY - a.y + g.dy;
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 4) g.moved = true;
    this.#kick();
  }

  #up(e) {
    const g = this.grab;
    if (!g || e.pointerId !== g.id) return;
    this.grab = null;
    this.root.removeAttribute("data-held");
    // the click that ends a press on the bead comes straight after; one that ends off it never does
    setTimeout(() => { this.pressed = false; });
    this.im[PullCord.N - 1] = 0.12;
    // a tap on the bead: it's pulled for you
    if (!g.moved && !this.clicked && e.type === "pointerup") { this.#pull(); return; }
    if (this.clicked && this.sound) this.audio.release();
    this.clicked = false;
    if (this.reduce.matches) { this.ext = this.ev = 0; this.#rest(); }
    this.#kick();
  }

  /** A pull made for it: down past the click, a moment held, let go. */
  #pull() {
    if (this.grab) return;
    this.auto = { t: 0, x0: this.x[PullCord.N - 1] };
    this.clicked = false;
    this.#kick();
  }

  /** A mouse passing through the cord pushes it along. */
  #brush(e) {
    if (e.pointerType !== "mouse" || this.grab || this.reduce.matches) return;
    const last = this.mouse, now = performance.now();
    this.mouse = { x: e.clientX, y: e.clientY, t: now };
    if (!last) return;
    const a = this.#anchor(), r = this.rect;
    if (e.clientX < r.left - 40 || e.clientX > r.right + 40 || e.clientY < r.top - 10 || e.clientY > r.bottom + this.ext + 40) return;
    // the pointer's speed, px/s
    const dt = Math.max(4, now - last.t) / 1000;
    const vx = clamp((e.clientX - last.x) / dt, -1600, 1600), vy = clamp((e.clientY - last.y) / dt, -1600, 1600);
    if (!vx && !vy) return;
    const px = e.clientX - a.x, py = e.clientY - a.y, step = 1 / PullCord.HZ;
    let hit = false;
    for (let i = 1; i < PullCord.N; i++) {
      const d = Math.hypot(this.x[i] - px, this.y[i] - py);
      if (d > 18) continue;
      // a share of the pointer's speed (a Verlet point's speed is how far it moved last step)
      const k = (1 - d / 18) * 0.35 * (i === PullCord.N - 1 ? 0.6 : 1);
      this.ox[i] -= vx * k * step;
      this.oy[i] -= vy * k * 0.4 * step;
      hit = true;
    }
    if (hit) this.#kick();
  }

  #toggle() {
    const on = !this.checked;
    this.btn.setAttribute("aria-checked", String(on));
    if (this.sound) this.audio.click(on);
    try { navigator.vibrate?.(8); } catch { /* no buzz */ }
    this.onChange?.(on);
  }

  // ------------------------------------------------------------ motion

  #kick() {
    if (this.raf || this.dead) return;
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  frame(now) {
    this.raf = 0;
    if (this.dead) return;
    const h = 1 / PullCord.HZ;
    this.acc += Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    while (this.acc >= h) { this.acc -= h; this.#step(h); }
    this.#draw();
    if (!this.#still()) this.raf = requestAnimationFrame(this.frame);
  }

  #step(h) {
    const N = PullCord.N, L = this.length, { x, y, ox, oy, im } = this, B = N - 1;
    const { CLICK, GIVE } = PullCord;

    // where the bead is held, if it is: drawn out of the mount against a spring, harder the further it goes
    let hx = 0, hy = 0, held = false;
    if (this.grab) {
      const { tx, ty } = this.grab, r = Math.hypot(tx, ty) || 1;
      const e = r > L ? GIVE * (1 - Math.exp(-(r - L) / GIVE)) : 0;
      hx = (tx * (L + e)) / r; hy = (ty * (L + e)) / r;
      this.ext = e; this.ev = 0; held = true;
    } else if (this.auto) {
      const a = this.auto, k = Math.min(1, (a.t += h) / 0.13), e = (CLICK + 5) * (1 - (1 - k) ** 3);
      hx = a.x0 * (1 - k); hy = L + e;
      this.ext = e; this.ev = 0; held = true;
      if (a.t > 0.2) {
        if (this.clicked && this.sound) this.audio.release();
        this.auto = null; this.clicked = false; held = false;
        if (this.reduce.matches) { this.ext = this.ev = 0; this.#rest(); return; }
      }
    } else {
      // let go: the mount reels the cord back in (it takes up the slack, bobbing once)
      this.ev += (400 * -this.ext - 2 * 0.75 * 20 * this.ev) * h;
      this.ext = Math.max(-3, this.ext + this.ev * h);
    }
    // the switch clicks once a pull goes far enough, and is ready again once the cord's back in
    if (held && !this.clicked && this.ext >= CLICK) { this.clicked = true; this.#toggle(); }
    if (held && this.clicked && this.ext < CLICK * 0.4 && this.grab) this.clicked = false;

    // the cord: Verlet, a little air to slow it
    const g = PullCord.G * h * h, damp = 0.9974;
    for (let i = 1; i < N; i++) {
      if (i === B && held) continue;
      const vx = (x[i] - ox[i]) * damp, vy = (y[i] - oy[i]) * damp;
      ox[i] = x[i]; oy[i] = y[i];
      x[i] += vx; y[i] += vy + g;
    }
    if (held) { ox[B] = x[B]; oy[B] = y[B]; x[B] = hx; y[B] = hy; im[B] = 0; } else im[B] = 0.12;

    // each link keeps its length (the cord out of the mount, shared along it)
    const seg = (L + this.ext) / (N - 1);
    for (let it = 0; it < 14; it++) {
      for (let i = 0; i < B; i++) {
        const w = im[i] + im[i + 1];
        if (!w) continue;
        const dx = x[i + 1] - x[i], dy = y[i + 1] - y[i], d = Math.hypot(dx, dy) || 1e-6, k = (d - seg) / d / w;
        x[i] += dx * k * im[i]; y[i] += dy * k * im[i];
        x[i + 1] -= dx * k * im[i + 1]; y[i + 1] -= dy * k * im[i + 1];
      }
    }
  }

  #still() {
    if (this.grab || this.auto || Math.abs(this.ext) > 0.05 || Math.abs(this.ev) > 0.5) return false;
    for (let i = 1; i < PullCord.N; i++)
      if (Math.abs(this.x[i] - this.ox[i]) > 0.004 || Math.abs(this.y[i] - this.oy[i]) > 0.004) return false;
    return true;
  }

  /** The cord, a smooth line through its points; the bead on the end, along its last link. */
  #draw() {
    const N = PullCord.N, { x, y } = this, B = N - 1;
    let d = `M${f1(x[0])} ${f1(y[0])}`;
    for (let i = 1; i < B; i++) d += `Q${f1(x[i])} ${f1(y[i])} ${f1((x[i] + x[i + 1]) / 2)} ${f1((y[i] + y[i + 1]) / 2)}`;
    d += `L${f1(x[B])} ${f1(y[B])}`;
    for (const p of [this.cord, this.twist, this.hit]) p?.setAttribute("d", d);
    // the twist runs out of the mount as the cord's drawn out
    if (this.twist) this.twist.style.strokeDashoffset = f1(-this.ext);
    const a = Math.atan2(x[B] - x[B - 1], y[B] - y[B - 1]);
    this.btn.style.transform = `translate(${f1(x[B])}px, ${f1(y[B])}px) rotate(${(-a).toFixed(4)}rad)`;
  }
}
