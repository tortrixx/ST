// Types for pull-cord-engine.js, made from its JSDoc by Fabric Kit's registry build.
/* eslint-disable */
export class PullCord {
    static N: number;
    static HZ: number;
    static G: number;
    static CLICK: number;
    static GIVE: number;
    /**
     * @param {HTMLElement} root  the .pcd element
     * @param {{ length?: number, sound?: boolean, onChange?: (on: boolean) => void }} [options]
     */
    constructor(root: HTMLElement, { length, sound, onChange }?: {
        length?: number;
        sound?: boolean;
        onChange?: (on: boolean) => void;
    });
    root: HTMLElement;
    onChange: (on: boolean) => void;
    length: number;
    sound: boolean;
    audio: CordSound;
    btn: HTMLButtonElement;
    cord: Element;
    twist: Element;
    hit: Element;
    reduce: MediaQueryList;
    x: Float32Array<ArrayBuffer>;
    y: Float32Array<ArrayBuffer>;
    ox: Float32Array<ArrayBuffer>;
    oy: Float32Array<ArrayBuffer>;
    im: Float32Array<ArrayBuffer>;
    ext: number;
    ev: number;
    grab: {
        id: any;
        dx: number;
        dy: number;
        sx: any;
        sy: any;
        moved: boolean;
        tx: number;
        ty: number;
    };
    auto: {
        t: number;
        x0: number;
    };
    clicked: boolean;
    raf: number;
    last: number;
    acc: number;
    rect: DOMRect;
    mouse: {
        x: any;
        y: any;
        t: number;
    };
    frame(now: any): void;
    pressed: boolean;
    get checked(): boolean;
    /** @param {{ sound?: boolean }} options */
    set({ sound }?: {
        sound?: boolean;
    }): void;
    destroy(): void;
    dead: boolean;
    #private;
}
/** The switch's sound, synthesized: a snap of plastic and a knock of its body; on and off a little apart in pitch. */
declare class CordSound {
    ctx: any;
    out: any;
    noise: any;
    /** Called from a pointer or key press: browsers only let sound start from one. */
    wake(): void;
    /** The latch going over: on is a touch brighter than off. */
    click(on: any): void;
    /** The cord let back in: the latch's spring, lighter. */
    release(): void;
    close(): void;
    #private;
}
export {};
