#!/usr/bin/env node
// verify-packed-package.mjs — packed-package acceptance for @magcartaai/pi-agent-core.
// Same contract as pi-ai: files whitelist, forbidden paths, byte-exact fork LICENSE,
// first-party old-scope scan, dependency/publishConfig/scripts contract, install into an
// empty project holding only the repo-root committed .npmrc, exercise the consumer
// operations (root symbol sha256) against the installed copy.
//
// The agent depends on @magcartaai/pi-ai at ^0.56.3. Before pi-ai is published to the
// registry the tarball install cannot resolve it, so this command packs the sibling
// packages/ai tarball and injects it into the empty project first, printing the
// substitution. Once pi-ai is published the registry satisfies the range directly.
// Reads PACKAGES_READ_TOKEN from the environment; never prints it. Exit non-zero naming
// each failure. Usage: node scripts/verify-packed-package.mjs [--update]
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pkgRoot, "../..");
const aiPkgRoot = join(repoRoot, "packages/ai");
const failures = [];
function fail(msg) {
  failures.push(msg);
  console.error(`  FAIL: ${msg}`);
}
function ok(msg) {
  console.log(`  ok: ${msg}`);
}

const manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
const PKG_NAME = manifest.name;
const FORBIDDEN_TOP = ["src", "test", "tests", "scripts", "node_modules", "docs"];
const OLD_SCOPE_RE =
  /@mariozechner\/(pi|pi-agent-core|pi-ai|pi-coding-agent|pi-mom|pi-tui|pi-web-ui)(\/|\b)/;

console.log(`verify-packed-package: ${PKG_NAME}@${manifest.version}`);

function walkFiles(dir, base) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(full, base));
    else out.push(full.slice(base.length + 1).replace(/\\/g, "/"));
  }
  return out;
}

function packInto(pkgDir, destDir) {
  const out = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destDir], {
    cwd: pkgDir,
    encoding: "utf8",
  });
  const name = out.trim().split("\n").pop().trim();
  return join(destDir, name);
}

const packDir = mkdtempSync(join(tmpdir(), "pack-ver-"));
let tarball;
let aiTarball = null;
try {
  tarball = packInto(pkgRoot, packDir);
} catch (e) {
  fail(`npm pack failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
}
console.log(`packed: ${tarball || "(none)"}`);

let installSkipped = false;
if (tarball && existsSync(tarball)) {
  const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const artifactPath = join(pkgRoot, "tests/e2e/artifacts/pi-agent-core-tarball-files.txt");
  const actualListing = listing.slice().sort().join("\n") + "\n";
  if (process.argv.includes("--update")) {
    writeFileSync(artifactPath, actualListing);
    ok(`tarball listing snapshot updated: ${artifactPath}`);
  } else if (!existsSync(artifactPath)) {
    fail(`committed tarball listing missing: ${artifactPath} (run with --update to create)`);
  } else if (readFileSync(artifactPath, "utf8").replace(/\r\n/g, "\n") !== actualListing) {
    fail("tarball listing differs from committed artifact (run with --update to accept)");
  } else {
    ok("tarball listing matches committed artifact");
  }

  for (const f of ["dist/index.js", "dist/index.d.ts", "LICENSE", "README.md", "package.json"]) {
    if (!listing.includes(`package/${f}`)) fail(`required member missing from tarball: ${f}`);
  }
  if (!listing.some((m) => m.startsWith("package/dist/"))) fail("required files entry missing: dist/");
  for (const m of listing) {
    const top = m.replace(/^package\//, "").split("/")[0];
    if (FORBIDDEN_TOP.includes(top)) fail(`forbidden path packed: ${m}`);
  }
  ok(`tarball listing: ${listing.length} members`);

  const extractDir = mkdtempSync(join(tmpdir(), "pack-extract-"));
  execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
  const exRoot = join(extractDir, "package");
  const allFiles = walkFiles(exRoot, exRoot);
  let scopeHits = 0;
  for (const rel of allFiles) {
    if (/\.(png|jpg|jpeg|gif|ico|woff|woff2|ttf|gz|zip|map)$/i.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(exRoot, rel), "utf8");
    } catch {
      continue;
    }
    if (OLD_SCOPE_RE.test(text)) {
      scopeHits++;
      fail(`first-party old-scope name in packed file: ${rel}`);
    }
  }
  if (scopeHits === 0) ok("no first-party old-scope names in tarball");

  const rootLicense = join(repoRoot, "LICENSE");
  if (!existsSync(join(exRoot, "LICENSE"))) {
    fail("LICENSE missing from tarball");
  } else if (existsSync(rootLicense)) {
    if (readFileSync(join(exRoot, "LICENSE"), "utf8") !== readFileSync(rootLicense, "utf8")) {
      fail("packed LICENSE does not equal workspace-root LICENSE byte for byte");
    } else ok("packed LICENSE equals workspace-root LICENSE");
  }

  const packed = JSON.parse(readFileSync(join(exRoot, "package.json"), "utf8"));
  // The pi-ai dependency must be the caret range, never a file:/workspace: specifier.
  const piAiDep = packed.dependencies?.["@magcartaai/pi-ai"];
  if (piAiDep !== "^0.56.3") fail(`dependencies['@magcartaai/pi-ai'] is '${piAiDep}', expected '^0.56.3'`);
  else ok("dependencies['@magcartaai/pi-ai'] is ^0.56.3");
  for (const sec of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [k, v] of Object.entries(packed[sec] || {})) {
      if (/^(file|workspace):/.test(v)) fail(`${sec}.${k} uses ${v.split(":")[0]}: specifier`);
    }
  }
  const pc = packed.publishConfig || {};
  if (pc.access !== "restricted" || pc.registry !== "https://npm.pkg.github.com/") {
    fail(`publishConfig not exact: ${JSON.stringify(pc)}`);
  } else ok("publishConfig exact (restricted, GitHub Packages)");
  const scripts = packed.scripts || {};
  if (scripts.prepack !== "npm run build") fail(`prepack != 'npm run build': ${scripts.prepack}`);
  if (scripts.prepublishOnly) fail("prepublishOnly present (must be removed)");
  const buildGraph = [scripts.build, scripts.prepack, scripts["copy-license"]].filter(Boolean).join(" ");
  if (/assert-published-exports/.test(buildGraph)) fail("build graph invokes smoke script");
  if (!/MagCartaAI\/magcarta-pi-mono/.test(packed.repository?.url || "")) {
    fail(`repository.url is not the MagCarta fork: ${packed.repository?.url}`);
  } else ok("repository names MagCartaAI/magcarta-pi-mono");
  ok("scripts contract holds (prepack build-only, no smoke, no prepublishOnly)");

  if (!process.env.PACKAGES_READ_TOKEN) {
    installSkipped = true;
    console.error("  SKIP install: PACKAGES_READ_TOKEN not set in environment");
  } else {
    const projDir = mkdtempSync(join(tmpdir(), "pack-install-"));
    writeFileSync(
      join(projDir, "package.json"),
      JSON.stringify({ name: "verify-consumer", version: "1.0.0", type: "module" }, null, 2),
    );
    cpSync(join(repoRoot, ".npmrc"), join(projDir, ".npmrc"));
    const installEnv = { ...process.env, npm_config_userconfig: join(projDir, ".npmrc") };

    // pi-ai substitution: if the registry already carries @magcartaai/pi-ai, npm resolves it
    // directly. Otherwise pack the sibling workspace and inject that tarball so the agent's
    // dependency resolves without a file: specifier in its own manifest.
    let piAiFromRegistry = false;
    try {
      execFileSync("npm", ["view", "@magcartaai/pi-ai@^0.56.3", "version"], {
        encoding: "utf8",
        stdio: "pipe",
        env: installEnv,
      });
      piAiFromRegistry = true;
    } catch {
      piAiFromRegistry = false;
    }
    const installTargets = [];
    if (piAiFromRegistry) {
      ok("@magcartaai/pi-ai resolves from the registry");
    } else {
      try {
        aiTarball = packInto(aiPkgRoot, packDir);
        installTargets.push(aiTarball);
        console.log("  substitution: injecting locally packed pi-ai tarball (pi-ai not yet in registry)");
      } catch (e) {
        fail(`pi-ai substitution pack failed: ${(e.stderr || e.message).toString().slice(0, 160)}`);
      }
    }
    installTargets.push(tarball);

    try {
      execFileSync("npm", ["install", "--no-audit", "--no-fund", ...installTargets], {
        cwd: projDir,
        encoding: "utf8",
        stdio: "pipe",
        env: installEnv,
      });
      ok("tarball installed into empty project");
    } catch (e) {
      fail(`tarball install failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
    }

    const installed = join(projDir, "node_modules", PKG_NAME);
    if (existsSync(installed)) {
      try {
        execFileSync("node", [join(pkgRoot, "scripts/assert-published-exports.mjs"), installed], {
          stdio: "pipe",
        });
        ok("installed artifact passes assert-published-exports (root sha256)");
      } catch (e) {
        fail(`installed assert-published-exports failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
      }
    } else {
      fail(`installed package not found at ${installed}`);
    }
    rmSync(projDir, { recursive: true, force: true });
  }
  rmSync(extractDir, { recursive: true, force: true });
}
rmSync(packDir, { recursive: true, force: true });

console.log("");
if (failures.length) {
  console.error(`verify-packed-package: FAIL (${failures.length} failures)`);
  process.exit(1);
}
console.log(
  installSkipped
    ? "verify-packed-package: OK — tarball complete, forbidden-free (install/load checks SKIPPED: no PACKAGES_READ_TOKEN)"
    : "verify-packed-package: OK — tarball complete, forbidden-free, installs and loads",
);
