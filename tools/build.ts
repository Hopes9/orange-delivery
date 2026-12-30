// Builds dist/: the game as plain files that any static hosting can serve, also from a subfolder.
// It follows the imports from viewer/client.ts and takes nothing else, so saved games never get in.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Replaces text that must be there exactly once, so a change in the source cannot pass unnoticed. */
function swap(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) throw new Error(`expected once: ${from}`);
  return text.replace(from, () => to);
}

/** Writes the site and returns its files. `address` is the public address, for previews of links. */
export function build(out: string, address: string): string[] {
  rmSync(out, { recursive: true, force: true });
  const files: string[] = [];
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
    files.push(path);
  };

  // The browser keeps a file for 10 minutes. A folder named after the content keeps old and new modules apart.
  const game: [path: string, text: string][] = [];
  const modules = ["viewer/client.ts"];
  for (const path of modules) {
    let code = stripTypeScriptTypes(readFileSync(join(ROOT, path), "utf8"));
    code = code.replace(/(\bfrom\s*|\bimport\s*\(?\s*)"(\.[^"]+)\.ts"/g, (_, start: string, target: string) => {
      const next = relative(ROOT, join(ROOT, dirname(path), `${target}.ts`));
      if (!/^(viewer|src)\//.test(next)) throw new Error(`${path} imports ${next}`);
      if (!modules.includes(next)) modules.push(next);
      return `${start}"${target}.js"`;
    });
    // Watch mode reads saved games from the local server, which the site does not have.
    if (path === "viewer/client.ts") code = swap(code, 'location.hash === "#watch"', "false");
    game.push([path.replace(/\.ts$/, ".js"), code]);
  }

  game.push(["viewer/theme.css", `${readFileSync(join(ROOT, "viewer/theme.css"), "utf8")}\n.modes { display: none !important; }\n`]);
  const version = `v-${createHash("sha256").update(JSON.stringify(game)).digest("hex").slice(0, 10)}`;
  for (const [path, text] of game) write(`${version}/${path}`, text);

  const about = "Стройте дороги, а грузовички развезут апельсины с ферм на рынки. Бесплатная игра в браузере, на компьютере и телефоне.";
  let page = readFileSync(join(ROOT, "viewer/index.html"), "utf8");
  page = swap(page, 'href="/viewer/theme.css"', `href="${version}/viewer/theme.css"`);
  page = swap(page, '<script type="module" src="/viewer/client.ts"></script>', [
    `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:">`,
    `<meta name="description" content="${about}">`,
    '<meta name="theme-color" content="#5f7d3e">',
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="Orange Delivery: Апельсиновый рейс">',
    `<meta property="og:description" content="${about}">`,
    `<meta property="og:url" content="${address}">`,
    `<meta property="og:image" content="${address}preview.jpg">`,
    '<meta name="twitter:card" content="summary_large_image">',
    ...modules.map((path) => `<link rel="modulepreload" href="${version}/${path.replace(/\.ts$/, ".js")}">`),
    `<script type="module" src="${version}/viewer/client.js"></script>`,
  ].join("\n"));
  if (/(?:src|href)="\/(?!\/)/.test(page)) throw new Error("index.html has a path from the root of the server");
  write("index.html", page);

  const preview = join(ROOT, "tools/preview.jpg");
  if (existsSync(preview)) { cpSync(preview, join(out, "preview.jpg")); files.push("preview.jpg"); }
  write("404.html", `<!DOCTYPE html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Страница не найдена</title>
<body style="margin:0;min-height:100vh;display:grid;place-content:center;gap:16px;text-align:center;background:#cfb85f;color:#33233a;font:700 22px 'Avenir Next','Segoe UI',system-ui,sans-serif">
<p>Эта дорога никуда не ведёт.</p><a href="${address}" style="color:inherit">Открыть игру</a></body></html>
`);
  write(".nojekyll", "");
  return files.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = build(join(ROOT, "dist"), "https://hopes9.github.io/orange-delivery/");
  console.log(`dist: ${files.length} files`);
}
