import assert from "node:assert/strict";
import { it } from "node:test";

it("keeps deferred delivery with its conversation across navigation", async () => {
	const { DeliveryOwners } = await import("../delivery-owners.ts");
	const { PendingTranscripts } = await import("../voice/transcripts.ts");
	type Place = import("../voice/engine.ts").VoicePlace;
	const owners = new DeliveryOwners(() => {});
	const sent: string[] = [];
	let place: Place | undefined;
	let cleaning = true;
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};
	const queue = new PendingTranscripts({
		target: () => place?.chat(),
		busy: () => false,
		log: () => {},
		onError: () => {},
		onChange: notify,
	});
	const engine = {
		get deliveryIdle() {
			return !cleaning && !queue.pending;
		},
		subscribeDelivery(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		moveTo(next: Place) {
			place = next;
			void queue.flush();
		},
	} as unknown as import("../voice/engine.ts").VoiceEngine;
	const target = (session: string): Place => ({
		room: { address: async () => "" },
		settings: () => ({ voice: "", speed: 1 }),
		onChange: () => {},
		chat: () =>
			({
				send: async (text: string) => {
					sent.push(`${session}:${text}`);
				},
				stop: async () => ({ restored: [] }),
			}) as never,
	});
	const a = {},
		b = {},
		again = {};
	owners.bind("a", a, target("a"));
	owners.unbind("a", a);
	owners.retain("a", engine);
	owners.bind("b", b, target("b"));
	// Cleanup finishes only after A was unmounted and B is visible.
	queue.push("first");
	queue.push("second");
	cleaning = false;
	notify();
	await Promise.resolve();
	assert.deepEqual(sent, []);
	owners.bind("a", again, target("a"));
	for (let i = 0; i < 20 && sent.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(sent, ["a:first", "a:second"]);
	owners.unbind("a", again);
	owners.unbind("b", b);
});

it("a paused older owner blocks a newer owner until explicitly resumed", async () => {
	const { DeliveryOwners } = await import("../delivery-owners.ts");
	const { PendingTranscripts } = await import("../voice/transcripts.ts");
	type Place = import("../voice/engine.ts").VoicePlace;
	const owners = new DeliveryOwners(() => {});
	const sent: string[] = [];
	const make = (text: string, paused: boolean) => {
		let place: Place | undefined;
		const listeners = new Set<() => void>();
		const queue = new PendingTranscripts({
			target: () => place?.chat(),
			busy: () => false,
			log: () => {},
			onError: () => {},
			onChange: () => {
				for (const listener of listeners) listener();
			},
		});
		if (paused) queue.pause();
		queue.push(text);
		return {
			get deliveryIdle() {
				return !queue.pending;
			},
			get deliveryPaused() {
				return queue.paused;
			},
			resumeDelivery() {
				queue.resume();
			},
			subscribeDelivery(listener: () => void) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			moveTo(next: Place) {
				place = next;
				void queue.flush();
			},
		} as unknown as import("../voice/engine.ts").VoiceEngine;
	};
	const old = make("older", true),
		next = make("newer", false);
	owners.retain("a", old);
	owners.retain("a", next);
	owners.bind(
		"a",
		{},
		{
			room: { address: async () => "" },
			settings: () => ({ voice: "", speed: 1 }),
			onChange: () => {},
			chat: () =>
				({
					send: async (text: string) => {
						sent.push(text);
					},
					stop: async () => ({ restored: [] }),
				}) as never,
		},
	);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.deepEqual(sent, []);
	assert.deepEqual(owners.paused("a"), [old]);
	old.resumeDelivery();
	for (let i = 0; i < 20 && sent.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(sent, ["older", "newer"]);
});

it("a stop spoken while the run is stopping prevents the queued send until explicit resume", async () => {
	const { PendingTranscripts } = await import("../voice/transcripts.ts");
	const sent: string[] = [];
	let finishStop!: (value: { restored: string[] }) => void;
	const stopped = new Promise<{ restored: string[] }>((resolve) => {
		finishStop = resolve;
	});
	let stops = 0;
	const queue = new PendingTranscripts({
		target: () => ({
			send: async (text) => {
				sent.push(text);
			},
			stop: () => {
				stops++;
				return stopped;
			},
		}),
		busy: () => true,
		log: () => {},
		onError: () => {},
		onChange: () => {},
	});
	queue.push("earlier words");
	assert.equal(stops, 1);
	queue.pause();
	finishStop({ restored: [] });
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(sent, []);
	assert.equal(queue.size, 1);
	await queue.flush();
	assert.deepEqual(sent, []);
	queue.resume();
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(sent, ["earlier words"]);
	assert.equal(stops, 1);
});

it("a permanent refusal after navigation keeps text and reports failure until an explicit retry", async () => {
	const { DeliveryOwners } = await import("../delivery-owners.ts");
	const { PendingTranscripts } = await import("../voice/transcripts.ts");
	const { ChordError } = await import("@earendil-works/pi-roam/v1");
	type Place = import("../voice/engine.ts").VoicePlace;
	const owners = new DeliveryOwners(() => {});
	const listeners = new Set<() => void>();
	let place: Place | undefined;
	let reject = true;
	const sent: string[] = [];
	const queue = new PendingTranscripts({
		target: () => place?.chat(),
		busy: () => false,
		log: () => {},
		onError: () => {},
		onChange: () => {
			for (const listener of listeners) listener();
		},
	});
	const engine = {
		get deliveryIdle() {
			return !queue.pending;
		},
		get deliveryFailure() {
			return queue.failure;
		},
		retryDelivery() {
			queue.retryFailure();
		},
		subscribeDelivery(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		moveTo(next: Place) {
			place = next;
			void queue.flush();
		},
	} as unknown as import("../voice/engine.ts").VoiceEngine;
	queue.push("precious dictated text");
	owners.retain("a", engine);
	owners.bind(
		"b",
		{},
		{
			room: { address: async () => "" },
			settings: () => ({ voice: "", speed: 1 }),
			onChange: () => {},
			chat: () => undefined,
		},
	);
	owners.bind(
		"a",
		{},
		{
			room: { address: async () => "" },
			settings: () => ({ voice: "", speed: 1 }),
			onChange: () => {},
			chat: () =>
				({
					send: async (text: string) => {
						if (reject) throw new ChordError({ code: "forbidden", message: "not allowed" });
						sent.push(text);
					},
					stop: async () => ({ restored: [] }),
				}) as never,
		},
	);
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(owners.pending("a"), true);
	assert.equal(owners.failed("a")[0], engine);
	assert.deepEqual(engine.deliveryFailure, { text: "precious dictated text", message: "Send failed: not allowed" });
	assert.deepEqual(sent, []);
	reject = false;
	engine.retryDelivery();
	for (let i = 0; i < 20 && sent.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(sent, ["precious dictated text"]);
});

it("chatOf preserves actual action refusal classification for delivery and retry", async () => {
	const { ChordError } = await import("@earendil-works/pi-roam/v1");
	const { chatOf } = await import("../voice/chat.ts");
	const { PendingTranscripts } = await import("../voice/transcripts.ts");
	let code: "forbidden" | "unavailable" | "ok" = "forbidden";
	const sent: string[] = [];
	const feed = {
		can: {
			read: { view: {} },
			send: {
				submit: async ({ parts }: { parts: string[] }) => {
					if (code !== "ok") throw new ChordError({ code, message: `${code} original` });
					sent.push(parts[0]!);
				},
			},
			stop: { abort: async () => {} },
		},
	};
	// useAction.overlap translates the thrown ChordError into a display string.
	const action = async (call: (ctx: object) => Promise<unknown>) => {
		try {
			return { kind: "done", value: await call({}) };
		} catch {
			return { kind: "failed", error: "localized refusal" };
		}
	};
	const chat = chatOf(feed as never, action as never)!;
	const queue = new PendingTranscripts({
		target: () => chat,
		busy: () => false,
		log: () => {},
		onError: () => {},
		onChange: () => {},
		retryMs: 10000,
	});
	queue.push("recoverable words");
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(queue.failure, { text: "recoverable words", message: "Send failed: localized refusal" });
	code = "unavailable";
	queue.retryFailure();
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(queue.failure, undefined, "unavailable is transient");
	assert.equal(queue.size, 1);
	code = "ok";
	await queue.flush();
	assert.deepEqual(sent, ["recoverable words"]);
});
