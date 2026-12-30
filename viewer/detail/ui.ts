// Parts of the page: icons, counters, reward labels, result rows and best scores. Layer `page`: DOM only, no canvas.
// Pure functions come first in every section. A class keeps the elements it made and writes only what changed.
import type { Color, CreateGame, GameLog, Item, MapName, Observation, Reward } from "../../src/types.ts";
import { letters } from "./letters.ts";
import { PAINT } from "./look.ts";

export const COLORS: readonly Color[] = ["red", "blue", "green", "yellow", "purple"];
const NETWORK: Record<Color, string> = { red: "красная", blue: "синяя", green: "зелёная", yellow: "жёлтая", purple: "фиолетовая" }; // panel.ts

function setText(node: Element, text: string): void { if (node.textContent !== text) node.textContent = text; }
function setAttr(node: Element, name: string, value: string): void { if (node.getAttribute(name) !== value) node.setAttribute(name, value); }

/** The form of a Russian noun after a number, without the number. The same rule as `plural` in play.ts. */
export function form(n: number, one: string, few: string, many: string): string {
  const tens = n % 100, ones = n % 10;
  return tens > 10 && tens < 20 ? many : ones === 1 ? one : ones > 1 && ones < 5 ? few : many;
}

// ---- Icons ----
const ASPHALT = "#493c4c", SAND = "#e3c98d", DASH = "#ffe8be", INK = "#33233a", DECK = "#c9a98b", RAIL = "#fff0cc", GRASS = "#7f9c46";
/** Pictures of the tools in 48 by 48 units, in the colors of the map. */
const TOOL_ART = {
  road: `<g fill="none"><path d="M6 44C8 26 40 28 42 5" stroke="${SAND}" stroke-width="19"/><path d="M6 44C8 26 40 28 42 5" stroke="${ASPHALT}" stroke-width="14"/><path d="M6 44C8 26 40 28 42 5" stroke="${DASH}" stroke-width="2" stroke-dasharray="5 4.5"/></g>`,
  erase: '<g transform="rotate(-38 24 24)"><rect x="5" y="14" width="38" height="20" rx="4" fill="#fff3d9"/><path d="M22 14h17a4 4 0 0 1 4 4v12a4 4 0 0 1-4 4H22z" fill="#ee5340"/><path d="M5 29h38v1a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#8c2338" opacity=".35"/><rect x="7" y="16" width="34" height="4" rx="2" fill="#fff" opacity=".4"/></g>',
  light: `<rect x="21.5" y="30" width="5" height="16" fill="#8a5a3c"/><rect x="12" y="1" width="24" height="38" rx="9" fill="#ffe9c0"/><rect x="14" y="3" width="20" height="34" rx="7" fill="${INK}"/><circle cx="24" cy="10.5" r="4.4" fill="#ff5a42"/><circle cx="24" cy="20" r="4.4" fill="#ffc93c"/><circle cx="24" cy="29.5" r="4.4" fill="#4fca88"/>`,
  roundabout: `<path d="M24 0v48M0 24h48" stroke="${SAND}" stroke-width="15"/><circle cx="24" cy="24" r="19" fill="${SAND}"/><path d="M24 0v48M0 24h48" stroke="${ASPHALT}" stroke-width="11"/><circle cx="24" cy="24" r="16.8" fill="${ASPHALT}"/><circle cx="24" cy="24" r="7.5" fill="${GRASS}" stroke="${SAND}" stroke-width="1.6"/><circle cx="22" cy="22.5" r="1.7" fill="#ff8f1c"/><circle cx="26.5" cy="25" r="1.7" fill="#ff8f1c"/>`,
  motorway: `<path d="M10 22v18M38 22v18" stroke="#7a4632" stroke-width="5"/><path d="M-1 41h50" stroke="${ASPHALT}" stroke-width="9"/><g fill="none"><path d="M0 28C12 12 36 12 48 28" stroke="${RAIL}" stroke-width="15"/><path d="M0 28C12 12 36 12 48 28" stroke="${DECK}" stroke-width="10.5"/><path d="M0 28C12 12 36 12 48 28" stroke="#7a4632" stroke-width="1.8" stroke-dasharray="5 4"/></g>`,
} as const;
/** Pictures of 24 by 24 units in the color of the text. */
const ICONS = {
  bridge: '<path d="M1.5 9h21" stroke="currentColor" stroke-width="3.4"/><path d="M3.5 18.5c0-9 17-9 17 0" stroke="currentColor" stroke-width="2.6"/>',
  play: '<path d="M7 3.8v16.4a1 1 0 0 0 1.5.9l13-8.2a1 1 0 0 0 0-1.8l-13-8.2A1 1 0 0 0 7 3.8z" fill="currentColor"/>',
  pause: '<rect x="5" y="3.5" width="5" height="17" rx="1.6" fill="currentColor"/><rect x="14" y="3.5" width="5" height="17" rx="1.6" fill="currentColor"/>',
  plus: '<path d="M12 4.5v15M4.5 12h15" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>',
  minus: '<path d="M4.5 12h15" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>',
  whole: '<path d="M3.5 8.5v-5h5M15.5 3.5h5v5M20.5 15.5v5h-5M8.5 20.5h-5v-5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  closer: '<circle cx="10.5" cy="10.5" r="7" stroke="currentColor" stroke-width="2.6"/><path d="m16 16 5 5M10.5 7.5v6M7.5 10.5h6" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  close: '<path d="m5.5 5.5 13 13M18.5 5.5l-13 13" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  undo: '<path d="M8 4 3.5 8.5 8 13M4 8.5h10a5.5 5.5 0 0 1 0 11H8" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  again: '<path d="M5 4v16" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M20 5v14L8.500 12z" fill="currentColor"/>',
  fold: '<path d="m5 8.500 7 7 7-7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  unfold: '<path d="m5 15.500 7-7 7 7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  sound: '<path d="M3 9.2v5.6h4l5.5 4.6V4.6L7 9.2z" fill="currentColor"/><g stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path class="quiet" d="M15.8 8.6q2.6 3.4 0 6.8"/><path class="loud" d="M18.7 6q4.6 6 0 12"/><path class="off" d="m16 9 6 6m0-6-6 6"/></g>',
} as const;
export type IconName = keyof typeof ICONS | keyof typeof TOOL_ART;

export const icon = (name: IconName): string => (name in TOOL_ART
  ? `<svg viewBox="0 0 48 48" aria-hidden="true">${TOOL_ART[name as keyof typeof TOOL_ART]}</svg>`
  : `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${ICONS[name as keyof typeof ICONS]}</svg>`);

/** A number in the lettering of the title. The text stays readable for a screen reader. */
export function setNumber(node: HTMLElement, value: number, height: number): void {
  if (node.dataset.shown === String(value)) return;
  node.dataset.shown = String(value);
  node.innerHTML = `${letters(String(value), { height })}<span class="spoken">${value}</span>`;
}

/** Fills every element with `data-icon`. The markup stays short and every icon has one source. */
export function fillIcons(root: ParentNode): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-icon]")) setIcon(node, node.dataset.icon as IconName);
}

export function setIcon(node: HTMLElement, name: IconName): void {
  if (node.dataset.shown === name) return;
  node.dataset.shown = name;
  node.innerHTML = icon(name);
}

const MARKS: Record<Color, string> = { // the corners of `mark` in draw.ts
  red: '<circle cx="9" cy="9" r="7"/>', blue: '<rect x="2.7" y="2.7" width="12.6" height="12.6" rx=".6"/>', green: '<path d="M9 1 17 15.5H1z"/>',
  yellow: '<path d="M9 .5 17.5 9 9 17.5.5 9z"/>', purple: '<path d="M5.1 2h7.8l3.9 7-3.9 7H5.1L1.2 9z"/>',
};
export const networkMark = (color: Color): string => `<svg viewBox="0 0 18 18" fill="${PAINT[color].top}" stroke="${PAINT[color].side}" stroke-width="1.1" aria-hidden="true">${MARKS[color]}</svg>`;

// ---- The week: the sun goes over the hills in 7 days ----
export const DAYS = 7;

/** `share` from 0 to 1 is the part of the week that has passed. `day` is 1 to 7, `left` counts the days that are not over. */
export function weekDays(share: number): { day: number; left: number; peeled: number } {
  const s = Math.min(1, Math.max(0, share));
  return { day: Math.min(DAYS, Math.floor(s * DAYS + 1e-9) + 1), left: Math.max(0, Math.ceil(DAYS - s * DAYS - 1e-9)), peeled: s * DAYS };
}

export function weekText(week: number, share: number): string {
  const { day, left } = weekDays(share);
  return left === 0 ? `Неделя ${week} закончилась` : `Неделя ${week}, день ${day} из ${DAYS}, до награды ${left} ${form(left, "день", "дня", "дней")}`;
}

const f = (n: number): string => n.toFixed(2);
/** A sector of a circle around (0, 0). Angles are turns, 0 is up. */
export function sector(r: number, from: number, to: number): string {
  if (to - from < 1e-4) return "";
  if (to - from > 0.9999) return `M0 ${f(-r)}A${f(r)} ${f(r)} 0 1 1 0 ${f(r)}A${f(r)} ${f(r)} 0 1 1 0 ${f(-r)}Z`;
  const at = (turn: number): string => `${f(Math.sin(turn * Math.PI * 2) * r)} ${f(-Math.cos(turn * Math.PI * 2) * r)}`;
  return `M0 0L${at(from)}A${f(r)} ${f(r)} 0 ${to - from > 0.5 ? 1 : 0} 1 ${at(to)}Z`;
}

/** Place of the sun on a picture of 140 by 50 units. */
export const sunAt = (share: number): { x: number; y: number } => ({ x: 11 + share * 118, y: 38 - Math.sin((0.1 + share * 0.8) * Math.PI) * 27 });

/** The sun rises on the left and sets on the right. Seven marks are the days, a mark behind the sun is bright. `bar` carries the text for a screen reader. */
export class WeekMeter {
  private readonly dial: HTMLElement;
  private readonly bar: HTMLElement;
  private shown = "";

  constructor(dial: HTMLElement, bar: HTMLElement) {
    this.dial = dial;
    this.bar = bar;
    const marks = Array.from({ length: DAYS }, (_, i) => { const { x, y } = sunAt((i + 1) / DAYS); return `<circle cx="${f(x)}" cy="${f(y)}" r="2.9"/>`; }).join("");
    dial.innerHTML = `<svg viewBox="0 0 140 50" aria-hidden="true"><g class="days">${marks}</g><g class="sun"><circle r="10.5" fill="#ffd277" opacity=".7"/><circle r="7.6" fill="#f0761a"/><circle cx="-2.2" cy="-2.2" r="2.4" fill="#ffcf7a"/></g>`
      + `<path d="M0 50V42Q30 31 64 41T140 37V50Z" fill="#93a249"/><path d="M0 50V47Q42 39 84 46T140 43V50Z" fill="#5f7d3e"/></svg>`;
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(DAYS));
  }

  update(week: number, share: number): void {
    const step = Math.round(Math.min(1, Math.max(0, share)) * 210) / 210; // 30 steps per day
    const name = `${week}/${step}`;
    if (name === this.shown) return;
    this.shown = name;
    const { day, peeled } = weekDays(step), text = weekText(week, step), { x, y } = sunAt(step);
    this.dial.querySelector(".sun")!.setAttribute("transform", `translate(${f(x)} ${f(y)})`);
    this.dial.querySelectorAll(".days circle").forEach((c, i) => c.classList.toggle("on", i + 1 <= peeled + 1e-9));
    this.dial.title = text;
    setAttr(this.bar, "aria-label", "Неделя");
    setAttr(this.bar, "aria-valuenow", String(day - 1));
    setAttr(this.bar, "aria-valuetext", text);
  }
}

// ---- Crates of deliveries (idea 92) ----
/** One orange per 10 trips. A crate holds 10 oranges, so the 10 closed crates of a victory are 1000 trips. `ripe` counts the trips of the next orange. */
export function crates(score: number): { fruits: number; closed: number; ripe: number } {
  return { fruits: Math.floor(score / 10) % 10, closed: Math.floor(score / 100), ripe: score % 10 };
}

const FRUIT = '<circle r="15" fill="#d9611a"/><circle r="13.2" cx="-1.2" cy="-1.4" fill="#ff8f1c"/><circle cx="-5" cy="-5.4" r="4.6" fill="#ffcf7a"/><path d="M1.5-10.5q2-6 9-4.6q-2.4 6-9 4.6z" fill="#4f9a3f"/>';

/** The open crate with 10 places, and a row of 10 closed crates under it. The next orange grows from a green one with every trip. */
export class CrateMeter {
  private readonly root: HTMLElement;
  private shown = -1;

  constructor(root: HTMLElement) {
    this.root = root;
    const at = (i: number): string => `translate(${20 + i % 5 * 33} ${20 + Math.floor(i / 5) * 31})`;
    const each = (draw: (i: number) => string): string => Array.from({ length: 10 }, (_, i) => draw(i)).join("");
    root.setAttribute("role", "img");
    root.innerHTML = `<svg class="crate" viewBox="0 0 172 76" aria-hidden="true"><rect x="1.5" y="1.5" width="169" height="73" rx="6" fill="#5d3530"/>`
      + `<g fill="#43231f">${each((i) => `<circle r="14" transform="${at(i)}"/>`)}</g>`
      + `<g class="fruits">${each((i) => `<g transform="${at(i)}"><g class="fruit"><g class="ready">${FRUIT}</g><circle class="green" r="15" fill="#a6c052"/></g></g>`)}</g>`
      + `<path d="M2 69h168" stroke="#a5673f" stroke-width="10"/><path d="M2 65.5h168" stroke="#ffe2b0" stroke-width="3"/>`
      + `<rect x="1.5" y="1.5" width="169" height="73" rx="6" fill="none" stroke="#a5673f" stroke-width="3"/>`
      + `<g fill="#5d3530"><circle cx="8" cy="69.5" r="1.5"/><circle cx="164" cy="69.5" r="1.5"/></g></svg>`
      + `<svg class="stack" viewBox="0 0 172 16" aria-hidden="true">${each((i) =>
        `<g transform="translate(${7.6 + i * 17.42} 8)"><g class="box"><rect x="-7.3" y="-7" width="14.6" height="14" rx="2" fill="#8a4a30"/><circle r="4.9" fill="#ff8f1c"/><circle cx="-1.5" cy="-1.6" r="1.5" fill="#ffcf7a"/></g></g>`)}</svg>`;
  }

  update(score: number): void {
    if (score === this.shown) return;
    this.shown = score;
    const { fruits, closed, ripe } = crates(score), full = closed >= 10 ? 10 : fruits;
    this.root.querySelectorAll<SVGElement>(".fruit").forEach((g, i) => {
      g.classList.toggle("on", i < full);
      g.style.setProperty("--grow", i < full ? "1" : i === full ? String(ripe && 0.3 + ripe * 0.055) : "0"); // 0.36 to 0.8, then the full orange
    });
    this.root.querySelectorAll(".box").forEach((g, i) => g.classList.toggle("on", i < closed));
    const text = `Ящики: полных ${closed} из 10, в открытом ${fruits} ${form(fruits, "апельсин", "апельсина", "апельсинов")} из 10. Один апельсин за 10 рейсов.`;
    setAttr(this.root, "aria-label", text);
    this.root.title = text;
  }
}

// ---- One line about the tool ----
export type ToolName = "road" | "erase" | "light" | "roundabout" | "motorway";
const HINTS: Record<ToolName, [mouse: string, touch: string]> = {
  road: ["Ведите мышью от фермы к въезду рынка. Shift: прямая линия с шагом 45°.", "Ведите пальцем от фермы к въезду рынка. Карту двигают двумя пальцами."],
  erase: ["Ведите по дорогам. Щелчок снимает светофор, кольцо или магистраль.", "Ведите пальцем по дорогам. Касание снимает светофор, кольцо или магистраль."],
  light: ["Щёлкните по перекрёстку. Повторный щелчок возвращает светофор.", "Коснитесь перекрёстка. Повторное касание возвращает светофор."],
  roundabout: ["Щёлкните по перекрёстку, рядом с которым нет зданий и воды.", "Коснитесь перекрёстка, рядом с которым нет зданий и воды."],
  motorway: ["Выберите два конца на дорогах, между ними не меньше 4 клеток.", "Коснитесь двух концов на дорогах, между ними не меньше 4 клеток."],
};
export const toolHint = (tool: ToolName, touch: boolean): string => HINTS[tool][touch ? 1 : 0];

// ---- Tiles (idea 81) ----
export const LOW_TILES = 5;
export function tileState(left: number): { level: "" | "low" | "none"; note: string } {
  return left === 0 ? { level: "none", note: "Плиток нет: ластик вернёт плитки." } : { level: left <= LOW_TILES ? "low" : "", note: "" };
}

/** The numbers on the road button (item 14): tiles and bridges, with a title that names them. */
export function updateRoadCount(button: HTMLElement, tiles: number, bridges: number): void {
  const [tileNode, bridgeNode] = button.querySelectorAll<HTMLElement>("[data-count]");
  setText(tileNode, String(tiles));
  setAttr(tileNode, "data-level", tileState(tiles).level);
  setText(bridgeNode, String(bridges));
  const text = `Дорога: ${tiles} ${form(tiles, "плитка", "плитки", "плиток")}, ${bridges} ${form(bridges, "мост", "моста", "мостов")}`;
  setAttr(button, "aria-label", text);
  setAttr(button, "title", `${text}. Клавиша ${button.dataset.key ?? "1"}`);
}

/** The number on a button of an item. */
export function updateItemCount(button: HTMLElement, name: string, count: number): void {
  setText(button.querySelector("[data-count]")!, String(count));
  setAttr(button, "aria-label", `${name}: есть ${count}`);
  setAttr(button, "title", `${name}: есть ${count}. Клавиша ${button.dataset.key ?? ""}`);
  button.classList.toggle("empty", count === 0);
}

// ---- Rewards as crate labels (items 12 and 21, idea 86) ----
type Prize = Item | "tiles";
const PRIZES: Record<Prize, { one: string; many: string; use: string }> = {
  bridge: { one: "Мост", many: "Мосты", use: "Дорога пройдёт над водой" },
  light: { one: "Светофор", many: "Светофоры", use: "Для перекрёстка от 3 дорог" },
  roundabout: { one: "Кольцо", many: "Кольца", use: "Для перекрёстка от 3 дорог" },
  motorway: { one: "Магистраль", many: "Магистрали", use: "Быстрый путь поверх карты" },
  tiles: { one: "Плитки", many: "Плитки", use: "Больше обычных дорог" },
};

export interface RewardText { prize: Prize; title: string; more: string; use: string; have: string }
export function rewardLines(reward: Reward, stock: { inventory: Record<Item, number>; tilesLeft: number }): RewardText {
  const prize = reward.item ?? "tiles", { one, many, use } = PRIZES[prize], count = reward.item ? reward.count : reward.tiles;
  return {
    prize, title: `${count === 1 ? one : many} +${count}`, more: reward.item && reward.tiles > 0 ? `и плитки +${reward.tiles}` : "", use,
    have: `есть ${reward.item ? stock.inventory[reward.item] : stock.tilesLeft}`,
  };
}

const scene = (body: string): string => `<svg viewBox="0 0 120 80" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true"><path fill="#cfb85f" d="M0 0h120v80H0z"/>`
  + `<path d="M0 0h70L20 80H0z" fill="#e9cd78" opacity=".7"/><path d="M120 24v56H62Q104 66 120 24z" fill="#93a55a" opacity=".6"/>${body}</svg>`;
const TREE = (x: number, y: number, r: number): string => `<path d="M${x} ${y}l${r * 1.5} ${r * 0.9}" stroke="#2a183c" stroke-opacity=".36" stroke-width="${r * 1.7}" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="${r}" fill="#3d6547"/>`
  + `<circle cx="${x - r * 0.14}" cy="${y - r * 0.14}" r="${r * 0.8}" fill="#5f8f4a"/><circle cx="${x - r * 0.28}" cy="${y - r * 0.28}" r="${r * 0.48}" fill="#a6c052"/><g fill="#ff8f1c"><circle cx="${x + r * 0.4}" cy="${y - r * 0.1}" r="${r * 0.2}"/><circle cx="${x - r * 0.3}" cy="${y + r * 0.45}" r="${r * 0.2}"/></g>`;
const way = (d: string, w = 18): string => `<path d="${d}" stroke="${SAND}" stroke-width="${w + 5}"/><path d="${d}" stroke="${ASPHALT}" stroke-width="${w}"/><path d="${d}" stroke="${DASH}" stroke-opacity=".6" stroke-width="1.4" stroke-dasharray="6 6"/>`;
/** Pictures of the labels: the thing at its place on the map, seen from above in the same light. */
const ART: Record<Prize, string> = {
  bridge: scene(`<path d="M44-4Q70 30 48 84" stroke="#ecd296" stroke-width="44"/><path d="M44-4Q70 30 48 84" stroke="#4f97a0" stroke-width="35"/><path d="M50 8q8 14 6 30M62 52q-3 12-8 22" stroke="#cfe0c8" stroke-opacity=".6" stroke-width="1.6"/>${way("M-4 40h128")}`
    + '<path d="M30 60h62v7H36z" fill="#2a183c" opacity=".4"/><path d="M28 27h62v26H28z" fill="#7a4632"/><path d="M30 30h58v20H30z" fill="#c98a55"/><path d="M36 30v20M43 30v20M50 30v20M57 30v20M64 30v20M71 30v20M78 30v20M85 30v20" stroke="#7a4632" stroke-width="1.3"/><path d="M27 28h64" stroke="#ffe2b0" stroke-width="3.4"/><path d="M27 52h64" stroke="#e9bd84" stroke-width="3.4"/>'),
  light: scene(`${way("M60 50v40")}${way("M-4 50h128")}<path d="M52 42h16v19H52z" fill="${ASPHALT}"/><path d="M84 40l20 11" stroke="#2a183c" stroke-opacity=".4" stroke-width="13" stroke-linecap="round"/><path d="M86 34v14" stroke="#7a4632" stroke-width="5"/><rect x="73" y="2" width="26" height="42" rx="9" fill="#ffe9c0"/><rect x="75.5" y="4.5" width="21" height="37" rx="7" fill="${INK}"/><circle cx="86" cy="12.5" r="4.7" fill="#ff5a42"/><circle cx="86" cy="23" r="4.7" fill="#ffc93c"/><circle cx="86" cy="33.5" r="4.7" fill="#4fca88"/>${TREE(22, 20, 9)}`),
  roundabout: scene(`${way("M-4 40h128")}${way("M60-4v90")}<circle cx="60" cy="40" r="32" fill="${SAND}"/><circle cx="60" cy="40" r="29" fill="${ASPHALT}"/><circle cx="60" cy="40" r="20" stroke="${DASH}" stroke-opacity=".5" stroke-width="1.4" stroke-dasharray="6 6"/><circle cx="60" cy="40" r="12" fill="${SAND}"/><circle cx="60" cy="40" r="10.5" fill="#9aa851"/>${TREE(59, 39, 8.5)}`),
  motorway: scene(`${way("M28-4v90", 15)}${way("M84-4v90", 15)}${TREE(56, 16, 8)}<path d="M-6 72Q60 24 128 48" stroke="#2a183c" stroke-opacity=".38" stroke-width="20"/><path d="M-6 58Q60 10 128 34" stroke="#7b5c56" stroke-width="24"/><path d="M-6 57Q60 9 128 33" stroke="${RAIL}" stroke-width="21"/><path d="M-6 58Q60 10 128 34" stroke="${DECK}" stroke-width="16.5"/><path d="M-6 58Q60 10 128 34" stroke="#fff0cc" stroke-width="1.5" stroke-dasharray="6 7"/>`),
  tiles: scene([[40, 24, "M-15 0h30"], [80, 26, "M-15 0h15v15"], [60, 57, "M0-15v30M-15 0h30"]].map(([x, y, d]) =>
    `<g transform="translate(${x} ${y})"><path d="M-14-14h28l10 7v28h-28l-10-7z" fill="#2a183c" opacity=".38"/><rect x="-16" y="-16" width="32" height="34" rx="4" fill="#8a4a30"/><rect x="-16" y="-16" width="32" height="32" rx="4" fill="#d9c06a"/><path d="${d}" stroke="${SAND}" stroke-width="16"/><path d="${d}" stroke="${ASPHALT}" stroke-width="12"/><path d="${d}" stroke="${DASH}" stroke-opacity=".7" stroke-width="1.3" stroke-dasharray="4 4"/></g>`).join("")),
};

const ARM_MS = 450;
/** The two reward buttons. They take no click in the first 0.45 s, because they appear where the speed buttons were. Folded, only the title stays, so the map is free. */
export class RewardPanel {
  private readonly root: HTMLElement;
  private readonly buttons: HTMLElement[];
  private shown = "";
  private since = 0;
  private readonly button: HTMLElement;

  constructor(root: HTMLElement, buttons: HTMLElement[]) {
    this.root = root;
    this.buttons = buttons;
    this.button = root.querySelector("#offer-fold")!;
    this.button.addEventListener("click", () => this.fold(!this.folded));
    this.fold(false);
  }

  get folded(): boolean { return this.root.classList.contains("folded"); }
  fold(folded: boolean): void {
    this.root.classList.toggle("folded", folded);
    setIcon(this.button, folded ? "unfold" : "fold");
    setAttr(this.button, "aria-expanded", String(!folded));
    this.button.title = folded ? "Показать награды" : "Свернуть и посмотреть карту";
    setAttr(this.button, "aria-label", this.button.title);
  }

  update(obs: Observation, now: number): void {
    const { stage2 } = obs, offer = stage2?.offer ?? null;
    const name = offer ? JSON.stringify([obs.week, offer, stage2!.inventory, obs.tilesLeft]) : "";
    if (name === this.shown) return;
    if (!this.shown) { this.since = now; this.fold(false); }
    this.shown = name;
    this.root.hidden = !offer;
    if (!offer) return;
    setText(this.root.querySelector("h2")!, `Неделя ${obs.week}: выберите награду`);
    offer.forEach((reward, i) => {
      const { prize, title, more, use, have } = rewardLines(reward, { inventory: stage2!.inventory, tilesLeft: obs.tilesLeft });
      const button = this.buttons[i], key = button.dataset.key ?? "";
      button.dataset.prize = prize;
      button.innerHTML = `<span class="art">${ART[prize]}</span><span class="words"><b></b><em></em><span></span><small></small></span><kbd></kbd>`;
      button.querySelectorAll(".words > *").forEach((node, k) => { node.textContent = [title, have, more, use][k]; });
      button.querySelector("kbd")!.textContent = key;
      button.title = `${title}${more ? ` ${more}` : ""}. ${use}. Клавиша ${key}`;
      button.setAttribute("aria-label", `${title}${more ? ` ${more}` : ""}. ${use}, ${have}`);
    });
  }

  ready(now: number): boolean { return this.shown !== "" && now - this.since >= ARM_MS; }
}

// ---- Messages (idea 82) ----
/** A message with the mark of its network. With `find` the message is a button that shows the market on the map. */
export function fillToast(toast: HTMLElement, text: string, color: Color | null, find: (() => void) | null): void {
  toast.replaceChildren();
  if (color) toast.insertAdjacentHTML("beforeend", networkMark(color));
  const words = document.createElement("span");
  words.textContent = text;
  toast.append(words);
  if (!find) return;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Показать";
  button.title = "Показать рынок на карте";
  button.addEventListener("click", find);
  toast.append(button);
}

// ---- Networks (idea 84) ----
/** Buttons with `data-color`. Hover and focus show a network, a click keeps it on, which is the way for touch. */
export function bindNetworks(root: HTMLElement, show: (color: Color | null) => void): void {
  let kept: Color | null = null, over: Color | null = null;
  const buttons = [...root.querySelectorAll<HTMLElement>("[data-color]")];
  const tell = (): void => {
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.color === kept));
    show(over ?? kept);
  };
  for (const b of buttons) {
    const color = b.dataset.color as Color;
    b.insertAdjacentHTML("afterbegin", networkMark(color));
    b.title = `${NETWORK[color][0].toUpperCase()}${NETWORK[color].slice(1)} сеть: показать на карте`;
    b.setAttribute("aria-label", b.title);
    b.addEventListener("pointerenter", (event) => { if (event.pointerType !== "touch") { over = color; tell(); } });
    b.addEventListener("pointerleave", () => { over = null; tell(); });
    b.addEventListener("focus", () => { if (b.matches(":focus-visible")) { over = color; tell(); } });
    b.addEventListener("blur", () => { over = null; tell(); });
    b.addEventListener("click", () => { kept = kept === color ? null : color; over = null; tell(); });
  }
  tell();
}

// ---- Trips per network (idea 89) ----
export type Trips = Record<Color, number>;
const noTrips = (): Trips => ({ red: 0, blue: 0, green: 0, yellow: 0, purple: 0 });

/** Counts deliveries: a truck that drove to a market one tick ago and drives home now. Needs every tick. */
export class TripCounter {
  readonly trips: Trips;
  constructor(trips: Trips = noTrips()) { this.trips = trips; }
  add(before: Observation, after: Observation): void {
    const loaded = new Map(before.cars.filter((c) => c.status === "toBuilding").map((c) => [c.id, c.color]));
    for (const car of after.cars) if (car.status === "toHome" && loaded.has(car.id)) this.trips[car.color]++;
  }
}

/** Trips per network of a saved game. Plays the log again tick by tick. */
export function countTrips(createGame: CreateGame, log: Pick<GameLog, "config" | "commands">): Trips {
  const game = createGame(log.config), counter = new TripCounter();
  let last = game.observe();
  for (const cmd of log.commands) {
    if (cmd.type !== "step") { game.apply(cmd); continue; }
    for (let i = 0; i < cmd.ticks; i++) {
      if (!game.apply({ type: "step", ticks: 1 }).ok) break;
      const next = game.observe();
      if (next.score !== last.score) counter.add(last, next);
      last = next;
    }
  }
  return counter.trips;
}

/** A row of network marks with their trips. The bar under a number compares the networks. Networks that never opened are left out. */
export function renderTrips(root: HTMLElement, trips: Trips, opened: ReadonlySet<Color>): void {
  const used = COLORS.filter((c) => opened.has(c)), most = Math.max(1, ...used.map((c) => trips[c]));
  root.replaceChildren(...used.map((color) => {
    const row = document.createElement("li"), name = document.createElement("span"), bar = document.createElement("i"), fill = document.createElement("b"), count = document.createElement("strong");
    row.dataset.net = color;
    row.insertAdjacentHTML("afterbegin", networkMark(color));
    name.textContent = NETWORK[color];
    fill.style.width = `${trips[color] / most * 100}%`;
    fill.style.background = PAINT[color].top;
    bar.append(fill);
    count.textContent = String(trips[color]);
    count.title = `${trips[color]} ${form(trips[color], "рейс", "рейса", "рейсов")}`;
    row.append(name, bar, count);
    return row;
  }));
}

// ---- Copy the number of the game (idea 90) ----
const COPIED_MS = 2000;
export function bindCopy(button: HTMLElement, text: () => string): void {
  const usual = button.textContent!;
  let timer = 0;
  button.setAttribute("aria-live", "polite");
  button.addEventListener("click", async () => {
    let done = true;
    try { await navigator.clipboard.writeText(text()); } catch { done = false; }
    button.textContent = done ? "Скопировано" : "Браузер не дал скопировать";
    clearTimeout(timer);
    timer = window.setTimeout(() => { button.textContent = usual; }, COPIED_MS);
  });
}

// ---- Best scores (idea 95) ----
export const BEST_KEY = "apelsinovy-reis/best";
export type Best = Partial<Record<MapName, number>>;

export function parseBest(text: string | null): Best {
  let value: unknown = null;
  try { value = JSON.parse(text ?? "null"); } catch { /* an unreadable text counts as no scores */ }
  const best: Best = {};
  if (typeof value !== "object" || value === null) return best;
  for (const map of ["river", "delta", "lake"] as const) {
    const score = (value as Record<string, unknown>)[map];
    if (Number.isSafeInteger(score) && (score as number) > 0) best[map] = score as number;
  }
  return best;
}

export const withScore = (best: Best, map: MapName, score: number): Best => (score > (best[map] ?? 0) ? { ...best, [map]: score } : best);

/** Slices for 250, 500 and 1000 trips. */
export const slices = (score: number): number => [250, 500, 1000].filter((need) => score >= need).length;

const SLICE = `<svg viewBox="0 0 20 12" aria-hidden="true"><path d="M1 1.2h18a9 9 0 0 1-18 0z" fill="#f07f13"/><path d="M3 1.2h14a7 7 0 0 1-14 0z" fill="#ffe9b8"/><g fill="#ffa62f"><path d="M4.2 2h4.9v4.8A5.7 5.7 0 0 1 4.2 2z"/><path d="M10.9 2h4.9a5.7 5.7 0 0 1-4.9 4.8z"/></g></svg>`;
/** `running` is the score of the game that is not over yet on this map. */
export function bestText(best: number | undefined, running?: number): { text: string; label: string } {
  const label = [running === undefined ? "" : `Сейчас ${running}`, best === undefined ? "" : `Лучший счёт ${best}`].filter(Boolean).join(". ");
  return { text: running !== undefined ? `сейчас ${running}` : best !== undefined ? `лучший ${best}` : "ещё не играли", label: label || "Ещё не играли" };
}

export function renderBest(node: HTMLElement, score: number | undefined, running?: number): void {
  const won = slices(Math.max(score ?? 0, running ?? 0)), { text, label } = bestText(score, running);
  node.innerHTML = `<span></span><span class="slices">${SLICE.repeat(3)}</span>`;
  node.firstElementChild!.textContent = text;
  node.querySelectorAll(".slices svg").forEach((svg, i) => svg.classList.toggle("on", i < won));
  node.title = `${label}. Дольки: за 250, 500 и 1000 рейсов`;
  node.setAttribute("aria-label", `${label}, долек ${won} из 3`);
}

// ---- The list of records in watch mode ----
export const MAP_NAMES: Record<MapName, string> = { river: "Река", delta: "Дельта", lake: "Озеро" };
/** What the list says about a record. `modified` tells whether the file is still the same. */
export interface RecordInfo { modified: number; map: MapName | null; week: number; score: number; status: Observation["status"] }

export const recordOf = (modified: number, map: MapName | undefined, { week, score, status }: Observation): RecordInfo => ({ modified, map: map ?? null, week, score, status });

export function recordText({ map, week, score, status }: RecordInfo): { title: string; line: string; end: string } {
  return {
    title: `${map ? MAP_NAMES[map] : "Поле"}, неделя ${week}`,
    line: `${score} ${form(score, "апельсин", "апельсина", "апельсинов")}`,
    end: status === "won" ? "Победа" : status === "lost" ? "Затор" : "Не закончена",
  };
}

/** The remembered texts of the list. Damaged entries are dropped. */
export function parseRecords(text: string | null): Record<string, RecordInfo> {
  let all: unknown = null;
  try { all = JSON.parse(text ?? "null"); } catch { /* the records are read again */ }
  if (typeof all !== "object" || all === null) return {};
  const whole = Number.isSafeInteger;
  return Object.fromEntries(Object.entries(all as Record<string, RecordInfo>).filter(([, r]) => typeof r === "object" && r !== null
    && whole(r.modified) && whole(r.week) && whole(r.score) && (r.map === null || r.map in MAP_NAMES) && ["playing", "won", "lost"].includes(r.status)));
}

// ---- The orange of the title (idea 96) ----
export const STRIPS = 5;
const JUICE_MS = 3000;
/** Every click takes a strip of peel off. After the fifth one the orange is a glass of juice for 3 seconds. */
export function bindTitleOrange(button: HTMLElement): void {
  let clicks = 0, timer = 0;
  const strips = Array.from({ length: STRIPS }, (_, i) => `<path class="strip" d="${sector(13.5, i / STRIPS, (i + 1) / STRIPS)}" fill="#ff8f1c"/>`).join("");
  const flesh = Array.from({ length: 10 }, (_, i) => `<path d="${sector(10.6, (i + 0.1) / 10, (i + 0.9) / 10)}"/>`).join("");
  button.innerHTML = `<svg viewBox="0 0 34 34" aria-hidden="true"><g class="whole" transform="translate(16 19)"><circle r="13" fill="#ffe9b8"/><g fill="#ffb347">${flesh}</g>`
    + `${strips}<circle class="shine" cx="-4" cy="-4.5" r="4" fill="#ffc873"/><ellipse cx="6" cy="-13" rx="7" ry="3.5" transform="rotate(-25 6 -13)" fill="#4f9a3f"/></g>`
    + `<g class="juice"><path d="m21 9 5-8" stroke="#e8505b" stroke-width="2.4" stroke-linecap="round"/><path d="M6 8h20l-2.6 23a2 2 0 0 1-2 1.8H10.6a2 2 0 0 1-2-1.8z" fill="#fbf1dc" opacity=".45"/>`
    + `<path d="M7 14h18l-1.9 16.2a1.5 1.5 0 0 1-1.5 1.3H10.4a1.5 1.5 0 0 1-1.5-1.3z" fill="#ffa62f"/><circle cx="25" cy="10" r="5.5" fill="#ffe9b8"/><circle cx="25" cy="10" r="4" fill="#ff9a1f"/></g></svg>`;
  const show = (): void => {
    const juice = clicks >= STRIPS;
    button.dataset.state = juice ? "juice" : clicks > 0 ? "peeled" : "";
    button.querySelectorAll(".strip").forEach((s, i) => s.classList.toggle("off", i < clicks));
    button.title = juice ? "Апельсиновый сок" : "Почистить апельсин";
    button.setAttribute("aria-label", juice ? "Апельсиновый сок" : `Почистить апельсин: снято ${clicks} из ${STRIPS}`);
  };
  button.addEventListener("click", () => {
    if (clicks >= STRIPS) return;
    clicks++;
    show();
    if (clicks === STRIPS) { clearTimeout(timer); timer = window.setTimeout(() => { clicks = 0; show(); }, JUICE_MS); }
  });
  show();
}

// ---- The volume ----
const LEVELS = ["Звук: выключен", "Звук: тихо", "Звук: громко"];
/** The waves of the icon show the level 0, 1 or 2. The text stands beside it where the page has room. */
export function renderVolume(button: HTMLElement, level: number): void {
  if (!button.firstChild) button.innerHTML = `${icon("sound")}<span></span>`;
  button.dataset.level = String(level);
  setText(button.lastElementChild!, LEVELS[level]);
  button.title = `${LEVELS[level]}. Клавиша M`;
  button.setAttribute("aria-label", LEVELS[level]);
}

// ---- The menu of a small window ----
/** The button opens and closes the rest of the header. A click outside or Escape closes it. */
export function bindMenu(button: HTMLElement, header: HTMLElement): { close(): void } {
  const set = (open: boolean): void => {
    header.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
    button.title = open ? "Закрыть меню" : "Меню";
    button.setAttribute("aria-label", button.title);
    setIcon(button, open ? "close" : "menu");
  };
  button.addEventListener("click", () => set(!header.classList.contains("open")));
  document.addEventListener("pointerdown", (event) => { if (!header.contains(event.target as Node)) set(false); }, { capture: true });
  header.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !header.classList.contains("open")) return;
    event.stopPropagation();
    set(false);
    button.focus();
  });
  set(false);
  return { close: () => set(false) };
}
