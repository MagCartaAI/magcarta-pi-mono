#!/usr/bin/env node
// assert-published-exports.mjs — smoke assertion that the built @magcartaai/pi-ai package
// loads and exposes its public surface. Reads package.json from a package root passed as
// argv[2] or from cwd, so it can resolve a package under test inside an extracted artifact
// tree. Walks every exports/main/types target actually declared in the artifact's manifest —
// never a hardcoded list — classifying each as node runtime module / declaration / asset
// subpath, importing each runtime entry, and asserting declarations exist. Asserts the root
// symbol Type (the typebox namespace) on the node root entry. No build, no network. Exit
// non-zero naming every miss. Never prints environment values.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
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

function isPlainObject(v) {
  return Object.prototype.toString.call(v) === "[object Object]";
}

// Collect every runtime/declaration target from the exports map (and main/types). Each entry
// is { key, importTarget, typesTarget } resolved relative to the package root.
function collectTargets() {
  const out = [];
  const exp = manifest.exports;
  if (isPlainObject(exp)) {
    for (const [key, val] of Object.entries(exp)) {
      let importTarget;
      let typesTarget;
      if (typeof val === "string") {
        importTarget = val;
      } else if (isPlainObject(val)) {
        importTarget = val.import ?? val.default;
        typesTarget = val.types;
      }
      out.push({ key, importTarget, typesTarget });
    }
  } else {
    // no exports map: main/types are the root entry.
    out.push({ key: ".", importTarget: manifest.main, typesTarget: manifest.types });
  }
  return out;
}

// A target must stay inside the package: a manifest entry like "../../workspace/payload.mjs"
// would otherwise resolve outside pkgRoot and import attacker-controlled code. Require a
// "./"-prefixed, non-escaping target and reject anything that resolves outside the root.
function resolveContainedTarget(rel, label) {
  if (typeof rel !== "string" || !rel.startsWith("./")) {
    fail(`${label} target is not a './'-relative path: ${rel}`);
    return null;
  }
  const abs = resolve(pkgRoot, rel);
  // Escape test uses path.relative, not a forward-slash prefix: on Windows resolve() produces
  // backslashes, so a naive prefix comparison rejects every valid target. A leading ".." (or an
  // absolute path on a different drive) means the target resolves outside pkgRoot.
  const relToRoot = relative(pkgRoot, abs);
  if (relToRoot.startsWith("..") || isAbsolute(relToRoot)) {
    fail(`${label} target escapes the package root: ${rel}`);
    return null;
  }
  return abs;
}

async function importEntry(rel, label) {
  const abs = resolveContainedTarget(rel, label);
  if (!abs) return null;
  if (!existsSync(abs)) {
    fail(`${label} resolves to a missing file in the artifact: ${rel}`);
    return null;
  }
  try {
    return await import(pathToFileURL(abs).href);
  } catch (e) {
    fail(`${label} does not import cleanly: ${e.message.slice(0, 160)}`);
    return null;
  }
}

const targets = collectTargets();
// The root entry must exist and be importable; an exports map that omits "." or whose entries
// lack a runtime target must fail, never silently skip the root-symbol assertion.
const rootTarget = targets.find((t) => t.key === ".");
if (!rootTarget) {
  fail('exports map has no root "." entry — consumers cannot import the package by name');
} else if (!rootTarget.importTarget) {
  fail('exports["."] has no import/default runtime target');
}
let rootModule = null;
for (const t of targets) {
  if (!t.importTarget) {
    fail(`exports entry ${t.key} has no import/default runtime target`);
  }
  // declaration target: exists, not imported.
  if (t.typesTarget) {
    const typesAbs = resolveContainedTarget(t.typesTarget, `declaration ${t.key}`);
    if (typesAbs && !existsSync(typesAbs)) {
      fail(`declaration target missing for ${t.key}: ${t.typesTarget}`);
    }
  }
  // runtime target: import it.
  if (t.importTarget) {
    const mod = await importEntry(t.importTarget, `entry ${t.key}`);
    if (t.key === ".") rootModule = mod;
  }
}

// Assert the root symbol. In typebox, Type is a namespace object whose members (Type.Object,
// Type.String, …) are the schema-builder functions — Type itself tags as a Module, not a
// Function. The meaningful proof is that the Type namespace is present AND Type.Object is
// callable: invoking Type.Object({}) must return a schema object.
if (rootModule) {
  if (!rootModule.Type) {
    fail("root symbol Type is absent on the root entry");
  } else {
    const objTag = Object.prototype.toString.call(rootModule.Type.Object);
    if (objTag !== "[object Function]" && objTag !== "[object AsyncFunction]") {
      fail("root symbol Type.Object is not a function (Type namespace not exposed)");
    } else {
      try {
        const schema = rootModule.Type.Object({});
        if (!schema || !isPlainObject(schema)) fail("Type.Object did not return a schema object");
      } catch (e) {
        fail(`Type.Object is not callable: ${e.message.slice(0, 120)}`);
      }
    }
  }
}

if (failures.length) {
  console.error(`FAIL pi-ai exports assertion (${failures.length}):`);
  process.exit(1);
}
console.log(
  `OK: pi-ai exports — ${targets.length} entries imported/verified, root Type namespace callable (${manifest.name}@${manifest.version})`,
);
