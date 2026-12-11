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
// each failure. Usage: node scripts/verify-packed-package.mjs [--update] [--allow-local-pi-ai]
// --allow-local-pi-ai: pre-publish only. Opts in to substituting a locally packed pi-ai when the
// registry probe misses — required because an E404 can mean unpublished OR token-access-denied.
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
  // Credential-free env: packing assembles files only and must never see the read token.
  const out = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destDir], {
    cwd: pkgDir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  const name = out.trim().split("\n").pop().trim();
  return join(destDir, name);
}

const packDir = mkdtempSync(join(tmpdir(), "pack-ver-"));
let tarball;
let aiTarball = null;
// Build fresh first: the agent build also builds the linked pi-ai workspace, guaranteeing
// both dist/ trees and both LICENSE copies exist even on a clean checkout. The subsequent
// packs use --ignore-scripts, so they do not rebuild — they pack what this build produced.
// Build and pack subprocesses must NOT inherit the registry credential.
const SAFE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
try {
  execFileSync("npm", ["run", "build"], { cwd: pkgRoot, encoding: "utf8", stdio: "pipe", env: SAFE_ENV });
} catch (e) {
  fail(`npm run build failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
}
try {
  tarball = packInto(pkgRoot, packDir);
} catch (e) {
  fail(`npm pack failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
}
console.log(`packed: ${tarball || "(none)"}`);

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
    // .map sourcemaps are scanned too: UTF-8 JSON embedding sourcesContent can hide a leaked name.
    if (/\.(png|jpg|jpeg|gif|ico|woff|woff2|ttf|gz|zip)$/i.test(rel)) continue;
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

  let piAiRange = "^0.56.3"; // refined to the lockstep range once the packed manifest is read
  const packed = JSON.parse(readFileSync(join(exRoot, "package.json"), "utf8"));
  // The pi-ai dependency must be the caret range, never a file:/workspace: specifier.
  if (JSON.stringify(packed.files) !== JSON.stringify(["dist", "README.md"])) {
    fail(`files whitelist not exact: ${JSON.stringify(packed.files)} != ["dist","README.md"]`);
  } else ok("files whitelist exact");
  if (packed.main !== "./dist/index.js") fail(`main changed: ${packed.main}`);
  if (packed.types !== "./dist/index.d.ts") fail(`types changed: ${packed.types}`);
  // Agent resolves through main/types only; an exports map would override main resolution for
  // consumers (Node prefers exports over main), redirecting the package to a different entry
  // while main still points at index.js. There must be no exports map at all.
  if (packed.exports !== undefined) {
    fail(`unexpected exports map present (would override main resolution): ${JSON.stringify(packed.exports)}`);
  }
  if (packed.repository?.directory !== "packages/agent") {
    fail(`repository.directory is '${packed.repository?.directory}', expected 'packages/agent'`);
  }
  // Lockstep: pi-ai must be depended on at the caret range of the agent's own version. Deriving
  // the expectation from the packed manifest keeps this verifier correct across version bumps
  // instead of pinning one hardcoded release. piAiRange feeds the registry probe below.
  const piAiDep = packed.dependencies?.["@magcartaai/pi-ai"];
  const expectedPiAiRange = `^${packed.version}`;
  if (piAiDep !== expectedPiAiRange) {
    fail(`dependencies['@magcartaai/pi-ai'] is '${piAiDep}', expected '${expectedPiAiRange}' (lockstep)`);
  } else ok(`dependencies['@magcartaai/pi-ai'] is ${expectedPiAiRange} (lockstep)`);
  piAiRange = expectedPiAiRange;
  for (const sec of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [k, v] of Object.entries(packed[sec] || {})) {
      if (/^(file|workspace):/.test(v)) fail(`${sec}.${k} uses ${v.split(":")[0]}: specifier`);
    }
  }
  // publishConfig exact: exactly these two keys — an extra `tag` is honored by npm publish and
  // would silently redirect the release channel.
  const pc = packed.publishConfig || {};
  const pcKeys = Object.keys(pc).sort();
  if (
    pcKeys.join(",") !== "access,registry" ||
    pc.access !== "restricted" ||
    pc.registry !== "https://npm.pkg.github.com/"
  ) {
    fail(`publishConfig not exact: ${JSON.stringify(pc)}`);
  } else ok("publishConfig exact (restricted, GitHub Packages)");
  const scripts = packed.scripts || {};
  const scriptsFailuresBefore = failures.length;
  if (scripts.prepack !== "npm run build") fail(`prepack != 'npm run build': ${scripts.prepack}`);
  if (scripts.prepublishOnly) fail("prepublishOnly present (must be removed)");
  const dangerous = ["preinstall", "install", "postinstall", "prepublish", "prepublishOnly", "publish", "postpublish"].filter(
    (k) => scripts[k],
  );
  if (dangerous.length) fail(`publish/install-time lifecycle script(s) in packed manifest: ${dangerous.join(", ")}`);
  const buildGraph = [scripts.build, scripts.prepack, scripts["copy-license"]].filter(Boolean).join(" ");
  if (/assert-published-exports/.test(buildGraph)) fail("build graph invokes smoke script");
  if (!/MagCartaAI\/magcarta-pi-mono/.test(packed.repository?.url || "")) {
    fail(`repository.url is not the MagCarta fork: ${packed.repository?.url}`);
  } else ok("repository names MagCartaAI/magcarta-pi-mono");
  if (failures.length === scriptsFailuresBefore) {
    ok("scripts contract holds (prepack build-only, no smoke, no prepublishOnly)");
  }

  // The install/consumer checks are a hard requirement: without the read token they cannot
  // run, and a verifier that skips them proves nothing — so fail closed.
  if (!process.env.PACKAGES_READ_TOKEN) {
    fail("PACKAGES_READ_TOKEN not set — cannot run the install/consumer checks (they are required)");
  } else {
    const projDir = mkdtempSync(join(tmpdir(), "pack-install-"));
    writeFileSync(
      join(projDir, "package.json"),
      JSON.stringify({ name: "verify-consumer", version: "1.0.0", type: "module" }, null, 2),
    );
    cpSync(join(repoRoot, ".npmrc"), join(projDir, ".npmrc"));
    const installEnv = { ...process.env, npm_config_userconfig: join(projDir, ".npmrc") };

    // pi-ai substitution: only a genuine registry miss (E404 — the version is not published)
    // triggers the local-tarball substitution. An auth or network failure is NOT a miss: it
    // means the registry state is unknown, so fail closed rather than silently substituting a
    // local tarball that would mask a broken or hijacked published pi-ai.
    let piAiFromRegistry = false;
    const viewProbe = (() => {
      try {
        const stdout = execFileSync("npm", ["view", `@magcartaai/pi-ai@${piAiRange}`, "version"], {
          encoding: "utf8",
          stdio: "pipe",
          env: installEnv,
        });
        // npm view exits 0 with EMPTY stdout when the package exists in the registry but has
        // no version matching the range — that is not a resolvable dependency, so treat empty
        // stdout as not-yet-published (the substitution must run), not as a registry hit.
        return { ok: true, err: "", empty: !stdout.trim() };
      } catch (e) {
        return { ok: false, err: (e.stderr || e.message || "").toString(), empty: false };
      }
    })();
    if (viewProbe.ok && !viewProbe.empty) {
      piAiFromRegistry = true;
    }
    const probeIs404 = !viewProbe.ok && /E404|404|Not [Ff]ound|No match/.test(viewProbe.err);
    const probeEmpty = viewProbe.ok && viewProbe.empty;
    const probeIndeterminate = !viewProbe.ok && !probeIs404;
    if (probeIndeterminate) {
      fail(`pi-ai registry probe failed indeterminately (auth/network) — refusing to substitute: ${viewProbe.err.slice(0, 120)}`);
    }
    const installTargets = [];
    // GitHub Packages returns E404 both for "version not published" AND for "token lacks
    // package access" — the probe cannot tell them apart. Substituting the local tarball on a
    // bare E404 could therefore mask an authorization failure and pass without ever testing the
    // real registry dependency. Substitution is legitimate only as a deliberate pre-publish
    // choice (pi-ai not yet released), so require the explicit --allow-local-pi-ai opt-in.
    const allowLocalSubstitution = process.argv.includes("--allow-local-pi-ai");
    if (piAiFromRegistry) {
      ok("@magcartaai/pi-ai resolves from the registry");
    } else if ((probeIs404 || probeEmpty) && allowLocalSubstitution) {
      try {
        aiTarball = packInto(aiPkgRoot, packDir);
        installTargets.push(aiTarball);
        console.log("  substitution: injecting locally packed pi-ai tarball (--allow-local-pi-ai, pi-ai not in registry)");
      } catch (e) {
        fail(`pi-ai substitution pack failed: ${(e.stderr || e.message).toString().slice(0, 160)}`);
      }
    } else if ((probeIs404 || probeEmpty) && !allowLocalSubstitution) {
      fail(
        "pi-ai does not resolve from the registry (E404/empty — could be unpublished OR a token-access failure). " +
          "Refusing to silently substitute. Re-run with --allow-local-pi-ai only if pi-ai is genuinely not yet published.",
      );
    }
    // probeIndeterminate: no substitution — the failure is already recorded above.
    installTargets.push(tarball);

    try {
      // --ignore-scripts: a tarball carrying a postinstall hook must never execute it here
      // with the read token in env.
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", ...installTargets], {
        cwd: projDir,
        encoding: "utf8",
        stdio: "pipe",
        env: installEnv,
      });
      ok("tarball installed into empty project");
    } catch (e) {
      fail(`tarball install failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
    }

    // The smoke subprocess imports the artifact's code, so it runs WITHOUT the credential:
    // a malicious artifact must not read PACKAGES_READ_TOKEN from a process that imports it.
    const installed = join(projDir, "node_modules", PKG_NAME);
    if (existsSync(installed)) {
      try {
        execFileSync("node", [join(pkgRoot, "scripts/assert-published-exports.mjs"), installed], {
          stdio: "pipe",
          env: { PATH: process.env.PATH, HOME: projDir, USERPROFILE: projDir },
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
console.log("verify-packed-package: OK — tarball complete, forbidden-free, installs and loads");
