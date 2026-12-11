#!/usr/bin/env node
// verify-packed-package.mjs — packed-package acceptance for @magcartaai/pi-ai.
// Packs the real tarball, enforces the files whitelist and forbidden paths, requires the
// byte-exact fork LICENSE copy, scans every packed file for first-party old-scope names,
// installs the tarball into an empty project holding only the repo-root committed .npmrc,
// and exercises the consumer operations against that installed copy: root symbol Type plus
// the ./bedrock-provider subpath import. Reads PACKAGES_READ_TOKEN from the environment;
// never prints it. Exit non-zero naming each failure.
// Usage: node scripts/verify-packed-package.mjs [--update]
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
const EXPECTED_FILES = ["dist", "bedrock-provider.js", "bedrock-provider.d.ts", "README.md"];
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

// 1. Build fresh, then pack the real tarball. prepack (npm run build) is the compile step;
// building explicitly here guarantees dist/ and the LICENSE copy exist even on a clean
// checkout, and the subsequent `npm pack --ignore-scripts` does not rebuild — it packs the
// artifact this command just produced. The build and pack subprocesses must NOT inherit the
// registry credential: they only compile and assemble, and a dependency or build step must
// never read PACKAGES_READ_TOKEN.
const SAFE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
try {
  execFileSync("npm", ["run", "build"], { cwd: pkgRoot, encoding: "utf8", stdio: "pipe", env: SAFE_ENV });
} catch (e) {
  fail(`npm run build failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
}
const packDir = mkdtempSync(join(tmpdir(), "pack-ver-"));
let tarball;
try {
  const out = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", packDir], {
    cwd: pkgRoot,
    encoding: "utf8",
    env: SAFE_ENV,
  });
  const name = out.trim().split("\n").pop().trim();
  tarball = join(packDir, name);
} catch (e) {
  fail(`npm pack failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
}
console.log(`packed: ${tarball || "(none)"}`);

if (tarball && existsSync(tarball)) {
  const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  // Committed tarball-listing snapshot is the acceptance artifact; compare and fail on drift.
  const artifactPath = join(pkgRoot, "tests/e2e/artifacts/pi-ai-tarball-files.txt");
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

  // 2. Required members + forbidden tops.
  for (const f of ["dist/index.js", "dist/index.d.ts", "bedrock-provider.js", "bedrock-provider.d.ts", "LICENSE", "README.md", "package.json"]) {
    if (!listing.includes(`package/${f}`)) fail(`required member missing from tarball: ${f}`);
  }
  if (!listing.some((m) => m.startsWith("package/dist/"))) fail("required files entry missing: dist/");
  for (const m of listing) {
    const top = m.replace(/^package\//, "").split("/")[0];
    if (FORBIDDEN_TOP.includes(top)) fail(`forbidden path packed: ${m}`);
  }
  ok(`tarball listing: ${listing.length} members`);

  // 3. Extract; scan for old-scope names; verify LICENSE byte-equality with workspace root.
  const extractDir = mkdtempSync(join(tmpdir(), "pack-extract-"));
  execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
  const exRoot = join(extractDir, "package");
  const allFiles = walkFiles(exRoot, exRoot);
  let scopeHits = 0;
  for (const rel of allFiles) {
    // Scan every packed file, including .map sourcemaps: they are UTF-8 JSON embedding
    // sourcesContent, so a leaked old-scope name in original source would hide there.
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

  // LICENSE must equal the workspace-root LICENSE byte for byte (upstream MIT notice).
  const rootLicense = join(repoRoot, "LICENSE");
  if (!existsSync(join(exRoot, "LICENSE"))) {
    fail("LICENSE missing from tarball");
  } else if (existsSync(rootLicense)) {
    if (readFileSync(join(exRoot, "LICENSE"), "utf8") !== readFileSync(rootLicense, "utf8")) {
      fail("packed LICENSE does not equal workspace-root LICENSE byte for byte");
    } else ok("packed LICENSE equals workspace-root LICENSE");
  }

  // 4. packed package.json: files whitelist, deps, publishConfig, scripts, export surface.
  const packed = JSON.parse(readFileSync(join(exRoot, "package.json"), "utf8"));
  // files whitelist must be exact — a dropped entry (e.g. README.md) or an addition fails.
  if (JSON.stringify(packed.files) !== JSON.stringify(EXPECTED_FILES)) {
    fail(`files whitelist not exact: ${JSON.stringify(packed.files)} != ${JSON.stringify(EXPECTED_FILES)}`);
  } else ok("files whitelist exact");
  // export-surface preservation: main/types/bin exact, and every exports entry must keep its
  // condition order (types before import) — a reorder redirects consumer type resolution.
  if (packed.main !== "./dist/index.js") fail(`main changed: ${packed.main}`);
  if (packed.types !== "./dist/index.d.ts") fail(`types changed: ${packed.types}`);
  if (packed.bin?.["pi-ai"] !== "./dist/cli.js") fail(`bin['pi-ai'] changed: ${packed.bin?.["pi-ai"]}`);
  // export-surface preservation: exact equality on the whole exports object, same strictness
  // as EXPECTED_FILES. A retargeted target (import→index.js), an extra "./cli" key, or a
  // reordered condition must all fail — key/name-only comparison misses every one of those.
  const EXPECTED_EXPORTS = {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./oauth": { types: "./dist/oauth.d.ts", import: "./dist/oauth.js" },
    "./bedrock-provider": { types: "./bedrock-provider.d.ts", import: "./bedrock-provider.js" },
  };
  if (JSON.stringify(packed.exports) !== JSON.stringify(EXPECTED_EXPORTS)) {
    fail(`exports map not exact: ${JSON.stringify(packed.exports)}`);
  } else ok("exports map exact");
  if (packed.repository?.directory !== "packages/ai") {
    fail(`repository.directory is '${packed.repository?.directory}', expected 'packages/ai'`);
  }
  for (const sec of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [k, v] of Object.entries(packed[sec] || {})) {
      if (/^(file|workspace):/.test(v)) fail(`${sec}.${k} uses ${v.split(":")[0]}: specifier`);
    }
  }
  // publishConfig exact: exactly these two keys, nothing more — an extra `tag:"beta"` is
  // honored by npm publish and would silently redirect the release channel.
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
  // Publish-time lifecycle hooks run with the publish/install credential in env — a packed
  // postinstall/install/preinstall is a credential-exfiltration path. Reject them outright.
  const dangerous = ["preinstall", "install", "postinstall", "prepublish", "prepublishOnly", "publish", "postpublish"].filter(
    (k) => scripts[k],
  );
  if (dangerous.length) fail(`publish/install-time lifecycle script(s) in packed manifest: ${dangerous.join(", ")}`);
  const buildGraph = [scripts.build, scripts.prepack, scripts["copy-license"]].filter(Boolean).join(" ");
  if (/assert-published-exports/.test(buildGraph)) fail("build graph invokes smoke script");
  if (/generate-models/.test(buildGraph)) fail("build graph invokes generate-models (must be split out)");
  // repository must name the MagCarta fork, not upstream.
  if (!/MagCartaAI\/magcarta-pi-mono/.test(packed.repository?.url || "")) {
    fail(`repository.url is not the MagCarta fork: ${packed.repository?.url}`);
  } else ok("repository names MagCartaAI/magcarta-pi-mono");
  if (failures.length === scriptsFailuresBefore) {
    ok("scripts contract holds (prepack build-only, no smoke, no prepublishOnly)");
  }

  // 5. Install the tarball into an empty project with only the repo-root committed .npmrc.
  // The install/consumer checks are a hard requirement, not optional: without the read token
  // they cannot run, and a verifier that skips them proves nothing — so fail closed.
  if (!process.env.PACKAGES_READ_TOKEN) {
    fail("PACKAGES_READ_TOKEN not set — cannot run the install/consumer checks (they are required)");
  } else {
    const projDir = mkdtempSync(join(tmpdir(), "pack-install-"));
    writeFileSync(
      join(projDir, "package.json"),
      JSON.stringify({ name: "verify-consumer", version: "1.0.0", type: "module" }, null, 2),
    );
    cpSync(join(repoRoot, ".npmrc"), join(projDir, ".npmrc"));
    try {
      // --ignore-scripts: a tarball carrying a postinstall hook must never execute it here
      // with the read token in env. The artifact is library code exercised by import below.
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", tarball], {
        cwd: projDir,
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, npm_config_userconfig: join(projDir, ".npmrc") },
      });
      ok("tarball installed into empty project");
    } catch (e) {
      fail(`tarball install failed: ${(e.stderr || e.message).toString().slice(0, 200)}`);
    }

    // 6. Exercise consumer operations against the installed copy through the checkout's
    // assert-published-exports.mjs. The smoke subprocess imports the artifact's code, so it
    // must run WITHOUT the credential in its environment — a malicious artifact must not read
    // PACKAGES_READ_TOKEN from a process that imports it. Pass only what the import needs.
    const installed = join(projDir, "node_modules", PKG_NAME);
    if (existsSync(installed)) {
      try {
        execFileSync("node", [join(pkgRoot, "scripts/assert-published-exports.mjs"), installed], {
          stdio: "pipe",
          env: { PATH: process.env.PATH, HOME: projDir, USERPROFILE: projDir },
        });
        ok("installed artifact passes assert-published-exports (root Type + ./bedrock-provider)");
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
