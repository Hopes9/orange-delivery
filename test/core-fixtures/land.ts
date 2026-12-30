// Independent land check for the spawn tests: 4-neighbour land regions, without the core's own code.
import type { Observation, Point } from "../../src/types.ts";
import { inside, key, solidCells } from "./player.ts";

function pieces(o: Observation, blocked: Set<string>): Map<string, number> {
  const region = new Map<string, number>();
  let count = 0;
  for (let y = 0; y < o.height; y++) {
    for (let x = 0; x < o.width; x++) {
      if (blocked.has(`${x},${y}`) || region.has(`${x},${y}`)) continue;
      const queue: Point[] = [{ x, y }];
      region.set(`${x},${y}`, count);
      for (const c of queue) {
        for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
          const n = { x: c.x + dx, y: c.y + dy };
          if (inside(n) && !blocked.has(key(n)) && !region.has(key(n))) { region.set(key(n), count); queue.push(n); }
        }
      }
      count++;
    }
  }
  return region;
}

export function landRegionCheck(start: Observation) {
  const water = new Set(start.stage2!.water.map(key));
  const land = pieces(start, water);
  const count = new Set(land.values()).size;
  return {
    count,
    region: (p: Point): number => land.get(key(p))!,
    /** True if objects did not split any region. */
    onePiece: (o: Observation): boolean => new Set(pieces(o, new Set([...water, ...solidCells(o)])).values()).size === count,
  };
}
