// The one place that reads prefers-reduced-motion, and the curves that animations share.
const query = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

/** The person asked for less motion: things fade in place, nothing flies, shakes or pulses. */
export const calm = (): boolean => query?.matches ?? false;

export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
/** Fast start, soft end. */
export const easeOut = (x: number): number => 1 - (1 - clamp01(x)) ** 3;
/** Goes a little over 1 before it settles. */
export const overshoot = (x: number): number => { const y = clamp01(x) - 1; return 1 + 2.7 * y ** 3 + 1.7 * y ** 2; };
/** Up and down again: 0, 1, 0. */
export const swell = (x: number): number => Math.sin(clamp01(x) * Math.PI);
