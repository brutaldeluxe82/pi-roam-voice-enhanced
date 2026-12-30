// Voice mode's names, as data every facet imports:
//
// - the Speech service (`pi-roam-voice-enhanced.speech`): where pi-speech runs, this machine or another one's address and token,
//   one in Pi, seeded in Global so every session reaches it; the token is kept in Secrets and never leaves the server.
//   Admins of Global (the owner) manage it.
// - the speech service tools (`pi-roam-voice-enhanced.tools`): the set a place's agents get the tools over the speech service
//   from. Voice mode itself never depends on it.
// - `VoiceService` (on the server): the service's voices for every person, and a single-use address of a
//   conversation's voice room for a person who may send to its agent.
// - `VoiceMode` (on a session's worker): a person's voice mode in one conversation, which turns the prompt section on
//   (short spoken answers), for whoever may send there.
// - the person's voice (voice, speed, language) and their pause before an utterance is sent: preferences, so
//   each person keeps one choice on every browser and in every conversation.
// - the routes: the voice room's socket, a voice's sample, the page's voice log, and the token drop.

import {
	admin,
	arr,
	bool,
	EpochMs,
	editor,
	type IdOf,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ThinkingLevel, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import {
	DEFAULT_CLEANUP_CHOICE,
	DICTIONARY_MAX_ALIASES,
	DICTIONARY_MAX_WORDS,
	DICTIONARY_WORD_MAX_LENGTH,
} from "./cleanup.ts";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";

/** A speech service's address (`https://voice.example.com`). */
export const SpeechUrl = str({ min: 1, max: 500, pattern: "^https?://[^\\s/]+(/[^\\s]*)?$" });

/** A speech service's bearer token. */
export const SpeechToken = str({ min: 1, max: 4096 });

/** A voice's id (`supertonic-F1`). */
export const VoiceId = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A language: the service's ISO 639-1 code ("en", "de"), a BCP 47 tag accepted too ("pt-BR"). */
export const Language = str({ min: 2, max: 20, pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$" });

/** The speech server's voices and languages, with its defaults. */
export const Voices = obj({
	voices: arr(obj({ id: str(), name: str() })),
	languages: arr(obj({ id: str(), name: str() })),
	defaultVoice: str(),
	defaultLanguage: str(),
});
export type Voices = Static<typeof Voices>;

/**
 * Why the speech server can't be used: it doesn't answer (`detail`: why), it refuses the token, it is no pi-speech, it
 * is too old (`detail`: its version), or its models aren't there yet (`detail`: the percent downloaded, "" while none
 * is).
 */
export const ServiceFailure = obj({ kind: oneOf("unreachable", "token", "other", "old", "models"), detail: str() });
export type ServiceFailure = Static<typeof ServiceFailure>;

/**
 * A person's voice: one of the speech server's, the speed, and the language it speaks. `engine` is always `ENGINE`: it is
 * from versions whose speech service had several, and dropping it would change what is stored.
 */
export const VoiceChoice = obj({
	engine: VoiceId,
	voice: VoiceId,
	speed: num({ min: 0.5, max: 2 }),
	language: opt(Language),
});
export type VoiceChoice = Static<typeof VoiceChoice>;

/** The `engine` of every `VoiceChoice`. */
export const ENGINE = "supertonic";

/**
 * What the speech server that ships with the plugin is doing: `supported` where the plugin has one for this machine;
 * `done` of `total` bytes while its models download; `problem` why it failed (it tries again by itself).
 */
export const OwnProgress = obj({
	supported: bool(),
	phase: oneOf("off", "starting", "downloading", "ready", "failed"),
	done: num(),
	total: num(),
	problem: union([str(), nul()]),
});
export type OwnProgress = Static<typeof OwnProgress>;

/**
 * What stands between a person and voice mode: nothing (`ready`); nobody set this machine up yet (`unasked`: the voices'
 * licence to accept, then the download); it starts, downloads (`percent` of `total` bytes) or failed (`problem`; it tries
 * again by itself); or an address elsewhere is needed, missing or not usable (`elsewhere`).
 */
export const Setup = obj({
	state: oneOf("ready", "unasked", "starting", "downloading", "failed", "elsewhere"),
	percent: num(),
	total: num(),
	problem: union([str(), nul()]),
});
export type Setup = Static<typeof Setup>;

/** Version 1 of `SpeechKind`: an address and a token. */
const SpeechKindV1 = voicePlugin.thing("speech", {
	version: 1,
	// Agents never make one: they disable it at a place only as Admin, people as Editor.
	placeAtLeast: { people: editor, agents: admin },
	state: { url: str(), tokenSet: bool() },
	methods: {
		/** Sets the service's address. */
		setUrl: method(obj({ url: SpeechUrl })),
		/** Replaces the token (kept in Secrets). */
		setToken: method(obj({ token: SpeechToken })),
		/**
		 * A single-use address (5 minutes) that takes the token as a POST's body from a shell on the server's machine
		 * (`curl --data-binary @-`), so the token never passes through a transcript or a tool call.
		 */
		tokenDrop: method(obj({}), obj({ path: str(), expiresAt: EpochMs })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["url", "tokenSet"], atLeast: viewer },
		manage: {
			label: messages.message("tickManage"),
			gives: ["read", "setUrl", "setToken", "tokenDrop"],
			atLeast: admin,
		},
	},
	seed: { name: "Speech service", input: {} },
});

/** Version 2: it may run on this machine. */
const SpeechKindV2 = SpeechKindV1.evolve((e) =>
	e
		.addState("own", bool())
		.addState("ownProgress", OwnProgress)
		.addMethod("setOwn", obj({ own: bool() }), nul())
		.changeTick("read", { gives: ["url", "tokenSet", "own", "ownProgress"] })
		.changeTick("manage", { gives: ["read", "setUrl", "setToken", "tokenDrop", "setOwn"] }),
);

/**
 * The speech service: one in Pi, in Global, always pi-speech; where it runs: on this machine (`own`: the plugin's own,
 * the default where it has one for the machine), or on another one at an address, with whether its token is set (the
 * token stays in Secrets). `asked`: somebody chose this machine (`setOwn`); only then it starts and
 * downloads its models: once a person accepted the voices' licence (`VoiceService`'s `setUp`).
 */
export const SpeechKind = SpeechKindV2.evolve((e) =>
	e.addState("asked", bool()).changeTick("read", { gives: ["url", "tokenSet", "own", "ownProgress", "asked"] }),
);

/** The speech service's id. */
export type SpeechId = IdOf<typeof SpeechKind>;

/** The speech service's id as a schema. */
export const SpeechId = str<SpeechId>({ min: 1, max: 100 });

/**
 * The switches of the agents' tools over the speech service, in the order Settings shows them: each the last part of its
 * tool's name (`pi_roam_voice_enhanced__speech__read`).
 */
export const SPEECH_SWITCHES = ["read", "configure", "drop"] as const;

/**
 * The speech service tools: which of the tools over the speech service a place's agents have, a switch per tool, one set
 * in Pi with every tool on. What they may do with the service stays the service's: its Read and Manage.
 */
export const SpeechToolsKind = voicePlugin.thing("tools", toolSwitches(SPEECH_SWITCHES, "Speech service tools"));

/** The address a speech service starts with: none until its admin sets one. */
export const NO_URL = "";

/**
 * The speech service as people use it (on the server): its voices (null while it isn't set up or can't be used:
 * `failure` says why) and its version, how far it is set up (`setup`) and `setUp`, `refresh` asking it again, and `roomUrl`, a single-use address of
 * a conversation's voice room for the calling person, who may send to the conversation's agent.
 */
export const VoiceService = voicePlugin.remote("service", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		/** Voice mode is offered: the service is set up, and nothing but a passing silence keeps it from being used. */
		configured: bool(),
		voices: union([Voices, nul()]),
		failure: union([ServiceFailure, nul()]),
		version: union([str(), nul()]),
		setup: Setup,
		/** Whether the caller may set it up: Manage on the speech service, an Admin of Global. */
		manage: bool(),
		/** How many bytes this machine's models take on the disk (0: none; 0 too for who may not manage it). */
		stored: num(),
	},
	methods: {
		refresh: method(),
		/**
		 * Accepts the voices' licence for this Pi (kept with who did and when) and has this machine's speech server
		 * download its models and start; again: tries what failed again. For whoever may manage the speech service.
		 */
		setUp: method(),
		/**
		 * Stops this machine's speech server, deletes its models and forgets the acceptance: voice mode here is as
		 * before its setup. Refused while it starts or downloads. For whoever may set it up.
		 */
		removeModels: method(),
		roomUrl: method(obj({ session: SessionId, conversation: ConversationKey }), obj({ url: str() })),
	},
});

/**
 * A person's voice mode in one conversation (on the session's worker): `on` is the caller's; while anyone's is on, the
 * conversation's prompt asks for short spoken answers, in `language` when it isn't English. Send (whoever may send to
 * the agent) switches it; it lasts while the person's page holds it.
 */
export const VoiceMode = voicePlugin.remote("mode", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { on: bool() },
	methods: { set: method(obj({ on: bool(), language: opt(Language) })) },
	ticks: {
		read: { gives: ["on"] },
		send: { gives: ["on", "set"] },
	},
});

/** The person's voice; null: the speech service's default. */
export const VoicePreference = voicePlugin.preference<VoiceChoice | null>("voice", {
	version: 1,
	schema: union([VoiceChoice, nul()]),
	default: null,
});

/** The shortest, longest and default pause (seconds of silence) that ends an utterance. */
export const MIN_PAUSE = 0.5;
export const MAX_PAUSE = 2;
export const DEFAULT_PAUSE = 0.8;

/** The person's pause before what they said is sent. */
export const PausePreference = voicePlugin.preference<number>("pause", {
	version: 1,
	schema: num({ min: MIN_PAUSE, max: MAX_PAUSE }),
	default: DEFAULT_PAUSE,
});

/**
 * One custom dictionary entry: the term's canonical spelling, the "heard as" spellings the recognizer may produce
 * (optional), and where it came from (manual by default; learned from a confirmed suggestion).
 */
export const DictionaryEntry = obj({
	term: str({ min: 1, max: DICTIONARY_WORD_MAX_LENGTH }),
	aliases: opt(arr(str({ min: 1, max: DICTIONARY_WORD_MAX_LENGTH }), { max: DICTIONARY_MAX_ALIASES })),
	source: opt(oneOf("manual", "learned")),
});
export type DictionaryEntry = Static<typeof DictionaryEntry>;

/**
 * The person's custom dictionary: applied deterministically before cleanup and sent with cleanup's prompt.
 * Version 2 adopts OpenWhispr's limits (words of at most 100 characters, at most 5,000); a version 1 value keeps
 * its entries that fit (longer aliases dropped, longer terms dropped), folded by dictionaryWordKey.
 */
export const DictionaryPreference = voicePlugin.preference<DictionaryEntry[]>("dictionary", {
	version: 2,
	schema: arr(DictionaryEntry, { max: DICTIONARY_MAX_WORDS }),
	default: [],
	migrate: (old) => {
		const raw = Array.isArray(old) ? old : [];
		const out: DictionaryEntry[] = [];
		const seen = new Set<string>();
		for (const item of raw) {
			if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
			const value = item as Record<string, unknown>;
			const term = typeof value.term === "string" ? value.term.trim() : "";
			if (term === "" || term.length > DICTIONARY_WORD_MAX_LENGTH) continue;
			const key = term.normalize("NFC").trim().toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			const aliases: string[] = [];
			const seenAliases = new Set<string>();
			if (Array.isArray(value.aliases)) {
				for (const alias of value.aliases) {
					if (typeof alias !== "string") continue;
					const text = alias.trim();
					if (text === "" || text.length > DICTIONARY_WORD_MAX_LENGTH) continue;
					const aliasKey = text.normalize("NFC").trim().toLowerCase();
					if (aliasKey === key || seenAliases.has(aliasKey)) continue;
					seenAliases.add(aliasKey);
					aliases.push(text);
					if (aliases.length >= DICTIONARY_MAX_ALIASES) break;
				}
			}
			out.push({
				term,
				...(aliases.length > 0 ? { aliases } : {}),
				...(value.source === "manual" || value.source === "learned" ? { source: value.source } : {}),
			});
			if (out.length >= DICTIONARY_MAX_WORDS) break;
		}
		return out;
	},
});

/** A cleanup model: a model provider's id (its thing's id) and a model's id there. */
export const CleanupModel = obj({ provider: str({ min: 1, max: 200 }), model: str({ min: 1, max: 200 }) });
export type CleanupModel = Static<typeof CleanupModel>;

/**
 * The person's cleanup settings: whether it runs, the model (null: the conversation's) and its thinking level
 * ("off": no reasoning, the default), and the system prompt.
 */
export const CleanupChoice = obj({
	enabled: bool(),
	model: union([CleanupModel, nul()]),
	thinking: ThinkingLevel,
	prompt: str({ min: 1, max: 16000 }),
});
export type CleanupChoice = Static<typeof CleanupChoice>;

/**
 * The person's transcription cleanup: on by default, the conversation's model, thinking off, the default prompt.
 * Version 2 adds `thinking`; a version 1 value keeps its settings with thinking off.
 */
export const CleanupPreference = voicePlugin.preference<CleanupChoice>("cleanup", {
	version: 2,
	schema: CleanupChoice,
	default: DEFAULT_CLEANUP_CHOICE,
	migrate: (old, from) => {
		if (from === 1 && typeof old === "object" && old !== null && !Array.isArray(old)) {
			const value = old as Record<string, unknown>;
			const model = value.model;
			const validModel =
				model === null ||
				(typeof model === "object" &&
					model !== null &&
					!Array.isArray(model) &&
					typeof (model as Record<string, unknown>).provider === "string" &&
					typeof (model as Record<string, unknown>).model === "string");
			return {
				enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_CLEANUP_CHOICE.enabled,
				model: validModel ? (model as CleanupModel | null) : null,
				thinking: "off",
				prompt:
					typeof value.prompt === "string" && value.prompt !== "" ? value.prompt : DEFAULT_CLEANUP_CHOICE.prompt,
			};
		}
		return DEFAULT_CLEANUP_CHOICE;
	},
});

/** One model provider's chat models, as the person's settings pick a cleanup model from. */
export const CleanupModelGroup = obj({
	provider: str(),
	name: str(),
	providerName: str(),
	models: arr(
		obj({
			model: str(),
			name: str(),
			reasoning: bool(),
			thinkingLevels: arr(ThinkingLevel),
		}),
	),
});
export type CleanupModelGroup = Static<typeof CleanupModelGroup>;

/**
 * The models offered for cleanup, served on the server for any signed-in person: every chat model the model providers
 * offer new sessions in Global (the Pi's providers), without credentials.
 */
export const VoiceModels = voicePlugin.remote("models", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { list: method(obj({}), arr(CleanupModelGroup)) },
});

/** What `VoiceCleanup.clean` takes: the transcript after the dictionary pass, the prompt and dictionary, and the model. */
export const CleanupArgs = obj({
	text: str({ min: 1, max: 20000 }),
	prompt: str({ min: 1, max: 16000 }),
	model: union([CleanupModel, nul()]),
	thinking: ThinkingLevel,
	dictionary: arr(DictionaryEntry, { max: DICTIONARY_MAX_WORDS }),
	agentName: opt(str({ max: 100 })),
	language: opt(Language),
});
export type CleanupArgs = Static<typeof CleanupArgs>;

/** What `VoiceCleanup.clean` answers: the text to send (cleaned, or the input unchanged on any failure). */
export const CleanupAnswer = obj({ text: str(), cleaned: bool() });
export type CleanupAnswer = Static<typeof CleanupAnswer>;

/**
 * Cleanup on a conversation's session worker, called by the page for each final transcript (Send: whoever may send to
 * the session's agent). The worker runs the session's models (the conversation's active one by default, or the chosen
 * one), validates the answer and falls back to the input on any error, invalid output or timeout.
 */
export const VoiceCleanup = voicePlugin.remote("cleanup", {
	version: 2,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { clean: method(CleanupArgs, CleanupAnswer) },
	ticks: { send: { gives: ["clean"] } },
});

/** `WS <ROOM_PATH>/<session>/<conversation>`: the person's voice room of a conversation (a single-use address). */
export const ROOM_PATH = voicePlugin.route("room");

/** `GET <SAMPLE_PATH>?voice&speed&language`: a short sample of a voice as audio/wav, for a signed-in person. */
export const SAMPLE_PATH = voicePlugin.route("sample");

/** `POST <LOG_PATH>` `{ client, events: [{ t, message }] }`: the page's voice diagnostics, into the server's log. */
export const LOG_PATH = voicePlugin.route("log");

/** `POST <TOKEN_PATH>/<nonce>`: the token drop's address (`SpeechKind.tokenDrop`), the token as the body. */
export const TOKEN_PATH = voicePlugin.route("token");

/** What a voice's sample says, by language (English for one without a sentence here). */
export const SAMPLE_TEXT: Readonly<Record<string, string>> = {
	de: "Hallo! So klinge ich, wenn ich dir meine Antworten vorlese.",
	en: "Hi. This is how I sound when I read my answers to you.",
};

/** The longest text one speech request synthesizes: the page sends a sentence or two at a time. */
export const MAX_SPEAK_TEXT = 2000;
