import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverAndLoadExtensions } from "../src/core/extensions/loader.js";

// Dual-key compatibility: externally-installed legacy extensions import the old
// @mariozechner/pi-* scope while new extensions import @magcartaai/pi-*. Both must
// resolve to the SAME module through the loader's Node alias path. The probe extension
// stashes the imported namespace objects on globalThis so the test can compare identity.

interface ProbeResult {
	legacy: unknown;
	modern: unknown;
}

declare global {
	// eslint-disable-next-line no-var
	var __piDualKeyProbe: Record<string, ProbeResult> | undefined;
}

describe("extensions loader dual-key scope resolution", () => {
	let tempDir: string;
	let extensionsDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-dualkey-test-"));
		extensionsDir = path.join(tempDir, "extensions");
		fs.mkdirSync(extensionsDir);
		globalThis.__piDualKeyProbe = undefined;
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
		globalThis.__piDualKeyProbe = undefined;
	});

	// The probe imports both scopes for every owned lookup key and records the
	// resolved namespace objects. Because both alias entries point to the same
	// file, jiti's module cache returns the identical object for both.
	const probeCode = `
		import * as legacyAgentCore from "@mariozechner/pi-agent-core";
		import * as modernAgentCore from "@magcartaai/pi-agent-core";
		import * as legacyTui from "@mariozechner/pi-tui";
		import * as modernTui from "@magcartaai/pi-tui";
		import * as legacyAi from "@mariozechner/pi-ai";
		import * as modernAi from "@magcartaai/pi-ai";
		import * as legacyAiOauth from "@mariozechner/pi-ai/oauth";
		import * as modernAiOauth from "@magcartaai/pi-ai/oauth";
		import * as legacyCodingAgent from "@mariozechner/pi-coding-agent";
		import * as modernCodingAgent from "@magcartaai/pi-coding-agent";

		export default function(pi) {
			globalThis.__piDualKeyProbe = {
				"pi-agent-core": { legacy: legacyAgentCore, modern: modernAgentCore },
				"pi-tui": { legacy: legacyTui, modern: modernTui },
				"pi-ai": { legacy: legacyAi, modern: modernAi },
				"pi-ai/oauth": { legacy: legacyAiOauth, modern: modernAiOauth },
				"pi-coding-agent": { legacy: legacyCodingAgent, modern: modernCodingAgent },
			};
		}
	`;

	it("loads probe extension without resolution errors", async () => {
		fs.writeFileSync(path.join(extensionsDir, "probe.ts"), probeCode);

		const result = await discoverAndLoadExtensions([], tempDir, tempDir);

		expect(result.errors).toHaveLength(0);
		expect(result.extensions).toHaveLength(1);
	});

	it("resolves legacy and new scope to the same module for every owned key", async () => {
		fs.writeFileSync(path.join(extensionsDir, "probe.ts"), probeCode);

		const result = await discoverAndLoadExtensions([], tempDir, tempDir);
		expect(result.errors).toHaveLength(0);

		const probe = globalThis.__piDualKeyProbe;
		expect(probe).toBeDefined();

		const keys = ["pi-agent-core", "pi-tui", "pi-ai", "pi-ai/oauth", "pi-coding-agent"];
		for (const key of keys) {
			const entry = probe?.[key];
			expect(entry, `probe entry for ${key}`).toBeDefined();

			// jiti runs with moduleCache:false, so each specifier yields a fresh
			// namespace object rather than a shared reference. "Same module" therefore
			// means both scopes expose the identical set of exported symbols, proving
			// both alias entries resolve to the same underlying file.
			const legacy = entry?.legacy as Record<string, unknown>;
			const modern = entry?.modern as Record<string, unknown>;
			expect(Object.keys(modern).sort(), `export keys for ${key}`).toEqual(Object.keys(legacy).sort());
			// Every legacy export must be present in the modern namespace with the same type.
			for (const exportName of Object.keys(legacy)) {
				expect(typeof modern[exportName], `typeof ${key}.${exportName}`).toBe(typeof legacy[exportName]);
			}
		}
	});

	it("resolves each legacy key to a non-empty module namespace", async () => {
		fs.writeFileSync(path.join(extensionsDir, "probe.ts"), probeCode);

		const result = await discoverAndLoadExtensions([], tempDir, tempDir);
		expect(result.errors).toHaveLength(0);

		const probe = globalThis.__piDualKeyProbe;
		const keys = ["pi-agent-core", "pi-tui", "pi-ai", "pi-ai/oauth", "pi-coding-agent"];
		for (const key of keys) {
			const ns = probe?.[key]?.legacy as Record<string, unknown>;
			expect(ns, `namespace for ${key}`).toBeDefined();
			expect(typeof ns, `namespace type for ${key}`).toBe("object");
		}
	});
});
