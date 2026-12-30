// The parts of the page that both modes share.
import type { Color, Item, Observation, Reward } from "../src/types.ts";
import { CrateMeter, setNumber, WeekMeter } from "./detail/ui.ts";

export const ITEMS: Record<Item, string> = { bridge: "Мосты", light: "Светофоры", roundabout: "Кольца", motorway: "Магистрали" };
export const NETWORKS: Record<Color, string> = { red: "красная", blue: "синяя", green: "зелёная", yellow: "жёлтая", purple: "фиолетовая" };
export const ITEM_NAMES = { light: "Светофор", roundabout: "Кольцо", motorway: "Магистраль" } as const;
const STATUS = { playing: "Идёт", won: "Победа", lost: "Затор" } as const;

export const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** One of the two modes of the page. The entry point calls the methods of the mode that is on screen. */
export interface Mode {
  enter(): void;
  leave(): void;
  frame(now: number, elapsed: number): void; // `elapsed` in seconds
  redraw(): void; // the size of the board or the camera changed
  cancel(): void; // the camera took the finger
  highlight(network: Color | null): void; // the network under the pointer in the list
  holds?(): boolean; // a finger or the mouse draws, so the map must not get another size now
}

/** Writes only what changed: a new text makes the browser compute the layout of the page again. */
export function setText(node: HTMLElement, text: string): void { if (node.textContent !== text) node.textContent = text; }

/** The numbers of the header. One object for both modes. */
export class Stats {
  private readonly week = new WeekMeter(el("week-dial"), el("week-bar"));
  private readonly crates = new CrateMeter(el("crates"));
  private readonly networks = [...document.querySelectorAll<HTMLElement>("#networks [data-color]")];

  /** `share` is the part of the week that has passed. */
  show(obs: Observation, share: number): void {
    const { stage2 } = obs;
    // The week of the core is already one higher while the reward is open.
    if (stage2?.offer) this.week.update(obs.week - 1, 1); else this.week.update(obs.week, share);
    this.crates.update(obs.score);
    setNumber(el("week"), obs.week, 26);
    setNumber(el("score"), obs.score, 34);
    setText(el("goal"), `из ${obs.target}`);
    setText(el("tiles"), String(obs.tilesLeft));
    setText(el("status"), STATUS[obs.status]);
    el("status").dataset.status = obs.status;
    el("inventory").hidden = !stage2;
    if (stage2) for (const item of Object.keys(ITEMS)) setText(el(`item-${item}`), String(stage2.inventory[item as Item]));
    for (const row of this.networks) row.hidden = ![...obs.houses, ...obs.buildings].some((o) => o.color === row.dataset.color);
  }
}

export function rewardText(reward: Reward): string {
  return reward.item ? `${ITEMS[reward.item]} +${reward.count}\nПлитки +${reward.tiles}` : `Только плитки\n+${reward.tiles}`;
}
