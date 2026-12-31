// roam-test: heavy (two real test-server startups, synthetic data only)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { CleanupPreference, DictionaryPreference, SpeechKind, VoicePreference } from "../contract.ts";
import { LICENCE, VoiceStore } from "../store.ts";
import { withFakeServer } from "./plugin-copy.ts";

it("preserves synthetic 0.3.1 data across a real server upgrade", { timeout: 120000 }, async () => {
	const old = await mkdtemp(join(tmpdir(), "voice-old-upgrade-"));
	const current = await mkdtemp(join(tmpdir(), "voice-new-upgrade-"));
	const root = new URL("..", import.meta.url);
	for (const name of await readdir(root))
		if ((/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json") || name === "voice")
			await cp(new URL(`../${name}`, import.meta.url), join(current, name), { recursive: true });
	let server: TestServer | undefined;
	try {
		// Export an exact local commit; no checkout, network, or user's plugin directory is touched.
		const archive = execFileSync("git", ["archive", "caf4b0e"], {
			cwd: new URL("..", import.meta.url),
			maxBuffer: 100_000_000,
		});
		execFileSync("tar", ["-x", "-C", old], { input: archive });
		await symlink(join(root.pathname, "node_modules"), join(old, "node_modules"));
		const legacy = await import(join(old, "store.ts"));
		await rm(join(old, "node_modules"));
		await withFakeServer(old);
		await withFakeServer(current);
		server = await testServer({ plugins: [old] }, context);
		const who = await owner(server, context);
		const principal = { kind: "person", person: who.person, name: who.name } as PiRoamPrincipal;
		const voice = { engine: "supertonic", voice: "supertonic-F1", speed: 1.1, language: "en" };
		const cleanup = {
			enabled: true,
			model: { provider: "synthetic-provider", model: "synthetic-model" },
			thinking: "low",
			prompt: "Synthetic cleanup prompt.",
		};
		const dictionary = [{ term: "Pi Roam", aliases: ["py roam"], source: "manual" }];
		const prefs = [
			[VoicePreference.name, 1, voice],
			[CleanupPreference.name, 2, cleanup],
			[DictionaryPreference.name, 2, dictionary],
		] as const;
		await server.host.root(
			async (ctx) => {
				for (const [key, version, value] of prefs)
					await (await ctx.get(MyPreferences, { key })).set({ version, value }, ctx);
			},
			context,
			{ principal },
		);
		const speech = await server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: SpeechKind.name });
			return until(one.thing, (id) => id !== "", within("synthetic speech service", ctx));
		}, context);
		await server.host.root(async (ctx) => {
			// Synthetic person only: this acceptance never applies to any real installation.
			// @ts-expect-error The dynamically exported legacy v3 contract differs from today’s v7.
			await (await ctx.get(legacy.VoiceStore, {})).accept({ speech, by: who.person }, ctx);
		}, context);
		const before = await server.host.root(
			// @ts-expect-error The dynamically exported legacy v3 query has its own contract.
			async (ctx) => (await (await ctx.get(legacy.VoiceStore, {})).setups.all.page({}, 1, ctx)).items[0],
			context,
		);
		const oldRows = await server.host.root(async (ctx) => {
			// These two query shapes are unchanged from v3; the contract itself is resolved at v3.
			const store = await ctx.get(legacy.VoiceStore as typeof VoiceStore, {});
			return {
				speech: (await store.speeches.one.page({ speech }, 1, ctx)).items[0],
				own: (await store.own.one.page({ speech }, 1, ctx)).items[0],
			};
		}, context);
		assert.equal(oldRows.own?.on, true);
		assert.equal(before?.licence, LICENCE);
		assert.equal(before?.here, true);
		const dataDir = server.dataDir;
		await server.stop(context);
		server = await testServer({ plugins: [current], dataDir }, context);
		await server.host.root(
			async (ctx) => {
				for (const [key, version, value] of prefs) {
					const pref = await ctx.get(MyPreferences, { key });
					const actual = await until(pref.current, (v) => v.version === version, within(`preference ${key}`, ctx));
					assert.deepEqual(actual, { version, value });
				}
			},
			context,
			{ principal },
		);
		const after = await server.host.root(
			async (ctx) => (await (await ctx.get(VoiceStore, {})).setups.all.page({}, 1, ctx)).items[0],
			context,
		);
		assert.deepEqual(after, before);
		const newRows = await server.host.root(async (ctx) => {
			const store = await ctx.get(VoiceStore, {});
			return {
				speech: (await store.speeches.one.page({ speech }, 1, ctx)).items[0],
				own: (await store.own.one.page({ speech }, 1, ctx)).items[0],
			};
		}, context);
		assert.deepEqual(newRows, oldRows);
	} finally {
		await server?.close(context);
		await rm(old, { recursive: true, force: true });
		await rm(current, { recursive: true, force: true });
	}
});
