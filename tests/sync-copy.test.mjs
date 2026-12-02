// node --test tests/*.test.mjs
// scripts/shared/sync/ must equal its MANIFEST.json (Data/dev-shared/moinen-sync/sync.mjs --check), like TH's runner.
// Skipped when the source repo is not next to this checkout (e.g. a clone of the public repo alone).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tool = path.resolve(mod, "../../dev-shared/moinen-sync/sync.mjs");

test("moinen-sync copy equals its manifest", { skip: !existsSync(tool) && "dev-shared/moinen-sync not found" }, () => {
  const r = spawnSync(process.execPath, [tool, "--check", mod], { encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});
