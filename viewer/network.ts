// Which farms reach a market of their network, and along which cells. No DOM.
import { DIAGONAL_EXTRA_TICKS, TICKS_PER_CELL } from "../src/types.ts";
import type { Observation, Point } from "../src/types.ts";
import { isFar, key, middle, motorwayControl, onCurve, samePoint } from "./geometry.ts";

/** Ids of farms with their way to the closest market of their color, and ids of markets that have a farm. */
export interface Connections { farms: Map<number, Point[]>; markets: Set<number> }

export function findConnections(obs: Observation): Connections {
  const links = new Map<string, { to: Point; ticks: number }[]>();
  const link = (from: Point, to: Point, ticks: number): void => {
    const list = links.get(key(from));
    if (list) list.push({ to, ticks }); else links.set(key(from), [{ to, ticks }]);
  };
  for (const { a, b } of obs.edges) {
    const ticks = TICKS_PER_CELL + (a.x !== b.x && a.y !== b.y ? DIAGONAL_EXTRA_TICKS : 0);
    link(a, b, ticks);
    link(b, a, ticks);
  }
  for (const m of obs.stage2?.motorways ?? []) { link(m.from, m.to, m.ticks); link(m.to, m.from, m.ticks); }
  const ends = new Set([...obs.houses, ...obs.buildings].map((o) => key(o.pos)));
  const found: Connections = { farms: new Map(), markets: new Set() };
  for (const farm of obs.houses) {
    const goals = obs.buildings.filter((b) => b.color === farm.color);
    // Dijkstra on some hundred cells. Trucks start and end at objects but do not pass through them.
    const best = new Map([[key(farm.pos), { at: farm.pos, ticks: 0, from: null as string | null }]]), open = new Set(best.keys());
    while (open.size > 0) {
      let name = "";
      for (const o of open) if (!name || best.get(o)!.ticks < best.get(name)!.ticks) name = o;
      open.delete(name);
      const { ticks } = best.get(name)!, goal = goals.find((b) => key(b.pos) === name);
      if (goal) {
        found.markets.add(goal.id);
        if (!found.farms.has(farm.id)) {
          const way: Point[] = [];
          for (let k: string | null = name; k; k = best.get(k)!.from) way.unshift(best.get(k)!.at);
          found.farms.set(farm.id, way);
        }
      }
      if (ends.has(name) && !samePoint(best.get(name)!.at, farm.pos)) continue;
      for (const { to, ticks: more } of links.get(name) ?? []) {
        const known = best.get(key(to));
        if (known && known.ticks <= ticks + more) continue;
        best.set(key(to), { at: to, ticks: ticks + more, from: name });
        open.add(key(to));
      }
    }
  }
  return found;
}

/** Points along the middle of the road through `way`, about 0.15 cells apart, also over motorways. */
export function routePoints(way: Point[], width: number, height: number, motorways: { from: Point; to: Point }[]): Point[] {
  const points: Point[] = [way[0]];
  const curve = (a: Point, c: Point, b: Point): void => {
    const steps = Math.max(2, Math.ceil((Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y)) / 0.15));
    for (let i = 1; i <= steps; i++) { const { x, y } = onCurve(a, c, b, i / steps); points.push({ x, y }); }
  };
  for (let i = 1; i < way.length; i++) {
    const last = way[i - 1], here = way[i], next = way[i + 1], from = points[points.length - 1];
    if (isFar(last, here)) { // the control point depends on the order of the ends
      const m = motorways.find((m) => samePoint(m.from, here) && samePoint(m.to, last)) ?? { from: last, to: here };
      curve(from, motorwayControl(m.from, m.to, width, height), here);
    } else if (!next || isFar(here, next)) curve(from, middle(from, here), here);
    else { if (i === 1) curve(from, middle(from, middle(last, here)), middle(last, here)); curve(points[points.length - 1], here, middle(here, next)); }
  }
  return points;
}
