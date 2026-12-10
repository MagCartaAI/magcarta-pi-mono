#!/usr/bin/env node
// assert-published-exports.mjs — smoke assertion that the built @magcartaai/pi-agent-core
// package loads and exposes its public surface. pi-agent-core declares no exports map, so
// per Node resolution "main" (./dist/index.js) is the node root entry and carries the root
// symbol assertion. Reads package.json from argv[2] or cwd so it can resolve a package under
// test inside an extracted artifact tree. Verifies the declared types target exists (not a
// hardcoded path) and imports the runtime root. No build, no network. Exit non-zero naming
// every miss. Never prints environment values.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pkgRoot = resolve(process.argv[2] || process.cwd());
const failures = [];
function fail(msg) {
  failures.push(msg);
  console.error(`  FAIL: ${msg}`);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
} catch {
  console.error(`FAIL: no package.json at ${pkgRoot}`);
  process.exit(1);
}

// Declaration and runtime targets come from the manifest itself. A manifest missing main or
// types is a defect — fail rather than fall back to a hardcoded path that would mask it.
if (!manifest.main) {
  fail("package.json has no main entry");
}
if (!manifest.types) {
  fail("package.json has no types entry");
}
const typesTarget = manifest.types || "./dist/index.d.ts";
if (manifest.types && !existsSync(join(pkgRoot, typesTarget))) {
  fail(`declaration target missing: ${typesTarget}`);
}
const rootRel = manifest.main || "./dist/index.js";
if (manifest.main && !existsSync(join(pkgRoot, rootRel))) {
  fail(`main resolves to a missing file in the artifact: ${rootRel}`);
}

let mod = null;
if (existsSync(join(pkgRoot, rootRel))) {
  try {
    mod = await import(pathToFileURL(join(pkgRoot, rootRel)).href);
  } catch (e) {
    fail(`root entry ${rootRel} does not import cleanly: ${e.message.slice(0, 160)}`);
  }
}

// Root symbol sha256 is async. Prove callable AND correct: await the digest of a known input
// and require the exact 64-hex SHA-256 of that input. A non-function, a sync throw, or a
// wrong/truncated digest all fail — none can fall through to OK.
if (mod) {
  const tag = Object.prototype.toString.call(mod.sha256);
  if (tag !== "[object Function]" && tag !== "[object AsyncFunction]") {
    fail("root symbol sha256 is not a function");
  } else {
    try {
      const digest = await mod.sha256("");
      // SHA-256 of the empty string is the well-known constant below; matching it proves the
      // exported binding genuinely computes SHA-256, not merely returns a string.
      if (digest !== "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") {
        fail(`sha256("") returned an incorrect digest: ${String(digest).slice(0, 80)}`);
      }
    } catch (e) {
      fail(`sha256 is not callable: ${e.message.slice(0, 120)}`);
    }
  }
}

if (failures.length) {
  console.error(`FAIL pi-agent-core exports assertion (${failures.length}):`);
  process.exit(1);
}
console.log(
  `OK: pi-agent-core exports — main + types verified, sha256 correct on known digest (${manifest.name}@${manifest.version})`,
);
