// The page's own requests to voice mode's routes, as the signed-in person (the sign-in's token from the page's
// storage, as the base's requests carry it): a voice's sample, played one at a time, and the voice log.

import { reportError, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import type { ResolvedVoice } from "./choice.ts";
import { LOG_PATH, SAMPLE_PATH } from "./contract.ts";
import type { LogBatch } from "./voice/protocol.ts";

/** The headers that sign a request in as the page's person. */
function signedIn(): Record<string, string> {
	const token = localStorage.getItem(SIGN_IN_STORAGE) ?? "";
	return token === "" ? {} : { Authorization: `Bearer ${token}` };
}

/** The sample playing now, stopped by the next. */
let playing: { readonly context: AudioContext; source: AudioBufferSourceNode | undefined } | undefined;

/** Plays `voice`'s sample (the one before stopped); call in a tap, so the browser lets it play. */
export function playSample(voice: ResolvedVoice): void {
	stopSample();
	const context = new AudioContext();
	void context.resume().catch(() => {});
	const mine: { readonly context: AudioContext; source: AudioBufferSourceNode | undefined } = {
		context,
		source: undefined,
	};
	playing = mine;
	const query = new URLSearchParams({
		voice: voice.voice,
		speed: String(voice.speed),
		language: voice.language ?? "en",
	});
	fetch(`${SAMPLE_PATH}?${query}`, { headers: signedIn() })
		.then(async (reply) => {
			if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
			const buffer = await context.decodeAudioData(await reply.arrayBuffer());
			if (playing !== mine) return;
			const source = context.createBufferSource();
			source.buffer = buffer;
			source.connect(context.destination);
			source.onended = () => {
				if (playing === mine) stopSample();
			};
			mine.source = source;
			source.start();
		})
		.catch((error: unknown) => {
			if (playing === mine) stopSample();
			reportError("pi-roam-voice-enhanced: a voice's sample", error);
		});
}

/** Stops the sample playing, if any. */
export function stopSample(): void {
	const was = playing;
	playing = undefined;
	if (was === undefined) return;
	try {
		was.source?.stop();
	} catch {}
	void was.context.close().catch(() => {});
}

/** Sends a batch of the voice log to the server's log (`keepalive`: a batch sent as the page goes still arrives). */
export async function sendLog(batch: LogBatch): Promise<void> {
	const reply = await fetch(LOG_PATH, {
		method: "POST",
		headers: { ...signedIn(), "Content-Type": "application/json" },
		body: JSON.stringify(batch),
		keepalive: true,
	});
	// A refusal is final; a server error is tried again.
	if (reply.status >= 500) throw new Error(`HTTP ${reply.status}`);
}
