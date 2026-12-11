#!/usr/bin/env node
// verify-registry-release.mjs — registry-install acceptance for @magcartaai/pi-agent-core.
// Never touches a local tarball: compares the registry version with package.json, installs
// the exact @magcartaai/pi-agent-core@<version> from GitHub Packages into an empty temporary
// project configured exactly as the packed-package command's install step, and exercises the
// same consumer operations (root symbol sha256) against that installed copy. The pi-ai
// dependency resolves from the registry transitively. Reads PACKAGES_READ_TOKEN; never
// prints it. Exit non-zero on a version mismatch or any failed consumer operation.
// Usage: node scripts/verify-registry-release.mjs
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pkgRoot, "../..");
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
const PKG_VERSION = manifest.version;
console.log(`verify-registry-release: ${PKG_NAME}@${PKG_VERSION}`);

if (!process.env.PACKAGES_READ_TOKEN) {
  console.error("  FAIL: PACKAGES_READ_TOKEN not set — cannot authenticate to GitHub Packages");
  process.exit(1);
}

const projDir = mkdtempSync(join(tmpdir(), "reg-verify-"));
writeFileSync(
  join(projDir, "package.json"),
  JSON.stringify({ name: "reg-verify-consumer", version: "1.0.0", type: "module" }, null, 2),
);
cpSync(join(repoRoot, ".npmrc"), join(projDir, ".npmrc"));
const env = { ...process.env, npm_config_userconfig: join(projDir, ".npmrc") };

let registryVersion = null;
try {
  registryVersion = execFileSync(
    "npm",
    ["view", `${PKG_NAME}`, "version", "--registry=https://npm.pkg.github.com/"],
    { encoding: "utf8", stdio: "pipe", env },
  ).trim();
} catch (e) {
  fail(`npm view failed (version not published?): ${(e.stderr || e.message).toString().slice(0, 160)}`);
}
if (registryVersion !== null) {
  if (registryVersion !== PKG_VERSION) {
    fail(`registry version ${registryVersion} != package.json version ${PKG_VERSION}`);
  } else ok(`registry version matches package.json: ${registryVersion}`);
}

if (registryVersion === PKG_VERSION) {
  const exact = `${PKG_NAME}@${PKG_VERSION}`;
  try {
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", exact], {
      cwd: projDir,
      encoding: "utf8",
      stdio: "pipe",
      env,
    });
    ok(`installed exact ${exact} from GitHub Packages`);
  } catch (e) {
    fail(`registry install failed: ${(e.stderr || e.message).toString().slice(0, 160)}`);
  }

  const installed = join(projDir, "node_modules", PKG_NAME);
  if (existsSync(installed)) {
    try {
      // The smoke subprocess imports the published artifact's code. A malicious or substituted
      // artifact must not read host credentials, so the subprocess gets neither the token nor
      // the real HOME: HOME points at the empty throwaway project dir, keeping npm/SSH/cloud
      // config under the real home out of reach of the imported code.
      execFileSync("node", [join(pkgRoot, "scripts/assert-published-exports.mjs"), installed], {
        stdio: "pipe",
        env: { PATH: process.env.PATH, HOME: projDir, USERPROFILE: projDir },
      });
      ok("registry-installed artifact passes assert-published-exports (root sha256)");
    } catch (e) {
      fail(`registry-installed assert-published-exports failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
    }
    // The transitive pi-ai dependency must also have resolved and installed.
    if (existsSync(join(projDir, "node_modules", "@magcartaai/pi-ai"))) {
      ok("transitive @magcartaai/pi-ai dependency resolved from registry");
    } else {
      fail("transitive @magcartaai/pi-ai dependency missing after install");
    }
  } else {
    fail(`registry-installed package not found at ${installed}`);
  }
}
rmSync(projDir, { recursive: true, force: true });

console.log("");
if (failures.length) {
  console.error(`verify-registry-release: FAIL (${failures.length} failures)`);
  process.exit(1);
}
console.log(`verify-registry-release: OK — ${PKG_NAME}@${PKG_VERSION} installs from GitHub Packages and loads`);
