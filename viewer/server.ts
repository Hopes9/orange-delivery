// Local viewer server: static files, TypeScript converted to JavaScript, and saved games.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  ts: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
};

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    "Content-Type": TYPES[type],
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:",
  });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, value: unknown) => send(res, status, "json", JSON.stringify(value));

async function listGames(dir: string): Promise<{ name: string; modified: number }[]> {
  const files = await readdir(dir).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  const games = await Promise.all(files.filter((f) => /^[a-z0-9-]+\.json$/.test(f)).map(async (f) => {
    const info = await stat(join(dir, f)).catch(() => null); // deleted after readdir
    return info?.isFile() ? { name: f.slice(0, -5), modified: Math.round(info.mtimeMs) } : null;
  }));
  return games.filter((g) => g !== null).sort((a, b) => b.modified - a.modified || (a.name < b.name ? -1 : 1));
}

async function handle(root: string, url: string, res: ServerResponse): Promise<void> {
  // The raw path is matched without decoding. Folder and file names have no dots or %, so ".." cannot match.
  const path = url.split("?")[0];
  if (path === "/api/games") return sendJson(res, 200, await listGames(join(root, "games")));
  if (path.startsWith("/api/games/")) {
    const name = path.slice("/api/games/".length);
    if (!/^[a-z0-9-]+$/.test(name)) return sendJson(res, 400, { error: "недопустимое имя партии" });
    const text = await readFile(join(root, "games", `${name}.json`), "utf8");
    try { JSON.parse(text); } catch { return sendJson(res, 503, { error: "файл партии записан не полностью" }); }
    return send(res, 200, "json", text);
  }
  const file = path === "/" ? ["", "viewer", "index", "html"]
    : /^\/(viewer)\/((?:detail\/)?[a-z0-9-]+)\.(css|ts)$/.exec(path) ?? /^\/(src)\/((?:[\w-]+\/)*[\w-]+)\.(ts)$/.exec(path);
  if (!file) return sendJson(res, 404, { error: "не найдено" });
  const [, dir, base, ext] = file;
  const text = await readFile(join(root, dir, `${base}.${ext}`), "utf8");
  send(res, 200, ext, ext === "ts" ? stripTypeScriptTypes(text) : text);
}

/** `root` is the project folder with viewer/, src/ and games/. */
export function createViewerServer(root: string = ROOT): Server {
  return createServer((req, res) => {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return sendJson(res, 405, { error: "разрешён только GET" });
    }
    handle(root, req.url ?? "/", res).catch((error) => {
      if (error.code === "ENOENT") return sendJson(res, 404, { error: "не найдено" });
      console.error(error);
      sendJson(res, 500, { error: "ошибка сервера" });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4321);
  createViewerServer().listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
}
