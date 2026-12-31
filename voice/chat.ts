import { ChordError, type Context, isChordError } from "@earendil-works/pi-roam/v1";
import type { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { Action, Held } from "@earendil-works/pi-roam/v1/web";
import type { VoiceChat } from "./engine.ts";

/**
 * The conversation as voice mode uses it: its view (Read), sending as the person (Send), stopping the agent (Stop),
 * each call through `run`.
 */
export function chatOf(
	feed: Held<typeof AgentConversation> | undefined,
	run: Action["overlap"],
): VoiceChat | undefined {
	const view = feed?.can.read?.view;
	const send = feed?.can.send?.submit;
	const stop = feed?.can.stop?.abort;
	if (view === undefined || send === undefined) return undefined;
	return {
		// The feed's `view` is Durable's conversation view, sent as `unknown()` (no schema).
		view: view as VoiceChat["view"],
		chatMode: false,
		agentName: "Pi",
		run,
		// What the person says while the agent works reaches it at its next step, as a press of Send does (a message
		// that interrupts stops the run first: `voice/transcripts.ts`).
		send: (text, requestId) => callValue(run, (ctx) => send({ parts: [text], whenBusy: "steer", requestId }, ctx)),
		stop: async () => {
			if (stop !== undefined) await callValue(run, (ctx) => stop(ctx));
			return { restored: [] };
		},
	};
}

/** `call`'s value through `run`; its refusal rejects with its words (the engine reports it, or tries again). */
export async function callValue<T>(run: Action["overlap"], call: (ctx: Context) => Promise<T>): Promise<T> {
	// useAction formats errors for display, but the raw error must survive for retry classification.
	let failure: unknown;
	let caught = false;
	const result = await run(async (ctx) => {
		try {
			return await call(ctx);
		} catch (error) {
			caught = true;
			failure = error;
			throw error;
		}
	});
	if (result.kind === "failed") {
		if (isChordError(failure)) throw new ChordError({ ...failure.toJSON(), message: result.error });
		throw caught && failure instanceof Error ? new Error(result.error, { cause: failure }) : new Error(result.error);
	}
	return result.value;
}
