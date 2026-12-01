/** 10. The legacy env var name is gone from the repo. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd(); // tests run from the repo root
// Built by concatenation so this file does not contain the name itself.
const LEGACY = new RegExp(`(^|[^A-Z_])${"MONGODB" + "_URI"}([^A-Z_]|$)`);
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "investigation"]);
const SKIP_FILES = new Set([".env"]); // local secrets file: not tracked (see DECISIONS.md)

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) out.push(...walk(p));
    else if (!SKIP_FILES.has(name) && s.size < 2_000_000 && /\.(ts|tsx|js|mjs|cjs|json|md|example|ya?ml|txt|gs|env)$|^\.env\./.test(name)) out.push(p);
  }
  return out;
}

describe("legacy env name", () => {
  it("no reference remains in code, config or docs", () => {
    const hits = walk(ROOT).filter((f) => LEGACY.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
    assert.deepEqual(hits, []);
  });
});
