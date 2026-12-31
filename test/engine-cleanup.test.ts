import assert from "node:assert/strict";
import { it } from "node:test";
import { StartChat } from "../start.ts";
import { type VoiceChat, VoiceEngine } from "../voice/engine.ts";

/** A microphone and room with no audio: finals still go through the real engine. */
async function fixture(target: () => unknown, clean?: (text: string, signal: AbortSignal) => Promise<string>) {
	const saved = new Map<string, PropertyDescriptor | undefined>();
	const put = (key: string, value: unknown) => {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, value });
	};
	class Socket {
		static OPEN = 1;
		static last: Socket;
		readyState = 1;
		binaryType = "";
		onopen?: () => void;
		onmessage?: (event: { data: string }) => void;
		onclose?: () => void;
		onerror?: () => void;
		constructor() {
			Socket.last = this;
		}
		send() {}
		close() {}
		emit(event: object) {
			this.onmessage?.({ data: JSON.stringify(event) });
		}
	}
	class Audio {
		sampleRate = 48000;
		state = "running";
		destination = {};
		onstatechange = null;
		createMediaStreamSource() {
			return { connect() {}, disconnect() {} };
		}
		createScriptProcessor() {
			return { connect() {}, disconnect() {}, onaudioprocess: null };
		}
		async close() {}
		async resume() {}
	}
	put("WebSocket", Socket);
	put("AudioContext", Audio);
	put("location", { origin: "https://test" });
	put("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
	put("addEventListener", () => {});
	put("removeEventListener", () => {});
	put("navigator", {
		mediaDevices: {
			getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }),
			addEventListener() {},
			removeEventListener() {},
			enumerateDevices: async () => [],
		},
	});
	const engine = new VoiceEngine(
		{ address: async () => "/room" },
		target as () => VoiceChat | undefined,
		() => ({ voice: "", speed: 1 }),
		() => {},
		() => true,
		false,
		undefined,
		() => ({ dictionary: [{ term: "Pi Roam", aliases: ["Pyrrh"] }], enabled: clean !== undefined, clean }),
	);
	engine.speaks = false;
	await engine.start();
	await new Promise((r) => setTimeout(r, 0));
	return {
		engine,
		socket: Socket.last,
		restore: () => {
			engine.stop();
			for (const [key, value] of saved) {
				if (value) Object.defineProperty(globalThis, key, value);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

it("applies the dictionary before start-page first words create a session", async () => {
	const sent: string[] = [];
	const start = new StartChat((text) => sent.push(text));
	const f = await fixture(() => start.chat);
	try {
		f.socket.emit({ type: "final", text: "Ask Pyrrh", ms: 1 });
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(sent, ["Ask Pi Roam"]);
	} finally {
		f.restore();
	}
});

it("delivers a smart-end utterance held when the mode is stopped", async () => {
	const sent: string[] = [];
	const f = await fixture(() => ({
		chatMode: false,
		view: undefined,
		send: async (text: string) => {
			sent.push(text);
		},
		stop: async () => ({ restored: [] }),
	}));
	try {
		f.socket.emit({ type: "final", text: "Ask Pyrrh about", ms: 1, unfinished: true, silence: 0 });
		assert.deepEqual(sent, []);
		f.engine.stop();
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(sent, ["Ask Pi Roam about"]);
	} finally {
		f.restore();
	}
});

it("keeps finals in order and falls back when stopping aborts cleanup", async () => {
	const sent: string[] = [];
	const clean = (_text: string, signal: AbortSignal) =>
		new Promise<string>((_resolve, reject) => {
			if (signal.aborted) reject(signal.reason);
			else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	const f = await fixture(
		() => ({
			chatMode: false,
			view: undefined,
			send: async (text: string) => {
				sent.push(text);
			},
			stop: async () => ({ restored: [] }),
		}),
		clean,
	);
	try {
		f.socket.emit({ type: "final", text: "Ask Pyrrh", ms: 1 });
		await new Promise((r) => setTimeout(r, 0));
		f.socket.emit({ type: "final", text: "then continue", ms: 1, unfinished: true, silence: 0 });
		f.engine.stop();
		await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual(sent, ["Ask Pi Roam", "then continue"]);
	} finally {
		f.restore();
	}
});

it("holds an earlier cleanup on stop until explicitly sent, without restarting the run", async () => {
	const sent: string[] = [];
	let stops = 0;
	const view = { entries: [], docs: { "pi.live": { run: {} } } };
	const chat = {
		chatMode: false,
		view: { value: view, watch: async () => ({ value: view, start: async () => {} }) },
		run: async (fn: (ctx: object) => Promise<unknown>) => ({ kind: "ok", value: await fn({}) }),
		send: async (text: string) => {
			sent.push(text);
		},
		stop: async () => {
			stops++;
			return { restored: [] };
		},
	};
	const clean = (_text: string, signal: AbortSignal) =>
		new Promise<string>((_resolve, reject) =>
			signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
		);
	const f = await fixture(() => chat, clean);
	try {
		f.socket.emit({ type: "final", text: "Ask Pyrrh", ms: 1 });
		await new Promise((r) => setTimeout(r, 0));
		f.socket.emit({ type: "final", text: "stop", ms: 1 });
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(stops, 1);
		assert.deepEqual(sent, []);
		assert.equal(f.engine.deliveryPaused, true);
		f.engine.rebind();
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(sent, [], "rebind must not resume stopped delivery");
		f.engine.resumeDelivery();
		await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual(sent, ["Ask Pi Roam"]);
		assert.equal(stops, 1, "the explicit send must not stop the old run again");
	} finally {
		f.restore();
	}
});
