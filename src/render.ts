// Turns an Observation into compact text for a language model.
import type { Building, Car, GameEvent, House, Item, Observation, Point, Reward, Stage2State } from "./types.ts";
import { CIRCLE_PIN_CAP, CIRCLE_PIN_LIMIT, OVERFLOW_LIMIT, PIN_CAP, PIN_LIMIT } from "./types.ts";

export const WAIT_REPORT_TICKS = 10;
export const PINS_REPORT_LIMIT = 3;
export const CIRCLE_PINS_REPORT_LIMIT = 4;
export const HOLDUP_REPORT_CELLS = 5;
export const ITEMS: Item[] = ["bridge", "light", "roundabout", "motorway"];

const key = (p: Point): string => `${p.x},${p.y}`;

/** Ids of houses and buildings that have a road route to a partner of the same color. */
export function findConnected(obs: Observation): { houses: Set<number>; buildings: Set<number> } {
  const links = new Map<string, string[]>();
  const link = (a: string, b: string): void => {
    const list = links.get(a);
    if (list) list.push(b);
    else links.set(a, [b]);
  };
  const join = (a: Point, b: Point): void => {
    link(key(a), key(b));
    link(key(b), key(a));
  };
  for (const { a, b } of obs.edges) join(a, b);
  for (const { from, to } of obs.stage2?.motorways ?? []) join(from, to);
  const buildingAt = new Map(obs.buildings.map((b) => [key(b.pos), b]));
  const blocked = new Set([...buildingAt.keys(), ...obs.houses.map((h) => key(h.pos))]);

  const houses = new Set<number>();
  const buildings = new Set<number>();
  for (const house of obs.houses) {
    const start = key(house.pos);
    const seen = new Set([start]);
    const queue = [start];
    for (const cell of queue) {
      const building = buildingAt.get(cell);
      if (building?.color === house.color) {
        houses.add(house.id);
        buildings.add(building.id);
      }
      // Cars cannot drive through houses or buildings, so the search ends there.
      if (cell !== start && blocked.has(cell)) continue;
      for (const next of links.get(cell) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
  }
  return { houses, buildings };
}

/** Each cell is a glyph followed by dashes when it is linked to the cell on its right. Rows between cells hold the other links. */
export function renderMap(obs: Observation): string {
  const glyphs = new Map<string, string>();
  for (const p of obs.roads) glyphs.set(key(p), "o");
  for (const p of obs.stage2?.water ?? []) glyphs.set(key(p), "~");
  for (const bridge of obs.stage2?.bridges ?? []) for (const p of bridge.cells) glyphs.set(key(p), "=");
  for (const c of obs.cars) {
    const under = glyphs.get(key(c.pos));
    if (under === "o") glyphs.set(key(c.pos), "*");
    if (under === "=") glyphs.set(key(c.pos), "#");
  }
  for (const c of obs.stage2?.controls ?? []) glyphs.set(key(c.at), c.item === "light" ? "L" : "@");
  for (const m of obs.stage2?.motorways ?? []) for (const p of [m.from, m.to]) glyphs.set(key(p), "M");
  for (const h of obs.houses) glyphs.set(key(h.pos), h.color[0].toLowerCase());
  for (const b of obs.buildings) {
    for (const p of b.cells ?? []) glyphs.set(key(p), "x");
    glyphs.set(key(b.pos), b.color[0].toUpperCase());
  }

  // Links are keyed by the upper left cell of the pair or of the 2x2 square they are in.
  const right = new Set<string>();
  const down = new Set<string>();
  const diagonal = new Map<string, string>();
  for (const { a, b } of obs.edges) {
    const corner = `${Math.min(a.x, b.x)},${Math.min(a.y, b.y)}`;
    if (a.y === b.y) right.add(corner);
    else if (a.x === b.x) down.add(corner);
    else diagonal.set(corner, (a.x < b.x) === (a.y < b.y) ? "\\" : "/");
  }

  // Stage 2 cells are 4 wide, so a diagonal sits exactly halfway between two columns.
  const pitch = obs.stage2 ? 4 : 3;
  const xs = Array.from({ length: obs.width }, (_, x) => x);
  const ruler = ("y\\x " + xs.map((x) => String(x).padEnd(pitch)).join("")).trimEnd();
  const lines = [ruler];
  for (let y = 0; y < obs.height; y++) {
    const cells = xs.map((x) => (glyphs.get(`${x},${y}`) ?? ".") + (right.has(`${x},${y}`) ? "-" : " ").repeat(pitch - 1));
    lines.push((String(y).padStart(3) + " " + cells.join("")).trimEnd());
    if (y < obs.height - 1) {
      const links = xs.map((x) => `${down.has(`${x},${y}`) ? "|" : " "} ${diagonal.get(`${x},${y}`) ?? " "}`.padEnd(pitch));
      lines.push(("    " + links.join("")).trimEnd());
    }
  }
  lines.push(ruler);
  return lines.join("\n");
}

/** Stage 2 buildings cover several cells, and `pos` is the entrance. */
function buildingPlace(b: Building): string {
  if (!b.cells) return `at ${key(b.pos)} ${b.color}`;
  const xs = b.cells.map((c) => c.x);
  const ys = b.cells.map((c) => c.y);
  return `${b.kind ? `${b.kind} ` : ""}entrance at ${key(b.pos)} ${b.color} footprint ${Math.min(...xs)},${Math.min(...ys)} to ${Math.max(...xs)},${Math.max(...ys)}`;
}

/** Pins of a building that no car is driving to. */
function pinsWithoutCar(b: Building, cars: Car[]): number {
  return Math.max(0, b.pins - cars.filter((c) => c.status === "toBuilding" && c.targetId === b.id).length);
}

function buildingLine(b: Building, cars: Car[]): string {
  const limits = !b.kind ? "" : b.kind === "circle"
    ? `limit ${CIRCLE_PIN_LIMIT}, cap ${CIRCLE_PIN_CAP}, `
    : `limit ${PIN_LIMIT}, cap ${PIN_CAP}, `;
  return `  building ${b.id} ${buildingPlace(b)} pins ${b.pins} (${limits}${pinsWithoutCar(b, cars)} without a car) overflow ${b.overflowTicks}/${OVERFLOW_LIMIT}`;
}

function houseLine(h: House, connected: Set<number>): string {
  return `  house ${h.id} at ${key(h.pos)} ${h.color} ${connected.has(h.id) ? "connected" : "NOT CONNECTED"}`;
}

const LEGEND = [
  "legend: o road, * road with a car, R/B red/blue building, r/b red/blue house, . empty",
  "        -- and | link two cells; neighbours without a link are not connected",
];

const LEGEND_STAGE2 = [
  "legend: . empty land, o road, * road with a car, ~ water, = bridge, # bridge with a car",
  "        L light, @ roundabout, M motorway end; M hides L and @, cars on L, @ and M are not marked",
  "        R B G Y P building entrance (red blue green yellow purple), x other cells of a building",
  "        r b g y p house of that color",
  "        --- links left and right, | links up and down, \\ links upper left and lower right,",
  "        / links upper right and lower left; neighbours without a link are not connected",
];

function headerLine(obs: Observation): string {
  const map = obs.stage2 ? ` | map ${obs.stage2.map}` : "";
  return `tick ${obs.tick} | week ${obs.week} | score ${obs.score}/${obs.target} | tiles ${obs.tilesLeft} | status ${obs.status}${map}`;
}

const listOrNone = (lines: string[]): string[] => (lines.length > 0 ? lines : ["  none"]);

export const renderReward = (r: Reward): string => `${r.tiles} tiles${r.item ? ` + ${r.count} ${r.item}` : ""}`;

function inventoryLines({ inventory, offer }: Stage2State): string[] {
  const lines = [`inventory: ${ITEMS.map((item) => `${item} ${inventory[item]}`).join(", ")}`];
  if (offer) {
    lines.push("offer (step is blocked until you choose 1 or 2):", ...offer.map((r, i) => `  ${i + 1}: ${renderReward(r)}`));
  } else {
    lines.push("offer: none");
  }
  return lines;
}

function structureLines(stage2: Stage2State, cars: Car[]): string[] {
  const ends = (cells: Point[]): string => {
    const [first, last] = [key(cells[0]), key(cells[cells.length - 1])];
    return first === last ? first : `${first} to ${last}`;
  };
  return [
    "bridges:",
    ...listOrNone(stage2.bridges.map((b) => `  bridge ${b.id} at ${ends(b.cells)}`)),
    "lights and roundabouts:",
    ...listOrNone(stage2.controls.map((c) => `  ${c.item} at ${key(c.at)}`)),
    "motorways:",
    ...listOrNone(stage2.motorways.map((m) => {
      const driving = cars.filter((c) => c.motorway?.id === m.id).length;
      return `  motorway ${m.id} ${key(m.from)} <-> ${key(m.to)} ${m.ticks} ticks, cars on it ${driving}`;
    })),
  ];
}

function waitingLines(obs: Observation): string[] {
  const waiting = obs.cars.filter((c) => c.waiting > WAIT_REPORT_TICKS).sort((a, b) => b.waiting - a.waiting);
  return [
    `cars waiting over ${WAIT_REPORT_TICKS} ticks:${waiting.length > 0 ? "" : " none"}`,
    ...waiting.map((c) => `  car ${c.id} ${c.color} at ${key(c.pos)}${c.motorway ? ` on motorway ${c.motorway.id}` : ""} waiting ${c.waiting} ticks, ` +
      (c.status === "toBuilding" ? `to building ${c.targetId}` : `to house ${c.houseId}`)),
  ];
}

/** Demand and cars per color. A free car helps only when its house is connected. */
function supplyLines(obs: Observation, connectedHouses: Set<number>): string[] {
  const colors = [...new Set([...obs.buildings, ...obs.houses].map((o) => o.color))];
  return [
    "supply by color (waiting = pins without a car):",
    ...colors.map((color) => {
      const waiting = obs.buildings.filter((b) => b.color === color).reduce((sum, b) => sum + pinsWithoutCar(b, obs.cars), 0);
      const cars = obs.cars.filter((c) => c.color === color);
      const free = cars.filter((c) => c.status === "home");
      const usable = free.filter((c) => connectedHouses.has(c.houseId));
      return `  ${color}: pins waiting ${waiting}, cars total ${cars.length}, cars free ${free.length} (${usable.length} in connected houses)`;
    }),
  ];
}

/** Road cells where cars are held up now, and the junctions they may be waiting for. */
function holdupLines(obs: Observation): string[] {
  const links = new Map<string, Set<string>>();
  const join = (a: string, b: string): void => {
    for (const [from, to] of [[a, b], [b, a]]) links.set(from, (links.get(from) ?? new Set()).add(to));
  };
  for (const { a, b } of obs.edges) join(key(a), key(b));
  const houses = new Set(obs.houses.map((h) => key(h.pos)));
  const roads = new Set(obs.roads.map(key));
  const ends = new Set((obs.stage2?.motorways ?? []).flatMap((m) => [key(m.from), key(m.to)]));
  const controls = new Map((obs.stage2?.controls ?? []).map((c) => [key(c.at), c.item]));
  // The junction rule: edges to houses do not count, a motorway end does.
  const edgeCount = (cell: string): number =>
    [...(links.get(cell) ?? [])].filter((next) => !houses.has(next)).length + (ends.has(cell) ? 1 : 0);
  const info = (cell: string): string => `${edgeCount(cell)} edges, ${controls.get(cell) ?? "no control"}`;

  const held = new Map<string, { cars: number; longest: number; ahead: Set<string> }>();
  for (const car of obs.cars) {
    const pos = key(car.pos);
    if (car.waiting <= WAIT_REPORT_TICKS || !roads.has(pos)) continue;
    // On a motorway the car is blocked by the exit cell, far from `pos`.
    const place = car.motorway ? `motorway ${car.motorway.id} before its exit ${key(car.motorway.to)}` : `${pos} (${info(pos)})`;
    const next = car.motorway ? [key(car.motorway.to)] : [...(links.get(pos) ?? [])].filter((c) => !car.from || c !== key(car.from));
    const entry = held.get(place) ?? { cars: 0, longest: 0, ahead: new Set<string>() };
    entry.cars++;
    entry.longest = Math.max(entry.longest, car.waiting);
    for (const cell of next) if (roads.has(cell) && edgeCount(cell) >= 3) entry.ahead.add(cell);
    held.set(place, entry);
  }
  const worst = [...held].sort(([, a], [, b]) => b.cars - a.cars || b.longest - a.longest).slice(0, HOLDUP_REPORT_CELLS);
  return [
    `cells where cars wait over ${WAIT_REPORT_TICKS} ticks, worst ${HOLDUP_REPORT_CELLS} (edges without houses, junction = 3 or more):${worst.length > 0 ? "" : " none"}`,
    ...worst.map(([place, { cars, longest, ahead }]) =>
      `  ${place}: cars ${cars}, longest ${longest} ticks, junctions ahead: ${[...ahead].map((c) => `${c} (${info(c)})`).join(", ") || "none"}`),
  ];
}

/** The whole state. `brief` leaves out the map and the legend. */
export function renderState(obs: Observation, brief = false): string {
  const count = (status: Car["status"]): number => obs.cars.filter((c) => c.status === status).length;
  const connected = findConnected(obs);
  const map = brief ? [] : [renderMap(obs), ...(obs.stage2 ? LEGEND_STAGE2 : LEGEND), ""];
  return [
    headerLine(obs),
    "",
    ...map,
    ...(obs.stage2 ? [...inventoryLines(obs.stage2), ...structureLines(obs.stage2, obs.cars)] : []),
    obs.stage2
      ? `buildings (overflow grows above ${PIN_LIMIT} pins for a square and above ${CIRCLE_PIN_LIMIT} for a circle, loss at ${OVERFLOW_LIMIT}):`
      : `buildings (overflow grows above ${PIN_LIMIT} pins, loss at ${OVERFLOW_LIMIT}):`,
    ...listOrNone(obs.buildings.map((b) =>
      buildingLine(b, obs.cars) + (obs.stage2 && !connected.buildings.has(b.id) ? " NOT CONNECTED" : ""))),
    "houses (connected = road route to a building of the same color):",
    ...listOrNone(obs.houses.map((h) => houseLine(h, connected.houses))),
    `cars: ${count("home")} home, ${count("toBuilding")} to building, ${count("toHome")} to home`,
    ...(obs.stage2 ? [...supplyLines(obs, connected.houses), ...holdupLines(obs)] : []),
    ...waitingLines(obs),
  ].join("\n");
}

/** Only what may need an action: used by `step --brief`. */
export function renderProblems(obs: Observation): string {
  const connected = findConnected(obs);
  const busy = obs.buildings.filter((b) =>
    b.pins > (b.kind === "circle" ? CIRCLE_PINS_REPORT_LIMIT : PINS_REPORT_LIMIT) || b.overflowTicks > 0);
  const limits = obs.stage2
    ? `squares with over ${PINS_REPORT_LIMIT} pins, circles with over ${CIRCLE_PINS_REPORT_LIMIT}`
    : `buildings with over ${PINS_REPORT_LIMIT} pins`;
  const apart = [
    ...obs.buildings.filter((b) => !connected.buildings.has(b.id)).map((b) => `  building ${b.id} ${buildingPlace(b)}`),
    ...obs.houses.filter((h) => !connected.houses.has(h.id)).map((h) => `  house ${h.id} at ${key(h.pos)} ${h.color}`),
  ];
  return [
    headerLine(obs),
    ...(obs.stage2 ? inventoryLines(obs.stage2) : []),
    `${limits} or any overflow:${busy.length > 0 ? "" : " none"}`,
    ...busy.map((b) => buildingLine(b, obs.cars)),
    `not connected to a partner of the same color:${apart.length > 0 ? "" : " none"}`,
    ...apart,
    ...(obs.stage2 ? [...supplyLines(obs, connected.houses), ...holdupLines(obs)] : []),
    ...waitingLines(obs),
  ].join("\n");
}

/** `after` is the state after the step. It supplies the footprint, which events do not carry. */
export function renderEvent(e: GameEvent, after?: Observation): string {
  const at = `tick ${e.tick}: `;
  switch (e.type) {
    case "houseSpawned": return `${at}new ${e.color} house ${e.id} at ${key(e.pos)}`;
    case "buildingSpawned": {
      const building = after?.buildings.find((b) => b.id === e.id);
      // Every building spawns as a square, even if it is a circle by the end of the step.
      return building?.cells
        ? `${at}new building ${e.id} ${buildingPlace({ ...building, kind: building.kind && "square" })}`
        : `${at}new ${e.color} building ${e.id} at ${key(e.pos)}`;
    }
    case "buildingUpgraded":
      return `${at}building ${e.id} became a circle, pin limit ${CIRCLE_PIN_LIMIT}, cap ${CIRCLE_PIN_CAP}, orders twice as often`;
    case "week":
      // Stage 2 weeks add 0 tiles and bring an offer.
      return `${at}week ${e.week} started, ${e.tilesAdded > 0 ? `+${e.tilesAdded} tiles` : "a reward offer is open"}`;
    case "overflowStarted": return `${at}building ${e.id} started to overflow`;
    case "gameOver": return `${at}GAME LOST, building ${e.buildingId} overflowed`;
    case "targetReached": return `${at}GAME WON, target reached`;
  }
}
