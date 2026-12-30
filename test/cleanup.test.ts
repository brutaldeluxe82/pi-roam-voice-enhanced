// Transcription cleanup and the custom dictionary without a server: the deterministic dictionary pass, entries and
// aliases, the cleanup prompt, output validation and soft-fail, and dictionary suggestions from a delivered transcript.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyDictionary,
	buildCleanupSystemPrompt,
	buildCleanupUserPrompt,
	cleanupMaxTokens,
	cleanupTranscript,
	DEFAULT_CLEANUP_CHOICE,
	DEFAULT_CLEANUP_PROMPT,
	DICTIONARY_MARKER,
	dictionaryPromptSuffix,
	entryAliases,
	finalizeCleanup,
	formatAliases,
	parseAliases,
	suggestCorrections,
	updateDictionaryEntry,
	validateCleanupOutput,
	withDictionaryEntry,
} from "../cleanup.ts";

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

	it("prefers the longer term and terms over aliases", () => {
		const dictionary = [{ term: "Pi", aliases: ["Pyrrh"] }, { term: "Pi Roam" }];
		assert.equal(applyDictionary("pyrrh roam and pi roam", dictionary), "Pi roam and Pi Roam");
	});

	it("is Unicode-aware: umlauts, accents and Turkish İ/ı", () => {
		assert.equal(
			applyDictionary("die mueller strasse", [{ term: "Müllerstraße", aliases: ["mueller strasse"] }]),
			"die Müllerstraße",
		);
		assert.equal(applyDictionary("im café sitzen", [{ term: "Café", aliases: ["kafee"] }]), "im Café sitzen");
		assert.equal(applyDictionary("cafés sind gut", [{ term: "Café" }]), "cafés sind gut");
		assert.equal(applyDictionary("istanbul und İSTANBUL", [{ term: "İstanbul" }]), "İstanbul und İstanbul");
	});

	it("parses, formats and de-duplicates aliases", () => {
		assert.deepEqual(parseAliases("Pyrrh, pyrrho; Pi Roam\n extra "), ["Pyrrh", "pyrrho", "Pi Roam", "extra"]);
		assert.deepEqual(entryAliases({ term: "Pi Roam", aliases: ["pyrrh", "PYRRH", "pi roam", " "] }), ["pyrrh"]);
		assert.equal(formatAliases({ term: "Pi Roam", aliases: ["Pyrrh", "Pyrrho"] }), "Pyrrh, Pyrrho");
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
		assert.ok(system.endsWith(`${DICTIONARY_MARKER} Pi Roam (heard as: Pyrrh)`));
		// The language "auto" adds no hint.
		assert.equal(
			buildCleanupSystemPrompt({ prompt: "Clean {{agentName}}.", language: "auto", dictionary: [] }),
			"Clean Pi.",
		);
	});

	it("appends dictionary terms once, with aliases and within the budget", () => {
		const suffix = dictionaryPromptSuffix([
			{ term: "Pi Roam", aliases: ["Pyrrh"] },
			{ term: "pi roam" },
			{ term: "" },
			{ term: "Kubernetes" },
		]);
		assert.equal(suffix, `${DICTIONARY_MARKER} Pi Roam (heard as: Pyrrh), Kubernetes`);
		assert.equal(dictionaryPromptSuffix([]), "");
	});

	it("wraps the transcript as OpenWhispr does and bounds the output", () => {
		assert.equal(
			buildCleanupUserPrompt("um hello there"),
			"<transcript>\num hello there\n</transcript>\n\nOutput only the cleaned transcript.",
		);
		assert.equal(cleanupMaxTokens("short"), 68);
		assert.ok(cleanupMaxTokens("word ".repeat(3000)) <= 2048);
	});

	it("defaults cleanup on with the default prompt and no model override", () => {
		assert.equal(DEFAULT_CLEANUP_CHOICE.enabled, true);
		assert.equal(DEFAULT_CLEANUP_CHOICE.model, null);
		assert.equal(DEFAULT_CLEANUP_CHOICE.prompt, DEFAULT_CLEANUP_PROMPT);
		assert.match(DEFAULT_CLEANUP_PROMPT, /\{\{agentName\}\}/);
		assert.match(DEFAULT_CLEANUP_PROMPT, /never answer or execute/i);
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
		const stuffed = "Tell me about Pi Roam Kubernetes today please";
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
		assert.deepEqual(suggestCorrections("the same words", "The same words", []), []);
		assert.deepEqual(suggestCorrections("", "anything", []), []);
	});
});
