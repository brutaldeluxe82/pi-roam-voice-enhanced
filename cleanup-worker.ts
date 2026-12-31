// Transcription cleanup on a session's worker (`VoiceCleanup`): the page sends a final transcript (after its
// dictionary pass), the person's cleanup prompt, dictionary and chosen model. Cleanup runs on the session's harness
// models through a short-lived Durable task (the task runtime is where a worker facet gets `Models`: no new API keys,
// the same model providers the conversation already uses), with the person's chosen model first when there is one and
// the conversation's active model as the default. The answer is validated and never replaces the input on a failure, an
// invalid output or a timeout. The task is background and abandoned on restart, so it never keeps the conversation
// busy or outlives a worker.

import {
	BACKGROUND_CONTEXT,
	type Context,
	type FacetHost,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, defineTask } from "@earendil-works/pi-roam/v1/worker";
import {
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	type SessionSettings as SessionSettingsValue,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	buildCleanupSystemPrompt,
	buildCleanupUserPrompt,
	CLEANUP_TIMEOUT_MS,
	type CleanupThinking,
	clampThinkingLevel,
	cleanupMaxTokens,
	finalizeCleanup,
	supportedThinkingLevels,
} from "./cleanup.ts";
import { type CleanupAnswer, type CleanupArgs, VoiceCleanup } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";

/** A model candidate: its model provider's id and a model's id there. */
type Candidate = { readonly provider: string; readonly model: string };

/** What the cleanup task gets: the model candidates in preference order and the prompt. */
export type CleanupTaskInput = {
	readonly candidates: readonly Candidate[];
	readonly system: string;
	readonly user: string;
	readonly thinking: CleanupThinking;
	readonly maxTokens: number;
	readonly timeoutMs: number;
};

type CleanupTaskState = { readonly phase: "clean" };

/** What the cleanup task commits: the model's text (or why it failed). */
export type CleanupTaskResult = {
	readonly text: string;
	readonly stopReason: string;
	readonly error?: string;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The cleanup task: calls the first candidate model the harness's models offer, with no tools, temperature 0, thinking
 * off, a bounded output and a timeout. Its result is committed as the task's outcome; the remote call validates it.
 */
export const CleanupTask = defineTask<CleanupTaskInput, CleanupTaskState, CleanupTaskResult>({
	name: voicePlugin.id("cleanup-task"),
	version: 1,
	initial: () => ({ phase: "clean" }),
	phases: {
		clean: async (task, runtime, context) => {
			let result: CleanupTaskResult;
			try {
				const found = task.input.candidates
					.map((candidate) => ({
						candidate,
						model: runtime.models.getModel(candidate.provider, candidate.model),
					}))
					.find(({ model }) => model !== undefined);
				if (found?.model === undefined) {
					result = { text: "", stopReason: "error", error: "no cleanup model available" };
				} else {
					const signal = AbortSignal.any([runtime.signal, AbortSignal.timeout(task.input.timeoutMs)]);
					const thinking = clampThinkingLevel(
						task.input.thinking,
						supportedThinkingLevels(found.model.reasoning, found.model.thinkingLevelMap),
					);
					const message = await runtime.models.completeSimple(
						found.model,
						{
							systemPrompt: task.input.system,
							messages: [{ role: "user", content: task.input.user, timestamp: runtime.now() }],
						},
						{
							signal,
							temperature: 0,
							maxTokens: task.input.maxTokens,
							...(thinking === "off" ? {} : { reasoning: thinking }),
						},
					);
					const text = message.content
						.filter((block): block is { readonly type: "text"; readonly text: string } => block.type === "text")
						.map((block) => block.text)
						.join("");
					result =
						message.stopReason === "error" || message.stopReason === "aborted"
							? {
									text: "",
									stopReason: message.stopReason,
									error: message.errorMessage ?? message.stopReason,
								}
							: { text, stopReason: message.stopReason };
				}
			} catch (error) {
				result = { text: "", stopReason: "error", error: messageOf(error) };
			}
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** The conversation's active model (its agent's), else the session's setting; undefined if neither is known. */
async function activeModel(
	open: OpenHarness,
	settings: SessionSettingsValue | null | undefined,
	conversation: ConversationKey,
	ctx: Context,
): Promise<Candidate | undefined> {
	try {
		const found = await open.durable.conversation(conversationId(conversation), ctx);
		if (found !== undefined) {
			const model = (await found.agent(ctx)).model;
			if (model !== undefined) return { provider: model.provider, model: model.modelId };
		}
	} catch {
		// No conversation yet: the session's own model setting answers.
	}
	if (settings?.known === true) {
		const own = settings.conversations.get(conversation)?.model;
		const choice = own === null || own === undefined ? settings.model : own;
		if (choice !== null && choice !== undefined) return { provider: choice.provider, model: choice.model };
	}
	return undefined;
}

/** Serves `VoiceCleanup` on the session's worker `host`. */
export function serveCleanup(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		VoiceCleanup,
		({ conversation }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			return {
				clean: async (args: CleanupArgs, ctx: Context): Promise<CleanupAnswer> => {
					const fallback: CleanupAnswer = { text: args.text, cleaned: false };
					const open = (await until(harness, (value) => value !== undefined, ctx))!;
					if (open.closing) return fallback;
					let abort: (() => void) | undefined;
					try {
						await open.ready(ctx);
						if (open.closing) return fallback;
						const candidates: Candidate[] = [];
						const add = (candidate: Candidate | undefined): void => {
							if (candidate === undefined) return;
							if (candidates.some((one) => one.provider === candidate.provider && one.model === candidate.model))
								return;
							candidates.push(candidate);
						};
						add(args.model ?? undefined);
						if (args.model === null) add(await activeModel(open, settings.value, conversation, ctx));
						if (candidates.length === 0) return fallback;
						const system = buildCleanupSystemPrompt({
							prompt: args.prompt,
							dictionary: args.dictionary,
							...(args.agentName === undefined ? {} : { agentName: args.agentName }),
							...(args.language === undefined ? {} : { language: args.language }),
						});
						const user = buildCleanupUserPrompt(args.text);
						const created = await open.durable.commit(
							(tx) =>
								tx.createTask(
									CleanupTask,
									{
										candidates,
										system,
										user,
										thinking: args.thinking,
										maxTokens: cleanupMaxTokens(args.text),
										timeoutMs: CLEANUP_TIMEOUT_MS,
									},
									{
										ownership: { kind: "conversation" },
										conversationId: conversationId(conversation),
										background: true,
										abandonOnRestart: true,
									},
								),
							ctx,
						);
						const stop = () => {
							void open.durable.abortTask(created, BACKGROUND_CONTEXT).catch(() => {});
						};
						abort = stop;
						ctx.abortSignal?.addEventListener("abort", stop, { once: true });
						const settled = await open.durable.waitForTask(created, ctx);
						const state = settled.state;
						if (state.status !== "terminal" || state.outcome.status !== "completed") return fallback;
						const result = state.outcome.result;
						if (result.stopReason !== "stop") return fallback;
						const outcome = finalizeCleanup(args.text, result.text, { dictionary: args.dictionary });
						return { text: outcome.text, cleaned: outcome.cleaned };
					} catch {
						abort?.();
						return fallback;
					} finally {
						if (abort !== undefined) ctx.abortSignal?.removeEventListener("abort", abort);
					}
				},
			};
		},
		{ admit: admitBySessionAccess(VoiceCleanup) },
	);
}
