// The public site: only the files of the game, all links relative.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { build } from "../tools/build.ts";

test("the site holds the game and nothing else", () => {
  const out = mkdtempSync(join(tmpdir(), "site-"));
  try {
    const listed = build(out, "https://example.test/game/");
    const found = (readdirSync(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name).slice(out.length + 1)).sort();
    assert.deepEqual(found, listed);
    const allowed = /^(index\.html|404\.html|preview\.jpg|\.nojekyll|v-[0-9a-f]{10}\/(viewer\/theme\.css|viewer\/(detail\/)?[a-z]+\.js|src\/(core\/)?[a-z]+\.js))$/;
    assert.deepEqual(found.filter((f) => !allowed.test(f)), []);
    assert.ok(!found.some((f) => /viewer\/server\.js$|src\/cli\.js$/.test(f)));
    for (const path of found.filter((f) => f.endsWith(".js"))) {
      const code = readFileSync(join(out, path), "utf8");
      for (const [, target] of code.matchAll(/^(?:import|export)\b[^"=]*\bfrom\s*"([^"]+)"/gm)) {
        assert.ok(target.startsWith("."), `${path} imports ${target}`);
        assert.ok(found.includes(normalize(join(dirname(path), target))), `${path} imports ${target}`);
      }
    }
    const versions = new Set(found.filter((f) => f.startsWith("v-")).map((f) => f.split("/")[0]));
    assert.equal(versions.size, 1);
    assert.doesNotMatch(readFileSync(join(out, "index.html"), "utf8"), /(?:src|href)="\/|\.ts"/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
