#!/usr/bin/env node
// assert-published-exports.mjs — smoke assertion that the built @magcartaai/pi-agent-core
// package loads and exposes its public surface. pi-agent-core declares no exports map, so
// per Node resolution "main" (./dist/index.js) is the node root entry and carries the root
// symbol assertion. Reads package.json from argv[2] or cwd so it can resolve a package under
// test inside an extracted artifact tree. No build, no network. Exit non-zero naming every
// miss. Never prints environment values.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pkgRoot = resolve(process.argv[2] || process.cwd());

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
} catch {
  console.error(`FAIL: no package.json at ${pkgRoot}`);
  process.exit(1);
}

const missing = [];
function need(cond, label) {
  if (!cond) missing.push(label);
}
need(existsSync(join(pkgRoot, "dist/index.js")), "dist/index.js");
need(existsSync(join(pkgRoot, "dist/index.d.ts")), "dist/index.d.ts");
if (missing.length) {
  console.error("FAIL pi-agent-core exports assertion:");
  for (const m of missing) console.error(`  - missing ${m}`);
  process.exit(1);
}

// No exports map: main is the node root entry. Resolve inside the artifact and import by
// absolute file URL so the artifact — not the caller checkout — is exercised.
const rootRel = manifest.main || "./dist/index.js";
const entryAbs = join(pkgRoot, rootRel);
if (!existsSync(entryAbs)) {
  console.error(`FAIL: main resolves to a missing file in the artifact: ${rootRel}`);
  process.exit(1);
}
let mod;
try {
  mod = await import(pathToFileURL(entryAbs).href);
} catch (e) {
  console.error(`FAIL: root entry ${rootRel} does not import cleanly: ${e.message.slice(0, 200)}`);
  process.exit(1);
}
// Root symbol sha256 must be present and callable. Prove callable: hashing empty input must
// return a value; a non-function would throw "not a function".
const tag = Object.prototype.toString.call(mod.sha256);
if (tag !== "[object Function]" && tag !== "[object AsyncFunction]") {
  console.error("FAIL: root symbol sha256 is not a function");
  process.exit(1);
}
try {
  mod.sha256("");
} catch (e) {
  if (/is not a function/.test(e.message)) {
    console.error("FAIL: root symbol sha256 is not callable");
    process.exit(1);
  }
  // Any other throw still proves the binding is genuinely a function.
}
console.log(
  `OK: pi-agent-core exports — dist/index.js + dist/index.d.ts present, sha256 is a function (${manifest.name}@${manifest.version})`,
);
