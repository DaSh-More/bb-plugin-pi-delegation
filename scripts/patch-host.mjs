#!/usr/bin/env node
// Anchor patcher for the forked pi host bundle (dist/host.js).
// Task 2 scope: infrastructure only — drift-checked anchors, version marker,
// watcher module inlining. Case-block behavior edits land in Task 3/4.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Unique structural anchors in the delta translator. Short forms like
// `case"tool_execution_start":` occur 3–4 times (classifier/sdk-mapping
// switches); the `:{let` suffix pins the translator block only. Inner
// minified names are esbuild-generated — never hardcode them here.
export const ANCHORS = {
  start: 'case"tool_execution_start":{let',
  end: 'case"tool_execution_end":{let',
};

export const PATCH_MARKER = "pi-delegation-patch v1";

function assertAnchors(source) {
  for (const [name, anchor] of Object.entries(ANCHORS)) {
    const count = source.split(anchor).length - 1;
    if (count !== 1) {
      throw new Error(
        `anchor drift: ${name} anchor ${JSON.stringify(anchor)} found ${count} times (expected 1) — resync scripts/patch-host.mjs with the current bundle`,
      );
    }
  }
}

export function patchHost(source, watcherSource) {
  assertAnchors(source);
  if (source.includes(PATCH_MARKER)) return source; // idempotent
  // The marker must survive bb's re-bundle (install/reload re-runs esbuild on
  // dist/): comments and unused top-level vars get stripped as dead code, so
  // the patch block is a side-effectful globalThis assignment inside an IIFE.
  const lines = [
    "",
    `/* ${PATCH_MARKER} */`,
    `(()=>{globalThis.__piDelegationPatch="${PATCH_MARKER}";`,
  ];
  if (watcherSource) {
    lines.push(`/* pi-delegation watcher (inlined) */`, watcherSource);
  }
  lines.push(`})();`, "");
  return source.replace(/\n*$/, "\n") + lines.join("\n");
}

function main(argv) {
  const hostPath = join(repoRoot, "dist/host.js");
  const watcherPath = join(repoRoot, "src/delegation-watcher.mjs");
  const source = readFileSync(hostPath, "utf8");

  if (argv.includes("--check")) {
    assertAnchors(source); // throws → non-zero exit on drift
    console.log(`ok: anchors unique, marker ${source.includes(PATCH_MARKER) ? "present" : "absent"}`);
    return;
  }

  const watcherSource = existsSync(watcherPath) ? readFileSync(watcherPath, "utf8") : "";
  const patched = patchHost(source, watcherSource);
  if (patched === source) {
    console.log(`unchanged: ${hostPath} already carries ${PATCH_MARKER}`);
    return;
  }
  const tmpPath = `${hostPath}.tmp`;
  writeFileSync(tmpPath, patched);
  renameSync(tmpPath, hostPath); // atomic replace
  console.log(`patched: ${hostPath} (${PATCH_MARKER})`);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
