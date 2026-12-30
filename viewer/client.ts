// Browser entry point: one board, two modes. The mode is kept in the address: #play or #watch.
import { Camera, CameraInput } from "./detail/camera.ts";
import { TOUCH_HELP } from "./detail/mobile.ts";
import { Soundtrack } from "./detail/soundtrack.ts";
import { letters } from "./detail/letters.ts";
import { bindMenu, bindNetworks, bindTitleOrange, fillIcons, renderVolume } from "./detail/ui.ts";
import { Renderer } from "./draw.ts";
import { EventStream } from "./events.ts";
import { el, Stats } from "./panel.ts";
import type { Mode } from "./panel.ts";
import { createPlayer } from "./player.ts";
import { Sound } from "./sound.ts";
import { createWatch } from "./watch.ts";

const canvas = el<HTMLCanvasElement>("board");
const renderer = new Renderer(canvas);
function storage(): Storage | undefined {
  try { return localStorage; } catch { return undefined; } // switched off, the volume lasts until the page closes
}
// The browser needs 80 to 380 ms to open the audio device. In the first press that was a visible stop, so it is done after loading.
let audio: AudioContext | null = null;
const openAudio = (): AudioContext => audio ??= new AudioContext();
setTimeout(() => { try { openAudio(); } catch { /* no audio device: `start` handles it */ } }, 200);
const sound = new Sound({ createContext: openAudio, storage: storage(), page: document });
const track = new Soundtrack(sound);
/** What happens in player mode, for other listeners. The sound is told directly. */
export const events = new EventStream();

// ---- Parts of the page that both modes share ----
fillIcons(document);
for (const node of document.querySelectorAll<HTMLElement>("[data-letters]")) node.innerHTML = letters(node.dataset.letters!, { height: node.dataset.letters === "РЕЙС" ? 31 : 12.2 });
bindTitleOrange(el("title-orange"));
const menu = bindMenu(el("menu"), el("side"));
el("new-game").addEventListener("click", () => menu.close());
const stats = new Stats();
el("touch-help").firstElementChild!.append(...TOUCH_HELP.map((row) => {
  const line = document.createElement("tr");
  line.append(...row.map((text) => { const cell = document.createElement("td"); cell.textContent = text; return cell; }));
  return line;
}));
const camera = new Camera({ width: 32, height: 20 });
renderer.frame = (size, grid) => { if (camera.size.w === 0 || !current?.holds?.()) camera.resize(size, grid); return camera.view; };
const cameraInput = new CameraInput(canvas, camera, { cancel: () => current?.cancel(), change: () => current?.redraw() });

const modes: Record<"play" | "watch", Mode> = {
  play: createPlayer(canvas, renderer, events, track, stats, camera, cameraInput), watch: createWatch(canvas, renderer, track, stats, camera),
};
const names = ["play", "watch"] as const;
let current: Mode | null = null;
let last = 0;
bindNetworks(el("networks"), (network) => { modes.play.highlight(network); modes.watch.highlight(network); });

function show(): void {
  const name = location.hash === "#watch" ? "watch" : "play";
  if (current === modes[name]) return;
  current?.leave();
  track.open(true);
  current = modes[name];
  document.body.dataset.mode = name;
  for (const n of names) el(`mode-${n}`).setAttribute("aria-pressed", String(n === name));
  menu.close();
  current.enter();
}

function frame(now: number): void {
  const elapsed = Math.min(0.25, (now - last) / 1000); // a hidden page gets no frames, so time stands still there
  last = now;
  if (camera.step(elapsed)) current?.redraw();
  current?.frame(now, elapsed);
  requestAnimationFrame(frame);
}

// ---- Sound ----
function nextLevel(): void { sound.nextLevel(); renderVolume(el("volume"), sound.level); }
// Browsers allow sound after an action. A finger counts when it goes up, because the board blocks `touchstart`.
for (const type of ["pointerdown", "pointerup", "click", "keydown"]) document.addEventListener(type, () => sound.start(), true);
el("volume").addEventListener("click", (event) => { if (event.detail > 0) el("volume").blur(); nextLevel(); });
document.addEventListener("keydown", (event) => {
  if (event.code !== "KeyM" || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if ((event.target as HTMLElement).closest("#seed")) return;
  nextLevel();
});
renderVolume(el("volume"), sound.level);

for (const n of names) el(`mode-${n}`).addEventListener("click", () => { location.hash = n; });
window.addEventListener("hashchange", show);
const resized = new ResizeObserver(() => current?.redraw());
for (const node of [canvas, el("stage")]) resized.observe(node);
// The frame of the focus is for the keyboard. A dialog gives the focus to a button, which must not look chosen after a tap.
document.addEventListener("keydown", () => { document.body.dataset.keys = "yes"; }, true);
document.addEventListener("pointerdown", () => { delete document.body.dataset.keys; }, true);
document.body.dataset.ready = "yes"; // until now the boards had no numbers, so the page was hidden. `show` fills them before the first picture
show();
requestAnimationFrame(frame);
