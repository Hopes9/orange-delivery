// Short answers of the page itself: numbers that fly to a counter, a counter that grows or turns red.
import { calm } from "./motion.ts";

/** A counter grows for a moment. In the calm version it only changes its color. */
export function bump(target: HTMLElement): void {
  target.animate(calm() ? [{ color: "#ff8a1c" }, { color: "#ff8a1c", offset: 0.6 }, {}]
    : [{ transform: "scale(1)" }, { transform: "scale(1.1)", color: "#ff8a1c", offset: 0.35 }, { transform: "scale(1)" }],
  { duration: calm() ? 500 : 260, easing: "ease-out" });
}

/** The counter of what is missing is red for a second. */
export function warn(target: HTMLElement): void {
  target.animate([{ color: "#fff", backgroundColor: "#c42a24", boxShadow: "0 0 0 4px #c42a24", borderRadius: "3px" },
    { color: "#fff", backgroundColor: "#c42a24", boxShadow: "0 0 0 4px #c42a24", borderRadius: "3px", offset: 0.75 }, { borderRadius: "3px" }], { duration: 1000 });
}

/**
 * Shows `content` at a point of the window, lifts it and lets it fly to `target`, then calls `landed`.
 * The calm version fades at its place. If the target is not on screen nothing is shown.
 */
export function flyTo(content: (Node | string)[], from: { x: number; y: number }, target: HTMLElement, landed: () => void): void {
  const goal = target.getBoundingClientRect();
  if (goal.width === 0) { landed(); return; }
  const chip = document.createElement("p");
  chip.className = "flyer";
  chip.setAttribute("aria-hidden", "true");
  chip.append(...content);
  document.body.append(chip);
  const place = (x: number, y: number, size: number): string => `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${size})`;
  const x = goal.x + goal.width / 2, y = goal.y + goal.height / 2;
  const move = calm()
    ? chip.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }].map((k) => ({ ...k, transform: place(from.x, from.y - 26, 1) })), 900)
    : chip.animate([
      { transform: place(from.x, from.y, 0.4), opacity: 0 },
      { transform: place(from.x, from.y - 30, 1.1), opacity: 1, offset: 0.25, easing: "ease-in-out" },
      { transform: place(from.x, from.y - 34, 1), opacity: 1, offset: 0.45, easing: "ease-in" },
      { transform: place(x, y, 0.6), opacity: 0.9 },
    ], 750);
  move.onfinish = move.oncancel = () => { chip.remove(); landed(); };
}
