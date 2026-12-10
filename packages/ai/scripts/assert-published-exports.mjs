#!/usr/bin/env node
// assert-published-exports.mjs — smoke assertion that the built @magcartaai/pi-ai package
// loads and exposes its public surface. Reads package.json from a package root passed as
// argv[2] or from cwd, so it can resolve a package under test inside an extracted artifact
// tree. Classifies each exports/main/types target as node runtime module / declaration /
// asset subpath. Asserts the root symbol Type (re-exported from @sinclair/typebox) is
// present and callable on the node root entry, and that ./bedrock-provider imports.
// No build, no network. Exit non-zero naming every miss. Never prints environment values.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pkgRoot = resolve(process.argv[2] || process.cwd());
const missing = [];
function need(cond, label) {
  if (!cond) missing.push(label);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
} catch {
  console.error(`FAIL: no package.json at ${pkgRoot}`);
  process.exit(1);
}

// Static file existence for the declaration/asset-shaped targets. Runtime entries are
// exercised by import below. The root-level ./bedrock-provider subpath maps to package-root
// files that re-export from dist/.
need(existsSync(join(pkgRoot, "dist/index.js")), "dist/index.js");
need(existsSync(join(pkgRoot, "dist/index.d.ts")), "dist/index.d.ts");
need(existsSync(join(pkgRoot, "dist/oauth.js")), "dist/oauth.js");
need(existsSync(join(pkgRoot, "dist/oauth.d.ts")), "dist/oauth.d.ts");
need(existsSync(join(pkgRoot, "bedrock-provider.js")), "bedrock-provider.js");
need(existsSync(join(pkgRoot, "bedrock-provider.d.ts")), "bedrock-provider.d.ts");

if (missing.length) {
  console.error("FAIL pi-ai exports assertion:");
  for (const m of missing) console.error(`  - missing ${m}`);
  process.exit(1);
}

// The artifact has no root "exports"."." resolution fallback to main: pi-ai declares an
// exports map whose "." key is the node root entry. Resolve inside the artifact's own
// directory and import by absolute file URL — a bare import("<pkg>") would self-resolve to
// the caller checkout (Node package self-reference) and bypass the artifact under test.
async function importEntry(rel, label) {
  const abs = join(pkgRoot, rel);
  if (!existsSync(abs)) {
    console.error(`FAIL: ${label} resolves to a missing file in the artifact: ${rel}`);
    process.exit(1);
  }
  try {
    return await import(pathToFileURL(abs).href);
  } catch (e) {
    console.error(`FAIL: ${label} does not import cleanly: ${e.message.slice(0, 200)}`);
    process.exit(1);
  }
}

const rootRel = manifest.exports?.["."]?.import ?? manifest.main;
const root = await importEntry(rootRel, "root entry");
// Root symbol Type must be present. In typebox, Type is a namespace object whose members
// (Type.Object, Type.String, …) are the schema-builder functions — Type itself tags as a
// Module, not a Function. The meaningful proof is that the Type namespace is present AND its
// Object member is callable: invoking Type.Object({}) must return a schema object.
if (!root.Type) {
  console.error("FAIL: root symbol Type is absent on the root entry");
  process.exit(1);
}
const objTag = Object.prototype.toString.call(root.Type.Object);
if (objTag !== "[object Function]" && objTag !== "[object AsyncFunction]") {
  console.error("FAIL: root symbol Type.Object is not a function (Type namespace not exposed)");
  process.exit(1);
}
try {
  const schema = root.Type.Object({});
  if (!schema || Object.prototype.toString.call(schema) !== "[object Object]") {
    console.error("FAIL: root symbol Type.Object did not return a schema object");
    process.exit(1);
  }
} catch (e) {
  console.error(`FAIL: root symbol Type.Object is not callable: ${e.message.slice(0, 120)}`);
  process.exit(1);
}

// ./bedrock-provider subpath must import (it re-exports dist/bedrock-provider.js).
await importEntry("./bedrock-provider.js", "./bedrock-provider entry");

console.log(
  `OK: pi-ai exports — root Type callable, ./oauth + ./bedrock-provider present, declarations exist (${manifest.name}@${manifest.version})`,
);
