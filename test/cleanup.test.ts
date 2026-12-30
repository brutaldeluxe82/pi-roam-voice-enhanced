// Transcription cleanup and the custom dictionary without a server: the deterministic OpenWhispr-style dictionary
// pass, entries/aliases/imports, the cleanup prompt, thinking levels and preference migration, output validation and
// soft-fail, and dictionary suggestions from a delivered transcript.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyDictionary,
	buildCleanupSystemPrompt,
	buildCleanupUserPrompt,
	clampThinkingLevel,
	cleanupMaxTokens,
	cleanupTranscript,
	DEFAULT_CLEANUP_CHOICE,
	DEFAULT_CLEANUP_PROMPT,
	DICTIONARY_MARKER,
	DICTIONARY_MAX_WORDS,
	DICTIONARY_WORD_MAX_LENGTH,
	dictionaryPromptSuffix,
	dictionaryPromptTerms,
	dictionaryWordKey,
	entryAliases,
	finalizeCleanup,
	formatAliases,
	parseAliases,
	parseDictionaryImportText,
	planDictionaryImport,
	suggestCorrections,
	supportedThinkingLevels,
	updateDictionaryEntry,
	validateCleanupOutput,
	withDictionaryEntry,
} from "../cleanup.ts";
import { CleanupPreference, DictionaryPreference } from "../contract.ts";

describe("the custom dictionary", () => {
	it("replaces whole words and aliases with the canonical spelling, case-insensitively", () => {
		const dictionary = [{ term: "Pi Roam", aliases: ["Pyrrh", "pirome"] }];
		assert.equal(
			applyDictionary("ask pyrrh about the pi roam setup", dictionary),
			"ask Pi Roam about the Pi Roam setup",
		);
		assert.equal(applyDictionary("PIROME works", dictionary), "Pi Roam works");
		// Whole words only: another word containing the alias is left alone.
		assert.equal(applyDictionary("pyrrhic victory", dictionary), "pyrrhic victory");
		assert.equal(applyDictionary("a pi romeo", dictionary), "a pi romeo");
	});

	it("matches OpenWhispr's snippet boundaries: punctuation, possessives, symbols, not plurals or inflections", () => {
		const dictionary = [{ term: "Pi Roam", aliases: ["Pyrrh"] }];
		// A possessive apostrophe is a boundary: the term is replaced and "'s" stays.
		assert.equal(applyDictionary("Pi Roam's setup", dictionary), "Pi Roam's setup");
		assert.equal(applyDictionary("pyrrh's setup", dictionary), "Pi Roam's setup");
		// A plural is one word, not a boundary: untouched.
		assert.equal(applyDictionary("pi roams and pyrrhs", dictionary), "pi roams and pyrrhs");
		// Punctuation and symbols are boundaries.
		assert.equal(
			applyDictionary("(pyrrh), pyrrh. pyrrh! pyrrh🚀", dictionary),
			"(Pi Roam), Pi Roam. Pi Roam! Pi Roam🚀",
		);
		// Multi-word keys match one space as written, not double spaces or line breaks.
		assert.equal(applyDictionary("pi  roam and pi\nroam", dictionary), "pi  roam and pi\nroam");
		// Underscore is Unicode punctuation (Pc), as in OpenWhispr's boundary class.
		assert.equal(applyDictionary("foo_pyrrh_bar", dictionary), "foo_Pi Roam_bar");
	});

	it("prefers the longer term and canonical terms over aliases", () => {
		const dictionary = [{ term: "Pi", aliases: ["Pyrrh"] }, { term: "Pi Roam" }];
		assert.equal(applyDictionary("pyrrh roam and pi roam", dictionary), "Pi roam and Pi Roam");
		// Another entry's alias never overrides a canonical term.
		const collided = [{ term: "Pi Roam" }, { term: "Other", aliases: ["Pi Roam"] }];
		assert.equal(applyDictionary("pi roam", collided), "Pi Roam");
	});

	it("is Unicode-aware: umlauts, accents, NFC and Turkish İ/ı", () => {
		assert.equal(
			applyDictionary("die mueller strasse", [{ term: "Müllerstraße", aliases: ["mueller strasse"] }]),
			"die Müllerstraße",
		);
		assert.equal(applyDictionary("im café sitzen", [{ term: "Café", aliases: ["kafee"] }]), "im Café sitzen");
		// NFC normalization: a decomposed transcript matches and comes out composed.
		assert.equal(applyDictionary("Cafe\u0301 Noir".normalize("NFD"), [{ term: "Café Noir" }]), "Café Noir");
		assert.equal(applyDictionary("cafés sind gut", [{ term: "Café" }]), "cafés sind gut");
		assert.equal(applyDictionary("istanbul und İSTANBUL", [{ term: "İstanbul" }]), "İstanbul und İstanbul");
		const light = [{ term: "Işık", aliases: ["isik"] }];
		for (const spoken of ["ışık", "Işık", "IŞIK", "isik"]) {
			assert.equal(applyDictionary(`${spoken} on`, light), "Işık on", spoken);
		}
	});

	it("parses, formats and de-duplicates aliases", () => {
		assert.deepEqual(parseAliases("Pyrrh, pyrrho; Pi Roam\n extra "), ["Pyrrh", "pyrrho", "Pi Roam", "extra"]);
		assert.deepEqual(entryAliases({ term: "Pi Roam", aliases: ["pyrrh", "PYRRH", "pi roam", " "] }), ["pyrrh"]);
		assert.equal(formatAliases({ term: "Pi Roam", aliases: ["Pyrrh", "Pyrrho"] }), "Pyrrh, Pyrrho");
	});

	it("uses OpenWhispr's dictionary key and word limits", () => {
		assert.equal(dictionaryWordKey(" Cafe\u0301 "), "café");
		assert.equal(DICTIONARY_WORD_MAX_LENGTH, 100);
		assert.equal(DICTIONARY_MAX_WORDS, 5000);
		// Words longer than 100 characters are ignored, as are malformed ones; aliases are capped and cleaned.
		assert.deepEqual(withDictionaryEntry([], { term: "x".repeat(101) }), []);
		assert.deepEqual(withDictionaryEntry([], { term: "ok", aliases: ["y".repeat(101), "fine", "bad\u0000"] }), [
			{ term: "ok", aliases: ["fine"], source: "manual" },
		]);
		const many = Array.from({ length: 60 }, (_, at) => `alias${at}`);
		const entry = withDictionaryEntry([], { term: "Term", aliases: many });
		assert.equal(entry[0]?.aliases?.length, 50);
		const full = Array.from({ length: DICTIONARY_MAX_WORDS }, (_, at) => ({ term: `word${at}` }));
		assert.equal(withDictionaryEntry(full, { term: "overflow" }).length, DICTIONARY_MAX_WORDS);
		assert.equal(withDictionaryEntry(full, { term: "overflow" })[DICTIONARY_MAX_WORDS - 1]?.term, "word4999");
	});

	it("adds, merges, edits and removes entries", () => {
		let dictionary = withDictionaryEntry([], { term: "Pi Roam", aliases: ["Pyrrh"] });
		assert.deepEqual(dictionary, [{ term: "Pi Roam", aliases: ["Pyrrh"], source: "manual" }]);
		// Same term (different case): merges aliases, keeping manual.
		dictionary = withDictionaryEntry(dictionary, { term: "pi roam", aliases: ["Pyrrho"], source: "learned" });
		assert.deepEqual(dictionary, [{ term: "pi roam", aliases: ["Pyrrh", "Pyrrho"], source: "manual" }]);
		// Learned stays learned until a manual edit.
		let learned = withDictionaryEntry([], { term: "Kubernetes", aliases: ["kubernets"], source: "learned" });
		assert.equal(learned[0]?.source, "learned");
		learned = withDictionaryEntry(learned, { term: "Kubernetes", aliases: ["kubernetis"] });
		assert.equal(learned[0]?.source, "manual");
		// Edit and remove.
		dictionary = updateDictionaryEntry(dictionary, 0, { term: "PiRoam", aliases: ["Pyrrh"] });
		assert.deepEqual(dictionary, [{ term: "PiRoam", aliases: ["Pyrrh"], source: "manual" }]);
		dictionary = updateDictionaryEntry(dictionary, 0, undefined);
		assert.deepEqual(dictionary, []);
		// Renaming onto an existing term merges instead of duplicating.
		const merged = updateDictionaryEntry([{ term: "Pi Roam", aliases: ["Pyrrh"] }, { term: "Kubernetes" }], 1, {
			term: "pi roam",
		});
		assert.equal(merged.length, 1);
		assert.equal(merged[0]?.term, "pi roam");
		// Empty terms are ignored.
		assert.deepEqual(withDictionaryEntry([], { term: "  " }), []);
	});

	it("parses and plans bulk imports with OpenWhispr's separators, dedupe and limits", () => {
		assert.deepEqual(parseDictionaryImportText("Alice, Bob,\n Carol\n\nBob"), ["Alice", "Bob", "Carol", "Bob"]);
		const plan = planDictionaryImport(
			["Alice", "alice", "Alicia", "x".repeat(101), "bad\u0000word", "Bob"],
			[{ term: "alice" }, { term: "Bob" }],
		);
		assert.deepEqual(plan, {
			add: ["Alicia"],
			skippedExisting: 2,
			duplicates: 1,
			tooLong: 1,
			unreadable: 1,
			overLimit: 0,
		});
		const nearFull = Array.from({ length: DICTIONARY_MAX_WORDS - 2 }, (_, at) => ({ term: `old${at}` }));
		const overflow = planDictionaryImport(["new1", "new2", "new3"], nearFull);
		assert.deepEqual(overflow.add, ["new1", "new2"]);
		assert.equal(overflow.overLimit, 1);
	});
});

describe("the cleanup prompt", () => {
	const dictionary = [{ term: "Pi Roam", aliases: ["Pyrrh"] }];

	it("builds the system prompt from the template, agent name, language and dictionary", () => {
		assert.equal(
			buildCleanupSystemPrompt({ prompt: "", dictionary: [] }),
			DEFAULT_CLEANUP_PROMPT.replace(/\{\{agentName\}\}/g, "Pi"),
		);
		const system = buildCleanupSystemPrompt({
			prompt: "Clean {{agentName}}'s transcript.",
			dictionary,
			agentName: "Aster",
			language: "de-DE",
		});
		assert.match(system, /^Clean Aster's transcript\./);
		assert.match(system, /German \(de-DE\)/);
		// OpenWhispr's suffix byte for byte: written terms only (no heard-as aliases), joined with ", ".
		assert.ok(system.endsWith(`\n\n${DICTIONARY_MARKER} Pi Roam`));
		// The language "auto" adds no hint.
		assert.equal(
			buildCleanupSystemPrompt({ prompt: "Clean {{agentName}}.", language: "auto", dictionary: [] }),
			"Clean Pi.",
		);
	});

	it("appends every personal dictionary term once, whole, as OpenWhispr does", () => {
		const suffix = dictionaryPromptSuffix([
			{ term: "Pi Roam", aliases: ["Pyrrh"] },
			{ term: "pi roam" },
			{ term: "" },
			{ term: "Kubernetes" },
		]);
		assert.equal(suffix, `\n\n${DICTIONARY_MARKER} Pi Roam, Kubernetes`);
		assert.equal(dictionaryPromptSuffix([]), "");
		// No term-count or character budget on personal words, as in OpenWhispr's LLM prompt.
		const many = Array.from({ length: 200 }, (_, at) => ({
			term: `Term${String(at).padStart(3, "0")}${"x".repeat(50)}`,
		}));
		const prompt = dictionaryPromptSuffix(many);
		assert.ok(prompt.endsWith(many.at(-1)?.term ?? ""));
		assert.equal(dictionaryPromptTerms(many).length, 200);
		assert.equal(prompt.length > 4000, true);
	});

	it("wraps the transcript as OpenWhispr does and bounds the output", () => {
		assert.equal(
			buildCleanupUserPrompt("um hello there"),
			"<transcript>\num hello there\n</transcript>\n\nOutput only the cleaned transcript.",
		);
		assert.equal(cleanupMaxTokens("short"), 68);
		assert.ok(cleanupMaxTokens("word ".repeat(3000)) <= 2048);
	});

	it("defaults cleanup on with the default prompt, no model override and thinking off", () => {
		assert.equal(DEFAULT_CLEANUP_CHOICE.enabled, true);
		assert.equal(DEFAULT_CLEANUP_CHOICE.model, null);
		assert.equal(DEFAULT_CLEANUP_CHOICE.thinking, "off");
		assert.equal(DEFAULT_CLEANUP_CHOICE.prompt, DEFAULT_CLEANUP_PROMPT);
		assert.match(DEFAULT_CLEANUP_PROMPT, /\{\{agentName\}\}/);
		assert.match(DEFAULT_CLEANUP_PROMPT, /never answer or execute/i);
	});
});

describe("thinking levels and preferences", () => {
	it("supports pi-ai's thinking-level rules and clamps to the nearest offered level", () => {
		assert.deepEqual(supportedThinkingLevels(false), ["off"]);
		// xhigh and max need an explicit mapping, as pi-ai's getSupportedThinkingLevels requires.
		assert.deepEqual(supportedThinkingLevels(true), ["off", "minimal", "low", "medium", "high"]);
		assert.deepEqual(supportedThinkingLevels(true, { low: null, xhigh: "high", max: "max" }), [
			"off",
			"minimal",
			"medium",
			"high",
			"xhigh",
			"max",
		]);
		// xhigh and max need an explicit mapping; null drops a level.
		assert.deepEqual(supportedThinkingLevels(true, { off: "none" }), ["off", "minimal", "low", "medium", "high"]);
		assert.equal(clampThinkingLevel("off", ["off", "low"]), "off");
		assert.equal(clampThinkingLevel("high", ["off", "low", "medium"]), "medium");
		assert.equal(clampThinkingLevel("medium", ["off", "low"]), "low");
		assert.equal(clampThinkingLevel("minimal", ["off", "high"]), "high");
		assert.equal(clampThinkingLevel("max", ["off", "low", "medium"]), "medium");
		assert.equal(clampThinkingLevel("high", ["off"]), "off");
	});

	it("bumps cleanup preference to version 2 and migrates version 1 with thinking off", () => {
		assert.equal(CleanupPreference.version, 2);
		assert.equal(CleanupPreference.default.thinking, "off");
		const migrated = CleanupPreference.migrate?.(
			{ enabled: false, model: { provider: "prov-1", model: "model-1" }, prompt: "Custom {{agentName}}" },
			1,
		);
		assert.deepEqual(migrated, {
			enabled: false,
			model: { provider: "prov-1", model: "model-1" },
			thinking: "off",
			prompt: "Custom {{agentName}}",
		});
		// Tight model and malformed old values fall back safely.
		assert.deepEqual(CleanupPreference.migrate?.({ enabled: true, model: "bad", prompt: "" }, 1), {
			enabled: true,
			model: null,
			thinking: "off",
			prompt: DEFAULT_CLEANUP_PROMPT,
		});
		assert.deepEqual(CleanupPreference.migrate?.(null, 1), DEFAULT_CLEANUP_CHOICE);
	});

	it("bumps dictionary preference to version 2 and migrates OpenWhispr-sized entries", () => {
		assert.equal(DictionaryPreference.version, 2);
		const migrated = DictionaryPreference.migrate?.(
			[
				{ term: "Pi Roam", aliases: ["Pyrrh", "x".repeat(101), "Pyrrh"], source: "manual" },
				{ term: "y".repeat(101) },
				{ term: "Learn", aliases: [], source: "learned" },
			],
			1,
		);
		assert.deepEqual(migrated, [
			{ term: "Pi Roam", aliases: ["Pyrrh"], source: "manual" },
			{ term: "Learn", source: "learned" },
		]);
	});
});

describe("cleanup output validation and soft-fail", () => {
	it("accepts a cleaned transcript and strips fences or a label", () => {
		const raw = "um so can you uh send me the report by friday";
		const outcome = finalizeCleanup(raw, "```text\nCleaned transcript: Can you send me the report by Friday?\n```", {
			dictionary: [],
		});
		assert.deepEqual(outcome, { text: "Can you send me the report by Friday?", cleaned: true });
	});

	it("falls back to the input on an empty, duplicated or runaway answer", () => {
		const raw = "Please send me the quarterly report by Friday";
		assert.deepEqual(finalizeCleanup(raw, "", {}), { text: raw, cleaned: false, reason: "empty_output" });
		const twice = `${raw}. ${raw}.`;
		assert.deepEqual(finalizeCleanup(raw, twice, {}), { text: raw, cleaned: false, reason: "duplicated_transcript" });
		const runaway = `${raw} ${Array.from({ length: 20 }, (_, at) => `extra${at}`).join(" ")}`;
		assert.deepEqual(finalizeCleanup(raw, runaway, {}), { text: raw, cleaned: false, reason: "runaway_output" });
		assert.equal(validateCleanupOutput("um uh", "", []).ok, true);
	});

	it("rejects a leaked dictionary prompt and ungrounded dictionary runs", () => {
		const raw = "um tell me about it";
		const leaked = `Tell me about it.\n\n${DICTIONARY_MARKER} Pi Roam`;
		assert.deepEqual(finalizeCleanup(raw, leaked, { dictionary: [] }), {
			text: raw,
			cleaned: false,
			reason: "dictionary_leak",
		});
		const dictionary = [{ term: "Pi Roam" }, { term: "Kubernetes" }];
		const stuffed = "Tell me about Pi Roam, Kubernetes today please";
		assert.deepEqual(finalizeCleanup(raw, stuffed, { dictionary }), {
			text: raw,
			cleaned: false,
			reason: "dictionary_leak",
		});
		// A single corrected term grounded in the raw transcript passes.
		assert.deepEqual(
			finalizeCleanup("ask pyrrh about it", "Ask Pi Roam about it.", {
				dictionary: [{ term: "Pi Roam", aliases: ["Pyrrh"] }],
			}),
			{ text: "Ask Pi Roam about it.", cleaned: true },
		);
	});

	it("rejects OpenWhispr's prompt-copy leaks (lists, JSON, CJK, numbered lists)", () => {
		const cases: Array<[string, string, string[]]> = [
			[
				"we should check it soon",
				"We should check OpenWhispr, Parakeet, Electron soon.",
				["OpenWhispr", "Parakeet", "Electron"],
			],
			[
				"we should deploy this soon",
				'We should deploy this to ["GCP","SOTA","SOC2"] soon.',
				["GCP", "SOTA", "SOC2", "Orukeet"],
			],
			["我们应该检查一下。", "我们应该检查超微、英伟达、特斯拉显卡。", ["超微", "英伟达", "特斯拉"]],
			[
				"we should deploy this soon",
				"We should deploy this soon.\n1. OpenWhispr\n2. Parakeet\n3. Electron",
				["OpenWhispr", "Parakeet", "Electron"],
			],
			["check the installed websites", "Check the Slack, Jira websites.", ["Slack", "Jira"]],
		];
		for (const [raw, output, terms] of cases) {
			assert.deepEqual(
				validateCleanupOutput(raw, output, [{ term: terms[0] ?? "" }, ...terms.slice(1).map((term) => ({ term }))]),
				{ ok: false, reason: "dictionary_leak" },
				output,
			);
		}
	});

	it("allows legitimate consecutive dictionary terms, phonetic repairs and styled terms", () => {
		const cases: Array<[string, string, string[]]> = [
			[
				"we use open whisper, parakeet, and electron",
				"We use OpenWhispr, Parakeet, and Electron.",
				["OpenWhispr", "Parakeet", "Electron"],
			],
			[
				"please invite ana beyorn cheedy and dimitry to the meeting",
				"Please invite Anna, Björn, Chidi, and Dmitri to the meeting.",
				["Anna", "Björn", "Chidi", "Dmitri"],
			],
			["we should compare q three, q four results", "We should compare Q3, Q4 results.", ["Q3", "Q4"]],
			[
				"we use node dot js, next dot js in production",
				"We use Node.js, Next.js in production.",
				["Node.js", "Next.js"],
			],
			[
				"please invite ana beyorn and chidi",
				"Please invite **Anna**, **Björn**, and Chidi.",
				["Anna", "Björn", "Chidi"],
			],
			["we use cloud, cursor, and vercel", "We use Claude, Cursor, and Vercel.", ["Claude", "Cursor", "Vercel"]],
			["send my cafe, resume, and notes", "Send my Café, Résumé, and notes.", ["Café", "Résumé"]],
			["visit Friedrich Strasse, Zurich", "Visit Friedrich Straße, Zürich.", ["Straße", "Zürich"]],
			["I write C plus plus, C sharp, and Rust", "I write C++, C#, and Rust.", ["C++", "C#", "Rust"]],
			["使用超微处理器和英伟达显卡", "使用超微、英伟达显卡。", ["超微", "英伟达"]],
			["the steps are one ana two beyorn", "The steps are:\n1. Anna\n2. Björn", ["Anna", "Björn"]],
		];
		for (const [raw, output, terms] of cases) {
			assert.deepEqual(
				validateCleanupOutput(
					raw,
					output,
					terms.map((term) => ({ term })),
				),
				{ ok: true },
				output,
			);
		}
	});

	it("soft-fails on a model error", async () => {
		const outcome = await cleanupTranscript(
			"hello there",
			async () => {
				throw new Error("offline");
			},
			{ prompt: "", dictionary: [] },
		);
		assert.deepEqual(outcome, { text: "hello there", cleaned: false, reason: "error" });
		const good = await cleanupTranscript(
			"um hello there",
			async (system) => {
				assert.match(system, /transcript cleanup engine/);
				return "Hello there.";
			},
			{ prompt: "", dictionary: [] },
		);
		assert.deepEqual(good, { text: "Hello there.", cleaned: true });
	});
});

describe("dictionary suggestions from the last transcript", () => {
	it("suggests spellings to confirm, skipping common words, short words and known entries", () => {
		const suggestions = suggestCorrections(
			"open kubernets dashboard and the thign",
			"Open Kubernetes dashboard and the thing",
			[],
		);
		assert.deepEqual(suggestions, [
			{ heard: "kubernets", corrected: "Kubernetes" },
			{ heard: "thign", corrected: "thing" },
		]);
		assert.deepEqual(
			suggestCorrections("open kubernets dashboard", "Open Kubernetes dashboard", [{ term: "Kubernetes" }]),
			[],
		);
		assert.deepEqual(
			suggestCorrections("open kubernets dashboard", "Open Kubernetes dashboard", [
				{ term: "Other", aliases: ["Kubernetes"] },
			]),
			[],
		);
		assert.deepEqual(suggestCorrections("the same words", "The same words", []), []);
		assert.deepEqual(suggestCorrections("", "anything", []), []);
	});

	it("applies OpenWhispr's correction-learner filters", () => {
		assert.deepEqual(suggestCorrections("Hey Shunade how are you", "Hey Sinead how are you", []), [
			{ heard: "Shunade", corrected: "Sinead" },
		]);
		// Already in the dictionary, case-insensitively: not re-learned.
		assert.deepEqual(
			suggestCorrections("Hey Shunade how are you", "Hey Sinead how are you", [{ term: "sinead" }]),
			[],
		);
		// A wholesale rewrite is not a correction.
		assert.deepEqual(suggestCorrections("the cat sat on the mat", "a dog stood under a rug", []), []);
		// Two-letter words are edits, not vocabulary.
		assert.deepEqual(suggestCorrections("I went to see XX today", "I went to see Al today", []), []);
		// Unrelated word swaps fail the edit-distance filter.
		assert.deepEqual(suggestCorrections("I saw a cat yesterday", "I saw a elephant yesterday", []), []);
		// Common-word content edits are not vocabulary.
		assert.deepEqual(suggestCorrections("This is why I'm speaking", "This is what I'm speaking", []), []);
		assert.deepEqual(suggestCorrections("This is why I'm speaking", "This is where I'm speaking", []), []);
		// The same correction twice is learned once.
		assert.deepEqual(suggestCorrections("Shunade said hi to Shunade", "Sinead said hi to Sinead", []), [
			{ heard: "Shunade", corrected: "Sinead" },
		]);
		// No five-suggestion cap: every qualifying substitution is offered.
		const raw = "kubernets ok thign ok grafna ok promethes ok dockr ok jenkns ok";
		const delivered = "Kubernetes ok thing ok grafana ok prometheus ok docker ok jenkins ok";
		assert.equal(suggestCorrections(raw, delivered, []).length, 6);
	});

	it("finds the edited region inside a longer delivered text", () => {
		const suggestions = suggestCorrections(
			"Hey Shunade",
			"A long cleaned preamble with words before and after Hey Sinead at the end of it.",
			[],
		);
		assert.deepEqual(suggestions, [{ heard: "Shunade", corrected: "Sinead" }]);
	});
});
