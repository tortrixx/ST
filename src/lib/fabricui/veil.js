import { Dither } from "./dither";

/*
 * veil.js — Fabric Kit's sheer knit veil, laid over something secret. The
 * Secret Reveal component (components/fabricui/secret-reveal.tsx) hands it
 * its elements; this simulates and draws the cloth.
 *
 *   const veil = new Veil(stage, target, { cells, onChange: revealed => … });
 *   veil.reveal();   // whip it off
 *   veil.cover();    // let it float back down
 *
 * One piece of real cloth, simulated live (position-based dynamics: a grid of
 * particles held by stretch, shear and bend constraints) and lying on the
 * card under gravity. It's laid a few percent short, so it rests in soft
 * wrinkles. Hover and it lifts over your finger; press and the pinch rises;
 * drag and it slides off the card behind your hand, folding over itself;
 * click and it's whipped away. Let go before it's off and it eases back.
 *
 * Drawn in WebGL as a sheer knit: a fine weave of loops you can see through,
 * denser where the cloth is tilted or folded, sheerer where it's stretched,
 * with a satin sheen and the library's dithered fold shadows. What's under it
 * (the cells) is blurred in proportion to how much cloth lies over each one,
 * so a word sharpens the moment the veil slides off it.
 */
export class Veil {
  static SP = 7;            // particle spacing, px
  static SLACK = 1;         // (stretch reference for the shader)
  static SLACK_Y = 1;
  // the creases it rests in: [u0,v0, u1,v1, u2,v2, height, width] on a 372×180 cloth
  // (each a soft ridge along a curve, tapering off at both ends)
  static CREASES = [
    [18, 156, 118, 96, 236, 16, 3.4, 5],
    [146, 178, 236, 118, 354, 92, 2.8, 4.6],
    [258, 8, 300, 70, 366, 124, 2.4, 4.2],
    [8, 38, 58, 58, 112, 28, 2, 4],
    [52, 178, 82, 146, 150, 140, 1.8, 3.8],
  ];
  static PAD = 10;          // overhang past the target, px
  static G = 1500;          // gravity into the card, px/s²
  static F = 900;           // perspective, px
  static ITERS = 10;        // constraint passes per substep
  static HZ = 120;          // simulation rate
  static LIFT = 24;         // how high a pinch rises, px
  static HOVER = 6;         // how high a hovering finger lifts the cloth, px
  static TIP = 9;           // … and how wide the fingertip is
  static HOME = 0.3;        // holds it where it's laid, per substep
  static RETURN = 1.6;      // s for that hold to build back up after it's let go
  static THICK = 3.2;       // a layer of cloth lying on another, px
  static FRICTION = 0.1;   // card friction, per substep
  static BEND = 0.22;       // bend stiffness: broad, soft folds rather than crumples

  /**
   * @param {HTMLElement} stage the area the cloth moves in (it takes the pointer)
   * @param {HTMLElement} target what the cloth lies over
   * @param {{ cells?: HTMLElement[], onChange?: (revealed: boolean) => void, canvasClass?: string, bleed?: number, lift?: number, settle?: number }} [options]
   */
  constructor(stage, target, { cells = [], onChange = () => {}, canvasClass = "", bleed = 0, lift = Veil.HOVER, settle = Veil.RETURN } = {}) {
    this.stage = stage;
    this.lift = lift;             // how high a hovering finger lifts the cloth, px
    this.settle = settle;         // s for the cloth to settle back after a tug
    this.bleed = bleed;           // how far past the stage the cloth may be drawn, px
    this.ac = new AbortController();
    this.sig = { signal: this.ac.signal };
    this.target = target;
    this.cells = cells;
    this.onChange = onChange;
    this.state = "covered";     // covered | leaving | off
    this.alpha = 1;
    this.fade = null;           // { from, to, t, ms }
    this.grab = null;
    this.drive = null;          // scripted pull: whip or throw
    this.home = Veil.HOME;
    this.hov = { on: false, h: 0, x: 0, y: 0, tx: 0, ty: 0 };
    this.ptr = { x: 0, y: 0, px: 0, py: 0, hist: [] };
    this.running = false;
    this.still = 0;
    this.reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.canvas = document.createElement("canvas");
    this.canvas.className = canvasClass;
    Object.assign(this.canvas.style, { position: "absolute", pointerEvents: "none", zIndex: 2 });
    stage.appendChild(this.canvas);
    const gl = this.canvas.getContext("webgl2", { antialias: true, premultipliedAlpha: true, alpha: true, depth: true });
    if (!gl) { this.gl = null; this.#noGL(); return; }
    this.gl = gl;

    this.#layout();
    this.#build();
    this.#initGL();
    this.ro = new ResizeObserver(() => this.#relayout());
    // the theme switched (on the page, or a wrapper above this): the cloth's colour comes from the theme, so draw it again
    this.themes = new MutationObserver(recs => { if (recs.some(r => r.target.contains(this.canvas))) this.#kick(); });
    this.themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"], subtree: true });
    this.ro.observe(stage);
    // (Fabric Kit) the cloth settles onto the text a few milliseconds at a time, so mounting it
    // never stalls the page; the words stay frosted (their CSS default) and the cloth fades in once laid
    this.warming = true;
    Object.assign(this.canvas.style, { opacity: 0, transition: "opacity 300ms ease" });
    this.#warm().then(() => {
      if (this.dead) return;
      this.warming = false;
      this.canvas.style.opacity = "";
      this.#events();
      this.#relayout();
    });
  }

  /** stop everything and take the canvas away (call when it leaves the page) */
  destroy() {
    this.themes?.disconnect();
    this.dead = true;
    this.running = false;
    this.ac.abort();
    this.ro?.disconnect();
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }

  get revealed() { return this.state !== "covered"; }

  /** (Fabric Kit) The cells changed (one mounted later, say): each is blurred by the cloth as it lies now. */
  setCells(cells) {
    this.cells = cells;
    if (!this.gl) { for (const c of cells) c.style.setProperty("--veil", this.state === "covered" ? 1 : 0); return; }
    this.#relayout();
  }

  reveal() {
    if (this.state !== "covered") return;
    if (this.reduce) return this.#leave(null);
    // it peels: the top hem lifts, rolls forward over the cloth below and is
    // drawn down past the bottom edge and off the card, so the phrase
    // uncovers from the top row down
    const i = this.#idx(Math.round(this.nx * 0.5), 0);
    this.#grabAt(i);
    const g = this.grab, { p, r, nx, n, prio } = this;
    g.idx = []; g.w = []; g.o = [];
    for (let x = 0; x < nx; x++) {
      const k = this.#idx(x, 0), u = Math.abs(x / (nx - 1) - 0.5) * 2;
      // held firmest in the middle of the hem: the corners lag and curl
      g.idx.push(k); g.w.push(0.16 + 0.5 * (1 - u) ** 1.5);
      g.o.push((p[3 * k] - g.x) * 0.94, p[3 * k + 1] - g.y, 0);
    }
    // the peeled part lies over what it's peeled from
    for (let k = 0; k < n; k++) prio[k] = -(r[2 * k + 1] - this.oy);
    const D = 2 * this.ch + 140;
    this.drive = { kind: "whip", ease: "peel", t: 0, ms: 1050, x0: g.x, y0: g.y, dx: 0, dy: D, fadeAt: 0.55 };
    this.#leave(this.drive);
  }

  cover() {
    if (this.state === "covered") return;
    this.pinY = null;
    this.grab = null;
    this.drive = null;
    this.state = "covered";
    this.home = Veil.HOME;
    this.homeT = 1;
    const { p, q, r, n, nx } = this;
    if (this.reduce) {
      p.set(this.rest); q.set(this.rest);
    } else {
      // dropped from a little above, one side first, so it lands like a sheet
      for (let i = 0; i < n; i++) {
        const u = (i % nx) / (nx - 1);
        const z = 70 + 46 * u + 6 * Math.sin(u * 7 + (i / nx) * 0.4);
        p[3 * i] = r[2 * i]; p[3 * i + 1] = r[2 * i + 1]; p[3 * i + 2] = z;
        q[3 * i] = p[3 * i]; q[3 * i + 1] = p[3 * i + 1]; q[3 * i + 2] = z + 2.2;
      }
    }
    this.pp.set(p);
    this.fade = { from: 0, to: 1, t: 0, ms: this.reduce ? 180 : 260 };
    this.alpha = 0;
    this.onChange(false);
    this.#kick();
  }

  // ------------------------------------------------------------ layout

  #layout() {
    const s = this.stage.getBoundingClientRect();
    const t = this.target.getBoundingClientRect();
    this.W = s.width; this.H = s.height;
    this.ox = t.left - s.left - Veil.PAD;
    this.oy = t.top - s.top - Veil.PAD;
    this.cw = t.width + 2 * Veil.PAD;
    this.ch = t.height + 2 * Veil.PAD;
    this.cx = this.ox + this.cw / 2;
    this.cy = this.oy + this.ch / 2;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const b = this.bleed;
    this.canvas.width = Math.round((this.W + 2 * b) * this.dpr);
    this.canvas.height = Math.round((this.H + 2 * b) * this.dpr);
    this.canvas.style.width = this.W + 2 * b + "px";
    this.canvas.style.height = this.H + 2 * b + "px";
    this.canvas.style.left = -b + "px";
    this.canvas.style.top = -b + "px";
    this.cellAt = this.cells.map(c => {
      const b = c.getBoundingClientRect();
      return [b.left - s.left + b.width / 2, b.top - s.top + b.height / 2, c, -1];
    });
  }

  #relayout() {
    if (!this.p || this.warming) return;
    const ox = this.ox, oy = this.oy;
    this.#layout();
    const dx = this.ox - ox, dy = this.oy - oy;
    if (dx || dy) {
      const { p, q, r, rest, n } = this;
      for (let i = 0; i < n; i++) {
        p[3 * i] += dx; p[3 * i + 1] += dy; q[3 * i] += dx; q[3 * i + 1] += dy;
        rest[3 * i] += dx; rest[3 * i + 1] += dy;
        this.pp[3 * i] += dx; this.pp[3 * i + 1] += dy;
        r[2 * i] += dx; r[2 * i + 1] += dy;
      }
    }
    this.#draw();
    this.#kick();
  }

  // ------------------------------------------------------------ cloth

  #idx(i, j) { return j * this.nx + i; }

  #build() {
    const nx = (this.nx = Math.round(this.cw / Veil.SP) + 1);
    const ny = (this.ny = Math.round(this.ch / Veil.SP) + 1);
    const n = (this.n = nx * ny);
    this.sx = this.cw / (nx - 1);
    this.sy = this.ch / (ny - 1);
    this.p = new Float32Array(3 * n);
    this.q = new Float32Array(3 * n);
    this.r = new Float32Array(2 * n);     // where it's laid on the card
    this.rz = new Float32Array(n);        // … and its resting rucks
    this.fl = new Float32Array(n);        // floor under each particle (the card, a finger, the cloth under it)
    this.cl = new Float32Array(n).fill(Infinity); // ceiling (the cloth over it)
    this.prio = new Float32Array(n);      // which lies on top where it overlaps itself
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = this.#idx(i, j), x = this.ox + i * this.sx, y = this.oy + j * this.sy;
      this.r[2 * k] = x; this.r[2 * k + 1] = y;
      const z = this.#crease(i * this.sx * 372 / this.cw, j * this.sy * 180 / this.ch);
      this.rz[k] = z;
      this.p[3 * k] = x; this.p[3 * k + 1] = y; this.p[3 * k + 2] = z;
    }
    this.q.set(this.p);
    // constraints: stretch, shear, bend
    const c = [];
    // lengths from the resting shape, so at rest nothing pulls
    const P = this.p;
    const add = (a, b, k) => c.push(a, b, Math.hypot(P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]), k);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = this.#idx(i, j);
      if (i + 1 < nx) add(k, k + 1, 1);
      if (j + 1 < ny) add(k, k + nx, 1);
      if (i + 1 < nx && j + 1 < ny) add(k, k + nx + 1, 0.5);
      if (i > 0 && j + 1 < ny) add(k, k + nx - 1, 0.5);
      if (i + 2 < nx) add(k, k + 2, Veil.BEND);
      if (j + 2 < ny) add(k, k + 2 * nx, Veil.BEND);
    }
    this.C = new Float32Array(c);
    this.Ci = new Int32Array(c.length / 4 * 2);
    for (let m = 0; m < c.length / 4; m++) { this.Ci[2 * m] = c[4 * m]; this.Ci[2 * m + 1] = c[4 * m + 1]; }
    // self-collision hash
    this.hcell = Veil.SP * 1.1;
    this.head = new Int32Array(4096);
    this.next = new Int32Array(n);
    // render mesh: the particle grid, smoothed 2× (Catmull-Rom)
    this.ux = 2 * nx - 1; this.uy = 2 * ny - 1;
    this.U = new Float32Array(3 * this.ux * this.uy);
    this.T = new Float32Array(3 * this.ux * ny);
    this.V = new Float32Array(9 * this.ux * this.uy);
    this.pp = new Float32Array(3 * n);    // the step before (drawn in between, by the clock)
    this.rp = new Float32Array(3 * n);
  }

  // the resting shape at (u, v): the highest crease there, over a faint swell
  #crease(u, v) {
    let z = 0.5 + 0.35 * Math.sin(u * 0.03 + v * 0.02);
    for (const [u0, v0, u1, v1, u2, v2, H, w] of Veil.CREASES) {
      let bd = Infinity, bt = 0;
      for (let s = 0; s <= 32; s++) {
        const t = s / 32, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
        const x = a * u0 + b * u1 + c * u2, y = a * v0 + b * v1 + c * v2;
        const d = (x - u) ** 2 + (y - v) ** 2;
        if (d < bd) { bd = d; bt = t; }
      }
      z = Math.max(z, H * Math.sin(Math.PI * bt) ** 0.6 * Math.exp(-bd / (2 * w * w)));
    }
    return z;
  }

  // settle into its resting wrinkles before anyone sees it
  async #warm() {
    for (let s = 0; s < 240; ) {
      const until = performance.now() + 6;
      while (s < 240 && performance.now() < until) { this.#step(1 / Veil.HZ); s++; }
      if (s < 240) { await new Promise(r => setTimeout(r, 0)); if (this.dead) return; }
    }
    for (let i = 0; i < 3 * this.n; i++) this.q[i] = this.p[i];
    this.rest = new Float32Array(this.p);
    this.pp.set(this.p);
    this.#cover01();
    this.#draw();
  }

  #step(h) {
    const { p, q, r, fl, cl, n, C, Ci } = this;
    const g = Veil.G * h * h;
    for (let i = 0; i < n; i++) {
      const a = 3 * i;
      const vx = (p[a] - q[a]) * 0.997, vy = (p[a + 1] - q[a + 1]) * 0.997, vz = (p[a + 2] - q[a + 2]) * 0.986;
      q[a] = p[a]; q[a + 1] = p[a + 1]; q[a + 2] = p[a + 2];
      p[a] += vx; p[a + 1] += vy; p[a + 2] += vz - g;
    }
    // what holds it up: its own creases wherever it still lies where it was
    // laid (so a pinch only smooths the cloth it actually moves, and at rest
    // nothing moves), and a fingertip under it while you hover
    const hv = this.hov, rz = this.rz;
    const tip = Veil.TIP, tip2 = tip * tip;
    for (let i = 0; i < n; i++) {
      const ex = p[3 * i] - r[2 * i], ey = p[3 * i + 1] - r[2 * i + 1];
      const k = Math.min(1, Math.max(0, 1 - (Math.sqrt(ex * ex + ey * ey) - 3) / 12));
      let f = rz[i] * k * k * (3 - 2 * k);
      if (hv.h > 0.01) {
        const dx = p[3 * i] - hv.x, dy = p[3 * i + 1] - hv.y, d2 = dx * dx + dy * dy;
        if (d2 < tip2) { const t = 1 - Math.sqrt(d2) / tip; f = Math.max(f, hv.h * t * (2 - t)); }
      }
      fl[i] = f;
    }
    const G = this.grab;
    if (G || this.drive || this.homeT < 1) this.#layers();
    else cl.fill(Infinity);
    const m = C.length / 4;
    for (let it = 0; it < Veil.ITERS; it++) {
      for (let c = 0; c < m; c++) {
        const a = 3 * Ci[2 * c], b = 3 * Ci[2 * c + 1];
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-6) continue;
        const L = C[4 * c + 2];
        const f = ((d - L) / d) * 0.5 * C[4 * c + 3];
        p[a] += dx * f; p[a + 1] += dy * f; p[a + 2] += dz * f;
        p[b] -= dx * f; p[b + 1] -= dy * f; p[b + 2] -= dz * f;
      }
      if (G) {
        for (let k = 0; k < G.idx.length; k++) {
          const a = 3 * G.idx[k], w = G.w[k];
          p[a] += (G.x + G.o[3 * k] - p[a]) * w;
          p[a + 1] += (G.y + G.o[3 * k + 1] - p[a + 1]) * w;
          p[a + 2] += (G.z + G.o[3 * k + 2] - p[a + 2]) * w;
        }
      }
      for (let i = 0; i < n; i++) {
        const z = p[3 * i + 2];
        if (z < fl[i]) p[3 * i + 2] = fl[i];
        else if (z > cl[i]) p[3 * i + 2] = cl[i];
      }
    }
    if (this.pinY != null) {
      const y0 = this.pinY;
      for (let i = 0; i < n; i++) {
        if (r[2 * i + 1] < y0) continue;
        p[3 * i] += (r[2 * i] - p[3 * i]) * 0.3;
        p[3 * i + 1] += (r[2 * i + 1] - p[3 * i + 1]) * 0.3;
      }
    }
    if (this.home > 0.0005) {
      const k = this.home;
      // round a hovering finger the cloth is let go, so it gathers in toward
      // the tip and hangs off it in folds instead of stretching into a dome
      const lift = hv.h / this.lift, s2 = 1 / (2 * 20 * 20);
      for (let i = 0; i < n; i++) {
        let w = k;
        if (lift > 0.01) {
          const dx = r[2 * i] - hv.x, dy = r[2 * i + 1] - hv.y;
          w *= 1 - 0.6 * lift * Math.exp(-(dx * dx + dy * dy) * s2);
        }
        p[3 * i] += (r[2 * i] - p[3 * i]) * w;
        p[3 * i + 1] += (r[2 * i + 1] - p[3 * i + 1]) * w;
      }
    }
    // lying on the card: it grips
    const mu = 1 - Veil.FRICTION;
    for (let i = 0; i < n; i++) {
      const a = 3 * i;
      if (p[a + 2] < fl[i]) p[a + 2] = fl[i];
      if (p[a + 2] <= fl[i] + 0.05) {
        p[a] = q[a] + (p[a] - q[a]) * mu;
        p[a + 1] = q[a + 1] + (p[a + 1] - q[a + 1]) * mu;
      }
    }
  }

  // cloth folded over itself lies on itself, and never passes through.
  // Which layer is on top is decided once, when it's picked up: the nearer a
  // bit of cloth is (in the weave) to where it's held, the higher it lies, so
  // the order never flips mid-drag (a flip is what reads as a glitch). Each
  // particle then rests a thread's width above a smooth, weighted average of
  // the cloth under it, and stays a thread's width under the cloth above it.
  #layers() {
    const { q, fl, cl, prio, n, nx, head, next } = this;
    const cs = this.hcell, R = Veil.SP * 1.6, R2 = R * R, s2 = 1 / (2 * (Veil.SP * 0.75) ** 2);
    const TH = Veil.THICK;
    head.fill(-1);
    const key = (gx, gy) => ((gx * 73856093) ^ (gy * 19349663)) & 4095;
    for (let i = 0; i < n; i++) {
      const h = key(Math.floor(q[3 * i] / cs), Math.floor(q[3 * i + 1] / cs));
      next[i] = head[h]; head[h] = i;
    }
    const span = Math.ceil(R / cs);
    for (let i = 0; i < n; i++) {
      const a = 3 * i, ix = i % nx, iy = (i / nx) | 0, pi = prio[i];
      const x = q[a], y = q[a + 1];
      const gx = Math.floor(x / cs), gy = Math.floor(y / cs);
      let bw = 0, bz = 0, uw = 0, uz = 0;
      for (let ox = -span; ox <= span; ox++) for (let oy = -span; oy <= span; oy++) {
        for (let j = head[key(gx + ox, gy + oy)]; j !== -1; j = next[j]) {
          const jx = j % nx, jy = (j / nx) | 0;
          if (Math.abs(jx - ix) <= 2 && Math.abs(jy - iy) <= 2) continue;
          const dp = prio[j] - pi;
          if (dp > -0.05 && dp < 0.05) continue;
          const b = 3 * j;
          const dx = q[b] - x, dy = q[b + 1] - y, d2 = dx * dx + dy * dy;
          if (d2 > R2) continue;
          const w = Math.exp(-d2 * s2);
          if (dp < 0) { bw += w; bz += w * q[b + 2]; }
          else { uw += w; uz += w * q[b + 2]; }
        }
      }
      cl[i] = Infinity;
      if (bw > 1e-3) {
        const c = Math.min(1, bw / 0.9), cov = c * c * (3 - 2 * c);
        const f = (bz / bw + TH) * cov;
        if (f > fl[i]) fl[i] = f;
      }
      if (uw > 0.3) {
        const c = Math.min(1, uw / 0.9), cov = c * c * (3 - 2 * c);
        const u = uz / uw - TH * cov;
        if (u > fl[i]) cl[i] = u;
      }
    }
  }

  // ------------------------------------------------------------ hands

  #nearest(x, y) {
    const { p, n } = this;
    let best = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const s = this.#proj(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
      const d = (s[0] - x) ** 2 + (s[1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return { i: best, d: Math.sqrt(bd) };
  }

  #proj(x, y, z) {
    const k = Veil.F / (Veil.F - z);
    return [this.cx + (x - this.cx) * k, this.cy + (y - this.cy) * k];
  }

  #unproj(sx, sy, z) {
    const k = (Veil.F - z) / Veil.F;
    return [this.cx + (sx - this.cx) * k, this.cy + (sy - this.cy) * k];
  }

  #hit(x, y) {
    if (this.state !== "covered" || this.alpha < 0.5) return false;
    // inside the laid footprint, or on a lifted bit of cloth
    if (x >= this.ox && x <= this.ox + this.cw && y >= this.oy && y <= this.oy + this.ch) return true;
    return this.#nearest(x, y).d < Veil.SP * 1.3;
  }

  // pinch the cloth at particle i: it and its neighbours follow the hand
  #grabAt(i) {
    const { p, r, n } = this;
    const idx = [], w = [], o = [];
    const R = 15, s2 = 1 / (2 * 7 * 7);
    for (let k = 0; k < n; k++) {
      const dx = r[2 * k] - r[2 * i], dy = r[2 * k + 1] - r[2 * i + 1];
      const d2 = dx * dx + dy * dy;
      if (d2 > R * R) continue;
      idx.push(k);
      w.push(k === i ? 1 : 0.55 * Math.exp(-d2 * s2));
      // the pinch keeps its shape, gathered in a little
      o.push((p[3 * k] - p[3 * i]) * 0.7, (p[3 * k + 1] - p[3 * i + 1]) * 0.7, 0);
    }
    // layer order: nearer the hand (in the weave) lies higher
    const prio = this.prio;
    for (let k = 0; k < n; k++) {
      const dx = r[2 * k] - r[2 * i], dy = r[2 * k + 1] - r[2 * i + 1];
      prio[k] = -Math.hypot(dx, dy);
    }
    this.grab = {
      i, idx, w, o,
      x: p[3 * i], y: p[3 * i + 1], z: p[3 * i + 2],
      zv: 0, zt: Veil.LIFT,
      fx: p[3 * i], fy: p[3 * i + 1],   // where the hand was last frame (world)
    };
    this.home = 0;
  }

  #events() {
    const st = this.stage;
    const on = (type, fn) => st.addEventListener(type, fn, this.sig);
    const pos = e => {
      const b = st.getBoundingClientRect();
      return [e.clientX - b.left, e.clientY - b.top];
    };
    on("pointermove", e => {
      const [x, y] = pos(e);
      this.ptr.x = x; this.ptr.y = y;
      this.ptr.hist.push([performance.now(), x, y]);
      if (this.ptr.hist.length > 8) this.ptr.hist.shift();
      if (this.down) {
        if (Math.hypot(x - this.down.x, y - this.down.y) > 4) this.down.moved = true;
      } else {
        const on = this.#hit(x, y);
        st.style.cursor = on ? "grab" : "";
        this.hov.on = on && !this.reduce;
        if (this.hov.h < 0.01) { this.hov.x = x; this.hov.y = y; }
      }
      this.#kick();
    });
    on("pointerleave", () => { this.hov.on = false; if (!this.down) st.style.cursor = ""; this.#kick(); });
    on("pointerdown", e => {
      if (e.button !== 0) return;
      const [x, y] = pos(e);
      if (!this.#hit(x, y)) return;
      e.preventDefault();
      st.setPointerCapture(e.pointerId);
      this.ptr.x = x; this.ptr.y = y; this.ptr.hist = [[performance.now(), x, y]];
      this.down = { x, y, t: performance.now(), moved: false, id: e.pointerId };
      this.hov.on = false;
      st.style.cursor = "grabbing";
      if (this.reduce) return;
      // the pinch: the cloth point under the finger
      let { i } = this.#nearest(x, y);
      this.#grabAt(i);
      this.#kick();
    });
    const up = e => {
      if (!this.down || (e.pointerId !== undefined && e.pointerId !== this.down.id)) return;
      const d = this.down;
      this.down = null;
      st.style.cursor = "";
      if (this.reduce) { this.#leave(null); return; }
      if (!this.grab) return;
      const quick = !d.moved && performance.now() - d.t < 400;
      if (quick && e.type === "pointerup") {
        const g = this.grab;
        const dx = g.x - this.cx, dy = g.y - this.cy;
        const sgn = dx >= 0 ? 1 : -1;
        this.#whip(sgn, (dy / this.ch) * 0.3);
        return;
      }
      // a fling, or most of it already off: let it go with the throw
      const v = this.#velocity();
      const sp = Math.hypot(v[0], v[1]);
      if (e.type === "pointerup" && (sp > 700 || this.covered < 0.55)) {
        const dir = sp > 120 ? [v[0] / sp, v[1] / sp] : this.#away();
        this.#throw(dir, Math.max(sp, 900));
        return;
      }
      // not far enough: it eases back onto the card
      this.grab = null;
      this.#kick();
    };
    on("pointerup", up);
    on("pointercancel", up);
    on("lostpointercapture", up);
  }

  #velocity() {
    const h = this.ptr.hist, now = performance.now();
    const recent = h.filter(s => now - s[0] < 90);
    if (recent.length < 2) return [0, 0];
    const a = recent[0], b = recent[recent.length - 1];
    const dt = Math.max(0.008, (b[0] - a[0]) / 1000);
    return [(b[1] - a[1]) / dt, (b[2] - a[2]) / dt];
  }

  #away() {
    const g = this.grab;
    const dx = g.x - this.cx, dy = g.y - this.cy, d = Math.hypot(dx, dy) || 1;
    return [dx / d, dy / d];
  }

  // a click: snatched off to one side, accelerating, lifting as it goes
  #whip(sgn, tilt) {
    const g = this.grab;
    const D = this.cw * 0.8 + 220;
    this.drive = { kind: "whip", t: 0, ms: 640, x0: g.x, y0: g.y, dx: sgn * D, dy: tilt * D };
    this.#leave(this.drive);
  }

  #throw(dir, speed) {
    this.drive = { kind: "throw", t: 0, ms: 620, vx: dir[0] * speed, vy: dir[1] * speed };
    this.#leave(this.drive);
  }

  #leave(drive) {
    this.state = "leaving";
    this.home = 0;
    this.hov.on = false;
    this.stage.style.cursor = "";
    const ms = drive ? drive.ms : 200;
    const delay = drive ? (drive.fadeAt ?? (drive.kind === "whip" ? 0.32 : 0.22)) : 0;
    this.fade = { from: this.alpha, to: 0, t: -delay * ms, ms: ms * (1 - delay) };
    this.onChange(true);
    this.#kick();
  }

  // ------------------------------------------------------------ frame

  #kick() {
    this.still = 0;
    if (this.running || !this.gl || this.warming) return;
    this.running = true;
    this.last = performance.now();
    const tick = now => {
      const dt = Math.min(1 / 30, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      if (this.dead) return;
      this.#frame(dt);
      if (this.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  #frame(dt) {
    const ms = dt * 1000;
    // fade
    if (this.fade) {
      const f = this.fade;
      f.t += ms;
      const t = Math.min(1, Math.max(0, f.t / f.ms));
      const e = t * t * (3 - 2 * t);
      this.alpha = f.from + (f.to - f.from) * e;
      if (t >= 1) {
        this.fade = null;
        if (this.state === "leaving") { this.state = "off"; this.grab = null; this.drive = null; this.pinY = null; }
      }
    }
    // hover: a finger rising under the cloth, following the pointer with a little lag
    const hv = this.hov;
    const ht = hv.on && !this.grab && this.state === "covered" ? this.lift : 0;
    hv.h += (ht - hv.h) * (1 - Math.exp(-dt * 10));
    const kf = 1 - Math.exp(-dt * 18);
    if (hv.on) { hv.x += (this.ptr.x - hv.x) * kf; hv.y += (this.ptr.y - hv.y) * kf; }
    // back onto the card once it's let go: a pull that starts as a whisper and
    // builds over a second, so the cloth drifts back and settles rather than snapping
    if (this.state === "covered" && !this.grab) {
      this.homeT = Math.min(1, (this.homeT ?? 1) + dt / this.settle);
      const t = this.homeT;
      this.home = Veil.HOME * (0.015 + 0.985 * t * t * t);
    } else {
      this.homeT = 0;
      this.home = 0;
    }

    if (this.state !== "off") {
      const g = this.grab;
      // the hand: where it should be at the end of this frame
      let hx = 0, hy = 0;
      if (g) {
        if (this.drive) {
          const d = this.drive;
          d.t += ms;
          if (d.kind === "whip") {
            const t = Math.min(1, d.t / d.ms);
            // a peel starts gently (the hem lifting) and gathers speed as it rolls
            const e = d.ease === "peel" ? t * t * (2.2 - 1.2 * t) : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
            hx = d.x0 + d.dx * e; hy = d.y0 + d.dy * e;
            // peeling, the hem arcs up and over, then comes down onto the cloth it rolled over
            g.zt = d.ease === "peel" ? 6 + 30 * Math.sin(Math.PI * Math.min(1, e * 1.6)) : Veil.LIFT + 40 * t;
            // what hasn't been peeled yet stays where it lies (the fold line is
            // halfway between where the hem started and where it is now)
            if (d.ease === "peel") this.pinY = hy < this.oy + this.ch * 1.15 ? (d.y0 + hy) / 2 + 4 : null;
          } else {
            hx = g.fx + d.vx * dt; hy = g.fy + d.vy * dt;
            d.vx *= Math.exp(-dt * 1.2); d.vy *= Math.exp(-dt * 1.2);
            g.zt = Veil.LIFT + 30;
          }
        } else {
          [hx, hy] = this.#unproj(this.ptr.x, this.ptr.y, g.z);
        }
      }
      // fixed steps (Verlet needs an even step: a changing one reads as a kick)
      const h = 1 / Veil.HZ;
      this.acc = Math.min(4 * h, (this.acc || 0) + dt);
      const N = Math.floor(this.acc / h + 1e-6);
      this.acc -= N * h;
      for (let s = 0; s < N; s++) {
        if (g) {
          const t = (s + 1) / N;
          g.x = g.fx + (hx - g.fx) * t;
          g.y = g.fy + (hy - g.fy) * t;
          // the pinch rises on a spring (no snap)
          const w = 38, z = 0.9;
          g.zv += (-(2 * z * w) * g.zv - w * w * (g.z - g.zt)) * h;
          g.z += g.zv * h;
        }
        this.pp.set(this.p);
        this.#step(h);
      }
      if (g && N) { g.fx = hx; g.fy = hy; }
    }
    this.#cover01();
    this.#draw();

    // rest when nothing moves
    let mv = 0;
    const { p, q } = this;
    for (let i = 0; i < p.length; i++) mv = Math.max(mv, Math.abs(p[i] - q[i]));
    const busy = this.grab || this.drive || this.fade || this.homeT < 1 || Math.abs(hv.h - ht) > 0.02 || (hv.on && (Math.abs(hv.x - this.ptr.x) > 0.2 || Math.abs(hv.y - this.ptr.y) > 0.2));
    if (this.state === "off" && !this.fade) this.still = 99;
    else if (!busy && mv < 0.004) this.still++;
    else this.still = 0;
    if (this.still > 20) this.running = false;
  }

  // how much cloth lies over each cell (0 – 1); blurs what's under it
  #cover01() {
    const { p, n } = this;
    let sum = 0;
    const near = Veil.SP * 0.9, far = Veil.SP * 2.4;
    for (const c of this.cellAt) {
      let v = 0;
      if (this.state !== "off" && this.alpha > 0.001) {
        let bd = Infinity;
        for (let i = 0; i < n; i++) {
          const s = this.#proj(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
          const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2;
          if (d < bd) bd = d;
        }
        const t = Math.min(1, Math.max(0, (far - Math.sqrt(bd)) / (far - near)));
        v = t * t * (3 - 2 * t) * this.alpha;
      }
      sum += v;
      if (Math.abs(v - c[3]) > 0.004 || (v === 0 && c[3] !== 0)) {
        c[3] = v;
        c[2].style.setProperty("--veil", v.toFixed(3));
      }
    }
    this.covered = this.cellAt.length ? sum / this.cellAt.length : 1;
  }

  // ------------------------------------------------------------ WebGL

  #noGL() {
    // no WebGL: a plain frosted cover, click to reveal
    this.state = "covered";
    for (const c of this.cells) c.style.setProperty("--veil", 1);
    this.target.addEventListener("click", () => this.reveal(), this.sig);
    this.reveal = () => {
      if (this.state !== "covered") return;
      this.state = "off";
      for (const c of this.cells) c.style.setProperty("--veil", 0);
      this.onChange(true);
    };
    this.cover = () => {
      if (this.state === "covered") return;
      this.state = "covered";
      for (const c of this.cells) c.style.setProperty("--veil", 1);
      this.onChange(false);
    };
  }

  #initGL() {
    const gl = this.gl;
    const vs = `#version 300 es
      in vec3 aP; in vec3 aN; in vec2 aUV; in float aS;
      uniform vec2 uCanvas; uniform float uBleed;
      out vec3 vN; out vec2 vUV; out float vS;
      void main() {
        vec2 q = aP.xy + uBleed;
        gl_Position = vec4(q.x / uCanvas.x * 2.0 - 1.0, 1.0 - q.y / uCanvas.y * 2.0, clamp(-aP.z / 400.0, -1.0, 1.0), 1.0);
        vN = aN; vUV = aUV; vS = aS;
      }`;
    const fs = `#version 300 es
      precision highp float;
      in vec3 vN; in vec2 vUV; in float vS;
      uniform float uAlpha; uniform float uCell; uniform vec2 uSize; uniform vec3 uBase; uniform float uFold;
      out vec4 o;
      ${Dither.GLSL}
      void main() {
        vec3 n = normalize(vN);
        if (!gl_FrontFacing) n = -n;
        // the knit: rows of little loops, each row offset by half a loop
        vec2 k = vUV / vec2(3.4, 3.0);
        k.x += 0.5 * mod(floor(k.y), 2.0);
        vec2 f = fract(k) - 0.5;
        float d = length(f * vec2(1.0, 1.3));
        float aa = fwidth(d) + 0.02;
        float hole = 1.0 - smoothstep(0.27 - aa, 0.27 + aa, d);
        // fade the weave out before it's too fine to draw (no moiré)
        hole *= clamp(2.2 - length(fwidth(k)) * 3.0, 0.0, 1.0);
        float a = mix(0.74, 0.36, hole);
        // seen edge-on (a fold, a tilted bit) the weave closes up
        float cz = max(abs(n.z), 0.22);
        a = 1.0 - pow(1.0 - a, 1.0 / cz);
        // stretched, it opens
        a *= 1.0 - 0.3 * clamp(vS * 6.0, 0.0, 1.0);
        // light: a key from the top left, dithered fold shade, a satin sheen
        vec3 K = normalize(vec3(-0.45, -0.6, 1.0));
        float lit = dot(n, K) / K.z;
        float dark = clamp((1.0 - lit) * 2.2 - 0.03, 0.0, 1.0);
        float lite = clamp((lit - 1.0) * 2.4 - 0.02, 0.0, 1.0);
        float b = bayer4(gl_FragCoord.xy / uCell) + 1.0 / 32.0;
        float qd = (floor(dark * 4.0) + step(b, fract(dark * 4.0))) / 4.0;
        float ql = (floor(lite * 3.0) + step(b, fract(lite * 3.0))) / 3.0;
        vec3 H = normalize(K + vec3(0.0, 0.0, 1.0));
        float sheen = max(0.0, pow(max(dot(n, H), 0.0), 16.0) - pow(H.z, 16.0) * 0.85);
        // the hem: a turned-over edge, denser and a touch lighter
        vec2 e = min(vUV, uSize - vUV);
        float hem = 1.0 - smoothstep(2.0, 3.2, min(e.x, e.y));
        a = mix(a, 0.96, hem);
        vec3 rgb = uBase * (1.0 - qd * uFold) + vec3(ql * 0.1 + sheen * 0.32) + vec3(0.035) * (1.0 - hole) + vec3(0.05) * hem;
        o = vec4(rgb * a, a) * uAlpha;
      }`;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.prog = prog;
    this.uCanvas = gl.getUniformLocation(prog, "uCanvas");
    this.uBleed = gl.getUniformLocation(prog, "uBleed");
    this.uAlpha = gl.getUniformLocation(prog, "uAlpha");
    this.uCell = gl.getUniformLocation(prog, "uCell");
    this.uSize = gl.getUniformLocation(prog, "uSize");
    this.uBase = gl.getUniformLocation(prog, "uBase");
    this.uFold = gl.getUniformLocation(prog, "uFold");
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.V.byteLength, gl.DYNAMIC_DRAW);
    const at = (name, size, off) => {
      const l = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, 36, off * 4);
    };
    at("aP", 3, 0); at("aN", 3, 3); at("aUV", 2, 6); at("aS", 1, 8);
    const { ux, uy } = this;
    const idx = new Uint16Array((ux - 1) * (uy - 1) * 6);
    let m = 0;
    for (let j = 0; j < uy - 1; j++) for (let i = 0; i < ux - 1; i++) {
      const a = j * ux + i, b = a + 1, c = a + ux, d = c + 1;
      idx[m++] = a; idx[m++] = b; idx[m++] = c;
      idx[m++] = b; idx[m++] = d; idx[m++] = c;
    }
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.icount = m;
    gl.frontFace(gl.CW);           // the grid winds clockwise once y is flipped to clip space
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // Catmull-Rom, halfway between b and c
  static #cr(a, b, c, d) { return (-a + 9 * b + 9 * c - d) / 16; }

  #draw() {
    const gl = this.gl;
    if (!gl) return;
    const { nx, ny, ux, uy, U, T, V, rp } = this;
    // drawn where it is between the last two steps, so motion is even at any refresh rate
    const f = Math.min(1, (this.acc || 0) * Veil.HZ), P = this.p, Q = this.pp;
    for (let i = 0; i < rp.length; i++) rp[i] = Q[i] + (P[i] - Q[i]) * f;
    const p = rp;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.state === "off" || this.alpha <= 0.001) return;
    const cr = Veil.#cr;
    // across, then down
    for (let j = 0; j < ny; j++) for (let i = 0; i < ux; i++) {
      const o = 3 * (j * ux + i);
      for (let c = 0; c < 3; c++) {
        if (i % 2 === 0) { T[o + c] = p[3 * (j * nx + i / 2) + c]; continue; }
        const i1 = (i - 1) / 2, i0 = Math.max(0, i1 - 1), i2 = i1 + 1, i3 = Math.min(nx - 1, i2 + 1);
        T[o + c] = cr(p[3 * (j * nx + i0) + c], p[3 * (j * nx + i1) + c], p[3 * (j * nx + i2) + c], p[3 * (j * nx + i3) + c]);
      }
    }
    for (let j = 0; j < uy; j++) for (let i = 0; i < ux; i++) {
      const o = 3 * (j * ux + i);
      for (let c = 0; c < 3; c++) {
        if (j % 2 === 0) { U[o + c] = T[3 * ((j / 2) * ux + i) + c]; continue; }
        const j1 = (j - 1) / 2, j0 = Math.max(0, j1 - 1), j2 = j1 + 1, j3 = Math.min(ny - 1, j2 + 1);
        U[o + c] = cr(T[3 * (j0 * ux + i) + c], T[3 * (j1 * ux + i) + c], T[3 * (j2 * ux + i) + c], T[3 * (j3 * ux + i) + c]);
      }
    }
    const hx = this.sx / 2, hy = this.sy / 2;
    const F = Veil.F, cx = this.cx, cy = this.cy;
    for (let j = 0; j < uy; j++) for (let i = 0; i < ux; i++) {
      const v = j * ux + i, o = 3 * v, w = 9 * v;
      const l = 3 * (j * ux + Math.max(0, i - 1)), r = 3 * (j * ux + Math.min(ux - 1, i + 1));
      const u = 3 * (Math.max(0, j - 1) * ux + i), d = 3 * (Math.min(uy - 1, j + 1) * ux + i);
      const ax = U[r] - U[l], ay = U[r + 1] - U[l + 1], az = U[r + 2] - U[l + 2];
      const bx = U[d] - U[u], by = U[d + 1] - U[u + 1], bz = U[d + 2] - U[u + 2];
      const x = U[o], y = U[o + 1], z = U[o + 2], k = F / (F - z);
      V[w] = cx + (x - cx) * k;
      V[w + 1] = cy + (y - cy) * k;
      V[w + 2] = z;
      V[w + 3] = ay * bz - az * by;
      V[w + 4] = az * bx - ax * bz;
      V[w + 5] = ax * by - ay * bx;
      V[w + 6] = i * hx;
      V[w + 7] = j * hy;
      const sa = Math.hypot(ax, ay, az) / ((r - l) / 3 * hx * Veil.SLACK);
      const sb = Math.hypot(bx, by, bz) / (((d - u) / 3 / ux) * hy * Veil.SLACK_Y);
      V[w + 8] = Math.max(0, sa - 1) + Math.max(0, sb - 1);
    }
    gl.useProgram(this.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, V);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.uniform2f(this.uCanvas, this.W + 2 * this.bleed, this.H + 2 * this.bleed);
    gl.uniform1f(this.uBleed, this.bleed);
    gl.uniform1f(this.uAlpha, this.alpha);
    gl.uniform1f(this.uCell, 2 * this.dpr);
    gl.uniform2f(this.uSize, this.cw, this.ch);
    // the cloth's colour and fold shade follow the theme (re-read when it changes)
    const th = this.canvas.closest("[data-theme]")?.getAttribute("data-theme") || "";
    if (!this.tone || this.tone.th !== th) {
      const cs = getComputedStyle(this.canvas);
      const c = (cs.getPropertyValue("--fabric-cloth").trim() || "69 68 67").split(/[\s,]+/).map(Number);
      const f = parseFloat(cs.getPropertyValue("--fabric-fold-shade"));
      this.tone = { th, r: c[0] / 255, g: c[1] / 255, b: c[2] / 255, fold: Number.isFinite(f) ? f : 0.6 };
    }
    gl.uniform3f(this.uBase, this.tone.r, this.tone.g, this.tone.b);
    gl.uniform1f(this.uFold, this.tone.fold);
    // only the top layer of cloth is drawn: depth first, then colour
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    gl.drawElements(gl.TRIANGLES, this.icount, gl.UNSIGNED_SHORT, 0);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);
    gl.drawElements(gl.TRIANGLES, this.icount, gl.UNSIGNED_SHORT, 0);
  }
}
