import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { patchHost, ANCHORS, PATCH_MARKER } from "../scripts/patch-host.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const realHost = readFileSync(join(repoRoot, "dist/host.js"), "utf8");
// pristine pre-patch source (dist/host.js on disk may already carry the patch)
const baseHost = execFileSync("git", ["show", "HEAD:dist/host.js"], {
  cwd: repoRoot,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});
const watcherStub = "function createDelegationWatcher() { return null; }\n";

test("anchors are unique in the real dist/host.js (patched or pristine)", () => {
  for (const anchor of Object.values(ANCHORS)) {
    assert.equal(
      realHost.split(anchor).length - 1,
      1,
      `anchor not unique in dist/host.js: ${anchor}`,
    );
  }
});

test("patchHost keeps both anchors and adds the marker + watcher source", () => {
  const patched = patchHost(baseHost, watcherStub);
  assert.ok(patched.includes(PATCH_MARKER), "marker missing");
  for (const anchor of Object.values(ANCHORS)) {
    assert.equal(patched.split(anchor).length - 1, 1, `anchor lost: ${anchor}`);
  }
  assert.ok(patched.includes("createDelegationWatcher"), "watcher source not inlined");
});

test("patchHost is idempotent", () => {
  const patched = patchHost(baseHost, watcherStub);
  assert.equal(patchHost(patched, watcherStub), patched);
});

test("patchHost is idempotent without a watcher module", () => {
  const patched = patchHost(baseHost, "");
  assert.ok(patched.includes(PATCH_MARKER));
  assert.equal(patchHost(patched, ""), patched);
});

test("patchHost throws /anchor drift/ when an anchor is missing or duplicated", () => {
  assert.throws(
    () => patchHost(baseHost.split(ANCHORS.start).join("/*gone*/"), watcherStub),
    /anchor drift/,
  );
  assert.throws(
    () => patchHost(`${baseHost}\n// ${ANCHORS.end}`, watcherStub),
    /anchor drift/,
  );
});

test("CLI --check exits 0 on the patched real host", async () => {
  // sanity: after `node scripts/patch-host.mjs` the check mode must stay green
  const { spawnSync } = await import("node:child_process");
  const res = spawnSync(process.execPath, [join(repoRoot, "scripts/patch-host.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});
