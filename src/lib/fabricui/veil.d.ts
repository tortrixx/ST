// Types for veil.js, made from its JSDoc by Fabric Kit's registry build.
/* eslint-disable */
export class Veil {
    static SP: number;
    static SLACK: number;
    static SLACK_Y: number;
    static CREASES: number[][];
    static PAD: number;
    static G: number;
    static F: number;
    static ITERS: number;
    static HZ: number;
    static LIFT: number;
    static HOVER: number;
    static TIP: number;
    static HOME: number;
    static RETURN: number;
    static THICK: number;
    static FRICTION: number;
    static BEND: number;
    static "__#private@#cr"(a: any, b: any, c: any, d: any): number;
    /**
     * @param {HTMLElement} stage the area the cloth moves in (it takes the pointer)
     * @param {HTMLElement} target what the cloth lies over
     * @param {{ cells?: HTMLElement[], onChange?: (revealed: boolean) => void, canvasClass?: string, bleed?: number, lift?: number, settle?: number }} [options]
     */
    constructor(stage: HTMLElement, target: HTMLElement, { cells, onChange, canvasClass, bleed, lift, settle }?: {
        cells?: HTMLElement[];
        onChange?: (revealed: boolean) => void;
        canvasClass?: string;
        bleed?: number;
        lift?: number;
        settle?: number;
    });
    stage: HTMLElement;
    lift: number;
    settle: number;
    bleed: number;
    ac: AbortController;
    sig: {
        signal: AbortSignal;
    };
    target: HTMLElement;
    cells: HTMLElement[];
    onChange: (revealed: boolean) => void;
    state: string;
    alpha: number;
    fade: {
        from: number;
        to: number;
        t: number;
        ms: number;
    } | {
        from: number;
        to: number;
        t: number;
        ms: number;
    };
    grab: {
        i: any;
        idx: number[];
        w: number[];
        o: number[];
        x: number;
        y: number;
        z: number;
        zv: number;
        zt: number;
        fx: number;
        fy: number;
    };
    drive: {
        kind: string;
        ease: string;
        t: number;
        ms: number;
        x0: number;
        y0: number;
        dx: number;
        dy: number;
        fadeAt: number;
        vx?: undefined;
        vy?: undefined;
    } | {
        kind: string;
        t: number;
        ms: number;
        x0: number;
        y0: number;
        dx: number;
        dy: number;
        ease?: undefined;
        fadeAt?: undefined;
        vx?: undefined;
        vy?: undefined;
    } | {
        kind: string;
        t: number;
        ms: number;
        vx: number;
        vy: number;
        ease?: undefined;
        x0?: undefined;
        y0?: undefined;
        dx?: undefined;
        dy?: undefined;
        fadeAt?: undefined;
    };
    home: number;
    hov: {
        on: boolean;
        h: number;
        x: number;
        y: number;
        tx: number;
        ty: number;
    };
    ptr: {
        x: number;
        y: number;
        px: number;
        py: number;
        hist: any[];
    };
    running: boolean;
    still: number;
    reduce: boolean;
    canvas: HTMLCanvasElement;
    gl: WebGL2RenderingContext;
    ro: ResizeObserver;
    themes: MutationObserver;
    warming: boolean;
    /** stop everything and take the canvas away (call when it leaves the page) */
    destroy(): void;
    dead: boolean;
    get revealed(): boolean;
    /** (Fabric Kit) The cells changed (one mounted later, say): each is blurred by the cloth as it lies now. */
    setCells(cells: any): void;
    reveal(): void;
    cover(): void;
    pinY: number;
    homeT: any;
    W: number;
    H: number;
    ox: number;
    oy: number;
    cw: number;
    ch: number;
    cx: number;
    cy: number;
    dpr: number;
    cellAt: (number | HTMLElement)[][];
    nx: number;
    ny: number;
    n: number;
    sx: number;
    sy: number;
    p: Float32Array<ArrayBuffer>;
    q: Float32Array<ArrayBuffer>;
    r: Float32Array<ArrayBuffer>;
    rz: Float32Array<ArrayBuffer>;
    fl: Float32Array<ArrayBuffer>;
    cl: Float32Array<ArrayBuffer>;
    prio: Float32Array<ArrayBuffer>;
    C: Float32Array<ArrayBuffer>;
    Ci: Int32Array<ArrayBuffer>;
    hcell: number;
    head: Int32Array<ArrayBuffer>;
    next: Int32Array<ArrayBuffer>;
    ux: number;
    uy: number;
    U: Float32Array<ArrayBuffer>;
    T: Float32Array<ArrayBuffer>;
    V: Float32Array<ArrayBuffer>;
    pp: Float32Array<ArrayBuffer>;
    rp: Float32Array<ArrayBuffer>;
    rest: Float32Array<ArrayBuffer>;
    down: {
        x: number;
        y: number;
        t: number;
        moved: boolean;
        id: any;
    };
    last: any;
    acc: any;
    covered: number;
    prog: WebGLProgram;
    uCanvas: WebGLUniformLocation;
    uBleed: WebGLUniformLocation;
    uAlpha: WebGLUniformLocation;
    uCell: WebGLUniformLocation;
    uSize: WebGLUniformLocation;
    uBase: WebGLUniformLocation;
    uFold: WebGLUniformLocation;
    vbo: WebGLBuffer;
    ibo: WebGLBuffer;
    icount: number;
    tone: {
        th: string;
        r: number;
        g: number;
        b: number;
        fold: number;
    };
    #private;
}
