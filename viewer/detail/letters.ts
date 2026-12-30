// The lettering of the game. Every letter is a road: one line with round ends, cap height 10. No font file is needed.
const GLYPHS: Record<string, [line: string, width: number, left: number, right: number]> = {
  // The last two numbers are the room at both sides: 1 for an upright, less for a round or an open side.
  "А": ["M0 10 L3.5 0 H4.5 L8 10 M1.5 6.9 H6.5", 8, 0.4, 0.4], "Б": ["M5.8 0 H0 V10 H3.4 Q6.2 10 6.2 7.2 Q6.2 4.4 3.4 4.4 H0", 6.2, 1, 0.75],
  "В": ["M0 4.7 H3.4 Q6.4 4.7 6.4 7.3 Q6.4 10 3.6 10 H0 V0 H3.2 Q5.8 0 5.8 2.35 Q5.8 4.7 3.2 4.7", 6.4, 1, 0.75], "Д": ["M0 12 V10 H8.4 V12 M1.4 10 Q2.4 8 2.4 4 V0 H7 V10", 8.4, 0.6, 0.6],
  "Е": ["M5.8 0 H0 V10 H5.8 M0 4.8 H5", 5.8, 1, 0.65], "И": ["M0 0 V10 L6.8 0 V10", 6.8, 1, 1], "Й": ["M0 0 V10 L6.8 0 V10 M0.9 -5 Q1.1 -3.3 3.4 -3.3 Q5.7 -3.3 5.9 -5", 6.8, 1, 1],
  "Л": ["M0 10 Q2 10 2 7 V0 H7 V10", 7, 0.5, 1], "Н": ["M0 0 V10 M6.8 0 V10 M0 4.9 H6.8", 6.8, 1, 1],
  "О": ["M2.9 0 H4.5 Q7.4 0 7.4 2.9 V7.1 Q7.4 10 4.5 10 H2.9 Q0 10 0 7.1 V2.9 Q0 0 2.9 0 Z", 7.4, 0.8, 0.8], "П": ["M0 10 V0 H6.8 V10", 6.8, 1, 1],
  "Р": ["M0 10 V0 H3.4 Q6.4 0 6.4 2.95 Q6.4 5.9 3.4 5.9 H0", 6.4, 1, 0.55], "С": ["M7 3 Q7 0 4.2 0 H2.9 Q0 0 0 2.9 V7.1 Q0 10 2.9 10 H4.2 Q7 10 7 7", 7, 0.8, 0.65],
  "Т": ["M0 0 H7 M3.5 0 V10", 7, 0.35, 0.35], "У": ["M0 0 V2.6 Q0 5.4 2.8 5.4 H6.4 M6.4 0 V7.2 Q6.4 10 3.6 10 H1", 6.4, 0.7, 1], "З": ["M0 2 Q.4 0 2.6 0 H3.2 Q5.8 0 5.8 2.4 Q5.8 4.7 3.2 4.7 H2 M3.2 4.7 Q6.2 4.7 6.2 7.3 Q6.2 10 3.2 10 H2.6 Q.2 10 0 8", 6.2, 0.6, 0.75],
  "Ь": ["M0 0 V10 H3.4 Q6.2 10 6.2 7.2 Q6.2 4.4 3.4 4.4 H0", 6.2, 1, 0.6], "Ы": ["M0 0 V10 H2.8 Q5.6 10 5.6 7.2 Q5.6 4.4 2.8 4.4 H0 M8.9 0 V10", 8.9, 1, 1],
  "0": ["M2.8 0 H3.6 Q6.4 0 6.4 2.8 V7.2 Q6.4 10 3.6 10 H2.8 Q0 10 0 7.2 V2.8 Q0 0 2.8 0 Z", 6.4, 0.8, 0.8], "1": ["M0 2.2 L2.6 0 V10", 2.6, 0.5, 1],
  "2": ["M0 2.6 Q0 0 2.8 0 H3.4 Q6.2 0 6.2 2.6 Q6.2 4.2 4.8 5.4 L0 10 H6.4", 6.4, 0.8, 0.8], "3": ["M0 2 Q.4 0 2.6 0 H3.2 Q5.8 0 5.8 2.4 Q5.8 4.7 3.2 4.7 H2 M3.2 4.7 Q6.2 4.7 6.2 7.3 Q6.2 10 3.2 10 H2.6 Q.2 10 0 8", 6.2, 0.7, 0.8],
  "4": ["M4.8 10 V0 L0 7 H6.6", 6.6, 0.6, 0.6], "5": ["M5.8 0 H.6 L.2 4.4 Q1.2 4 3 4 Q6.2 4 6.2 7 Q6.2 10 3 10 Q.4 10 0 8.2", 6.2, 0.8, 0.8],
  "6": ["M5.8 1.8 Q5.2 0 3.2 0 Q0 0 0 4 V7 Q0 10 3.1 10 Q6.2 10 6.2 7.1 Q6.2 4.2 3.1 4.2 Q.8 4.2 0 6", 6.2, 0.8, 0.8], "7": ["M0 0 H6.2 L2 10", 6.2, 0.7, 0.5],
  "8": ["M3.1 4.7 Q.3 4.7 .3 2.35 Q.3 0 3.1 0 Q5.9 0 5.9 2.35 Q5.9 4.7 3.1 4.7 Q0 4.7 0 7.35 Q0 10 3.1 10 Q6.2 10 6.2 7.35 Q6.2 4.7 3.1 4.7", 6.2, 0.8, 0.8],
  "9": ["M.4 8.2 Q1 10 3 10 Q6.2 10 6.2 6 V3 Q6.2 0 3.1 0 Q0 0 0 2.9 Q0 5.8 3.1 5.8 Q5.4 5.8 6.2 4", 6.2, 0.8, 0.8],
};

export interface Line { items: { line: string; x: number; letter: string }[]; width: number }
/** Places the letters of a line. `gap` is the free room between two uprights, `weight` the width of the road. */
export function setLine(text: string, gap: number, weight: number): Line {
  const items: Line["items"] = [];
  let x = 0, room = 0, width = 0;
  for (const letter of text) {
    const [line, w, left, right] = GLYPHS[letter];
    if (items.length > 0) x += weight + gap * (room + left) / 2;
    items.push({ line, x, letter });
    x += w;
    width = x;
    room = right;
  }
  return { items, width };
}

interface Look { height: number; weight?: number; gap?: number }
/** `height` is the height of a capital in CSS pixels. `coats` are strokes from the lowest to the highest: color and width. */
function svg(text: string, coats: [color: string, width: number, dash?: string][], { height, weight = 2.7, gap = 1.5 }: Look): string {
  const { items, width } = setLine(text, gap, weight), edge = Math.max(...coats.map(([, w]) => w)) / 2 + 0.1;
  const top = text.includes("Й") ? 5 : 0, low = text.includes("Д") ? 2 : 0, w = width + edge * 2, h = 10 + top + low + edge * 2;
  const letters = items.map(({ line, x }) => `<path transform="translate(${x.toFixed(2)})" d="${line}"/>`).join("");
  const layers = coats.map(([color, wide, dash]) => `<g stroke="${color}" stroke-width="${wide}"${dash ? ` stroke-dasharray="${dash}"` : ""}>${letters}</g>`).join("");
  return `<svg class="letters" viewBox="${-edge} ${(-edge - top).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}" width="${(w * height / 10).toFixed(1)}" height="${(h * height / 10).toFixed(1)}"`
    + ` fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${layers}</svg>`;
}

/** Letters in one color, the color of the text around them. */
export const letters = (text: string, look: Look): string => svg(text, [["currentColor", look.weight ?? 2.7]], look);
