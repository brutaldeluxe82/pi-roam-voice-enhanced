// The speech service tools (`contract.ts`): the set a session's agents get the tools over the speech service from, on a
// faux model (`testHarness`). The seeded one gives every tool under its old name, in a line of every request; one
// switched off is gone; in a closed place none is there, and one put there brings them back.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type KindName,
	type PiRoamPrincipal,
	type ThingId,
	ThingsList,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	type TestThings,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import { SPEECH_SWITCHES, SpeechToolsKind } from "../contract.ts";
import { SPEECH } from "../worker.ts";
import { pluginCopy } from "./plugin-copy.ts";

/** The tools as they were named before they came from a set, each its switch. */
const NAMES = ["configure", "drop", "read"].map((verb) => `pi_roam_voice_enhanced__speech__${verb}`);

/** The set's own tools. */
const OWN = ["config", "make", "switch"].map((verb) => `pi_roam_voice_enhanced__tools__${verb}`);

let t: TestServer;
let h: TestHarness;
let store: TestThings;
let copy: string | undefined;
let by: { readonly kind: "person"; readonly person: Awaited<ReturnType<typeof machineOwner>>["person"] };
/** The speech service tools seeded in Pi. */
let seeded: ThingId;
before(async () => {
	copy = await pluginCopy();
	t = await testServer({ plugins: [copy, TEST_MODEL_PROVIDER] }, context);
	by = { kind: "person", person: (await machineOwner(t, context)).person };
	store = await thingsStore(t.host, context);
	h = await testHarness(t, { plugins: [copy] }, context);
	const { thing } = await t.host.get(OneThing, { kind: SpeechToolsKind.name }, context);
	seeded = (await until(thing, (id) => id !== "", within("the speech service tools", context))) as ThingId;
	await h.held(seeded, (held) => held.granted.has("use"), within("the speech service tools held", context));
});
after(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			if (copy !== undefined) await rm(copy, { recursive: true, force: true });
		}
	}
});

/** Runs `code` as a script of the agents' next turn: what it answered, or `{ error }` with its error's text. */
async function script(code: string): Promise<Record<string, unknown>> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	]);
	assert.equal((await h.ask("go", context)).status, "done");
	const { isError, text } = h.results().at(-1)!;
	return isError ? { error: text } : JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
}

/** The plugin's tools the agents' scripts can call now. */
async function toolsNow(): Promise<unknown> {
	return (
		await script(
			'return { names: Object.keys(tools).filter((name) => name.startsWith("pi_roam_voice_enhanced__")).sort() };',
		)
	).names;
}

/** The tools over the speech service alone: Pi Roam 1.12 gives the set's own (`OWN`) in a closed place too. */
async function speechTools(): Promise<string[]> {
	return ((await toolsNow()) as string[]).filter((name) => !OWN.includes(name));
}

/** Runs `fn` as the machine's owner. */
async function asOwner<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(await machineOwner(t, context), context)).root(fn, context);
}

/** Waits until the session holds `count` speech service tools things. */
async function holds(count: number): Promise<void> {
	await until(
		await h.host.registry(HeldThings, context),
		(holding) => (holding?.things.get(SpeechToolsKind.name) ?? []).length === count,
		within(`${count} speech service tools held`, context),
	);
}

describe("the speech service tools", () => {
	it("give every tool under the name it had, in one line of every request", async () => {
		assert.deepEqual(await toolsNow(), [...NAMES, ...OWN]);
		const lines = h
			.sections()
			.get("codemode")!
			.split("\n")
			.filter((line) => line.includes("pi_roam_voice_enhanced__"));
		assert.ok(
			lines.some((line) => line.includes(SPEECH.description)),
			lines.join("\n"),
		);
	});

	it("lack a tool switched off, and only that one", async () => {
		const flip = (on: boolean) =>
			asOwner(async (ctx) => {
				const set = await ctx.get(SpeechToolsKind.contract, { workspace: h.workspace, thing: seeded as never });
				await set.switchTool!({ tool: "drop", on }, ctx);
			});
		const off = (ref: object) => (ref as { disabled: { value: readonly string[] } }).disabled.value.includes("drop");
		await flip(false);
		await h.held(seeded, ({ ref }) => off(ref), within("drop off", context));
		assert.deepEqual(await toolsNow(), [...NAMES.filter((name) => !name.endsWith("__drop")), ...OWN]);
		await flip(true);
		await h.held(seeded, ({ ref }) => !off(ref), within("drop on", context));
	});

	it("are none in a closed place, until a set is put there", async () => {
		await asOwner(async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: h.workspace });
			await here.setShowsThings!({ shown: false }, ctx);
			// What the agent runs on (its model, code mode, ...) is let in again, all but this plugin's.
			const things = await ctx.get(ThingsList, { workspace: h.workspace, kind: "" as KindName, from: "above" });
			const listed = await things.list.watch(ctx);
			await listed.stop();
			for (const { thing, kind } of listed.value.rows)
				if (!kind.startsWith("pi-roam-voice-enhanced.")) await here.hideThing!({ thing, shown: true }, ctx);
		});
		await holds(0);
		assert.deepEqual(await speechTools(), []);
		await store.make(
			{
				workspace: h.workspace,
				kind: SpeechToolsKind.name,
				name: "Speech service tools",
				input: { disabled: [...SPEECH_SWITCHES.filter((name) => name !== "read"), "manage"] },
				by,
			},
			context,
		);
		await holds(1);
		assert.deepEqual(await speechTools(), ["pi_roam_voice_enhanced__speech__read"]);
	});
});
