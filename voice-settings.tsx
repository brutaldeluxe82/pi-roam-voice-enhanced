// The Voice section of the person's own settings (`?modal=pi.chrome.me/voice`): how voice mode sounds and listens to
// them, in every conversation and on every browser (preferences): the voice (a sheet; a
// tap picks one and plays it), the language it speaks, the speed, and the pause before what they said is sent. A pick is saved at once; the speed and the language play the voice again.

import { Stack, Text } from "@earendil-works/elanor-react";
import {
	ActionRow,
	CheckIcon,
	ChoiceRow,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useState } from "react";
import { languagesOf, PAUSES, resolved, SPEEDS } from "./choice.ts";
import {
	CLEANUP_THINKING_LEVELS,
	type CleanupThinking,
	clampThinkingLevel,
	DEFAULT_CLEANUP_PROMPT,
	DICTIONARY_WORD_MAX_LENGTH,
	formatAliases,
	parseAliases,
	parseDictionaryImportText,
	planDictionaryImport,
	suggestCorrections,
	updateDictionaryEntry,
	withDictionaryEntry,
} from "./cleanup.ts";
import {
	type CleanupChoice,
	type CleanupModelGroup,
	CleanupPreference,
	type DictionaryEntry,
	DictionaryPreference,
	ENGINE,
	PausePreference,
	type VoiceChoice,
	VoiceModels,
	VoicePreference,
	VoiceService,
	type Voices,
} from "./contract.ts";
import { lastTranscript } from "./last-transcript.ts";
import { messages } from "./messages.ts";
import { playSample, stopSample } from "./page-fetch.ts";
import { useFailureText } from "./speech-failure.tsx";

/** What the section reads of the speech service. */
const SERVICE_READ = ["configured", "voices", "failure"] as const;

/** The service's one object. */
const NO_PARAMS = {};

/** The voices sheet. */
const VOICES = "pi-roam-voice-enhanced.voices";

/** The Voice section: the speech service's state, then the person's choices. */
export function VoiceSection() {
	const { t } = useMessages(messages);
	const failureText = useFailureText();
	const service = useHeld(VoiceService, NO_PARAMS, SERVICE_READ);
	if (service.kind === "loading") return null;
	if (service.kind !== "ready") return <ErrorLine text={service.kind === "failed" ? service.error : service.why} />;
	const { configured, voices, failure } = service.held.data;
	const why = failureText(failure);
	return (
		<Stack data-voice-section="" gap="medium">
			<Text>{t("sectionHint")}</Text>
			{!configured && failure === null ? <Text data-voice-unconfigured="">{t("notConfigured")}</Text> : null}
			{why === undefined ? null : <ErrorLine text={why} />}
			<Choices voices={voices} />
			<Text>{t("howTo")}</Text>
			<CleanupSettings />
		</Stack>
	);
}

/** The person's choices against `voices` (null: unknown; the rows show what is stored). */
function Choices({ voices }: { readonly voices: Voices | null }) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const [choice, setChoice] = usePreference(VoicePreference);
	const [pause, setPause] = usePreference(PausePreference);
	const action = useAction();
	const { voice, language, speed } = resolved(voices, choice);
	const languages = languagesOf(voices);
	const voiceName = voices?.voices.find((option) => option.id === voice)?.name;
	/** Saves `next` (the service's default: null) and plays it when asked. */
	const save = (next: VoiceChoice | null, play: boolean) => {
		void action.overlap((ctx) => setChoice(next, ctx));
		if (play) playSample(resolved(voices, next));
	};
	/** The current choice with `change`, as stored. */
	const changed = (change: Partial<VoiceChoice>): VoiceChoice => {
		return { engine: ENGINE, ...resolved(voices, choice), ...change };
	};
	return (
		<>
			<RowList data={{ "data-voice-choices": "" }}>
				<ValueRow
					data={{ "data-voice-voice": voice }}
					label={t("voice")}
					onChoose={voices === null ? undefined : () => sheet.open(VOICES)}
					value={voiceName ?? (choice === null ? t("serviceDefault") : choice.voice)}
				/>
				{languages.length > 0 && language !== undefined ? (
					<PickRow
						data={{ "data-voice-language": language }}
						label={t("language")}
						onPick={(next) => save(changed({ language: next }), true)}
						options={languages.map((option) => ({ value: option.id, label: option.name }))}
						value={language}
					/>
				) : null}
				<PickRow
					data={{ "data-voice-speed": String(speed) }}
					label={t("speed")}
					onPick={voices === null ? undefined : (next) => save(changed({ speed: Number(next) }), true)}
					options={speedOptions(speed).map((value) => ({
						value: String(value),
						label: t("times", String(value)),
					}))}
					value={String(speed)}
				/>
				<PickRow
					data={{ "data-voice-pause": String(pause) }}
					description={t("pauseHint")}
					label={t("pause")}
					onPick={(next) => void action.overlap((ctx) => setPause(Number(next), ctx))}
					options={pauseOptions(pause).map((value) => ({
						value: String(value),
						label: t("seconds", value.toFixed(1)),
					}))}
					value={String(pause)}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			{voices !== null && sheet.isOpen(VOICES) ? (
				<SheetFrame
					onClose={() => {
						stopSample();
						sheet.close();
					}}
					title={t("voice")}
				>
					<Text>{t("tapToHear")}</Text>
					<RowList>
						<ChoiceRow
							current={choice === null}
							data={{ "data-voice-row": "" }}
							end={choice === null ? <CheckIcon /> : null}
							Icon={undefined}
							name={t("serviceDefault")}
							onChoose={() => save(null, true)}
						/>
					</RowList>
					<RowList>
						{voices.voices.map((each) => {
							const chosen = choice !== null && each.id === voice;
							return (
								<ChoiceRow
									current={chosen}
									data={{ "data-voice-row": each.id }}
									end={chosen ? <CheckIcon /> : null}
									Icon={undefined}
									key={each.id}
									name={each.name}
									onChoose={() => save(changed({ voice: each.id }), true)}
								/>
							);
						})}
					</RowList>
				</SheetFrame>
			) : null}
		</>
	);
}

/** The speeds offered, with the stored one among them. */
function speedOptions(speed: number): number[] {
	return [...new Set([...SPEEDS, speed])].sort((a, b) => a - b);
}

/** The pauses offered, with the stored one among them. */
function pauseOptions(pause: number): number[] {
	return [...new Set([...PAUSES, pause])].sort((a, b) => a - b);
}

/** The sheets of the cleanup settings. */
const MODEL_SHEET = "pi-roam-voice-enhanced.cleanup-model";
const PROMPT_SHEET = "pi-roam-voice-enhanced.cleanup-prompt";
const ENTRY_SHEET = "pi-roam-voice-enhanced.dictionary-entry";
const IMPORT_SHEET = "pi-roam-voice-enhanced.dictionary-import";

/** Nothing of the models remote's state is shown (its list is a method). */
const NO_MODELS_READ = [] as const;

/**
 * Transcription cleanup and the custom dictionary: whether each final transcript goes through a model (the
 * conversation's own by default, or one picked here), the prompt it runs with (editable; resettable to OpenWhispr's
 * adapted default), and the person's words (term + heard-as aliases) with suggestions learned from the last
 * transcript, each added only once confirmed.
 */
function CleanupSettings() {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const action = useAction();
	const [cleanup, setCleanup] = usePreference(CleanupPreference);
	const [dictionary, setDictionary] = usePreference(DictionaryPreference);
	const modelsHold = useHeld(VoiceModels, NO_PARAMS, NO_MODELS_READ);
	const modelsHeld = modelsHold.kind === "ready" ? modelsHold.held : undefined;
	const listAction = useAction(modelsHeld);
	const [models, setModels] = useState<CleanupModelGroup[] | undefined>(undefined);
	const [loadError, setLoadError] = useState<string | undefined>(undefined);
	const [loaded, setLoaded] = useState(false);
	const [promptDraft, setPromptDraft] = useState("");
	const [editing, setEditing] = useState<
		{ readonly at: number | undefined; readonly term: string; readonly aliases: string } | undefined
	>(undefined);
	const [importText, setImportText] = useState("");
	const [lastLearned, setLastLearned] = useState<
		{ readonly term: string; readonly previous: readonly DictionaryEntry[] } | undefined
	>(undefined);

	useEffect(() => {
		if (modelsHeld === undefined || loaded) return;
		setLoaded(true);
		void listAction
			.run((ctx) => modelsHeld.plain.list({}, ctx))
			.then((result) => {
				if (result.kind === "done") setModels(result.value);
				else if (result.kind === "failed") setLoadError(result.error);
			});
	}, [modelsHeld, loaded, listAction]);

	const saveCleanup = (next: CleanupChoice) => {
		void action.overlap((ctx) => setCleanup(next, ctx));
	};
	const writeDictionary = (next: readonly DictionaryEntry[]) => {
		void action.overlap((ctx) => setDictionary([...next], ctx));
	};
	const saveDictionary = (next: readonly DictionaryEntry[]) => {
		setLastLearned(undefined);
		writeDictionary(next);
	};
	const importPlan = planDictionaryImport(parseDictionaryImportText(importText), dictionary);
	const termDraft = editing?.term.trim() ?? "";
	const aliasDraft = editing === undefined ? [] : parseAliases(editing.aliases);
	const draftTooLong =
		termDraft.length > DICTIONARY_WORD_MAX_LENGTH ||
		aliasDraft.some((alias) => alias.length > DICTIONARY_WORD_MAX_LENGTH);
	const chosenGroup =
		cleanup.model === null ? undefined : models?.find((one) => one.provider === cleanup.model?.provider);
	const chosenModel =
		cleanup.model === null ? undefined : chosenGroup?.models.find((one) => one.model === cleanup.model?.model);
	const modelValue =
		cleanup.model === null
			? t("cleanupSameModel")
			: chosenModel === undefined
				? `${cleanup.model.provider}/${cleanup.model.model}`
				: `${chosenGroup?.providerName ?? cleanup.model.provider} · ${chosenModel.name}`;
	const thinkingLevels =
		cleanup.model === null
			? [...CLEANUP_THINKING_LEVELS]
			: chosenModel === undefined
				? [...CLEANUP_THINKING_LEVELS]
				: chosenModel.thinkingLevels.length > 0
					? [...chosenModel.thinkingLevels]
					: chosenModel.reasoning
						? [...CLEANUP_THINKING_LEVELS]
						: (["off"] as CleanupThinking[]);
	const thinkingOffered = thinkingLevels.length > 1;
	const thinkingShown = clampThinkingLevel(cleanup.thinking, thinkingLevels);
	const thinkingKnownUnsupported = cleanup.model !== null && chosenModel !== undefined && !thinkingOffered;
	const last = lastTranscript();
	const suggestions = last === undefined ? [] : suggestCorrections(last.raw, last.final, dictionary);
	return (
		<Stack data-cleanup-settings="" gap="medium">
			<Text>{t("cleanupHint")}</Text>
			<RowList data={{ "data-cleanup-rows": "" }}>
				<SwitchRow
					checked={cleanup.enabled}
					data={{ "data-cleanup-enabled": cleanup.enabled ? "on" : "off" }}
					description={t("cleanupEnabledHint")}
					disabled={action.pending}
					label={t("cleanupEnabled")}
					onChange={(enabled) => saveCleanup({ ...cleanup, enabled })}
				/>
				<ValueRow
					data={{
						"data-cleanup-model":
							cleanup.model === null ? "same" : `${cleanup.model.provider}/${cleanup.model.model}`,
					}}
					description={t("cleanupModelHint")}
					label={t("cleanupModel")}
					onChoose={() => sheet.open(MODEL_SHEET)}
					value={modelValue}
				/>
				{thinkingKnownUnsupported ? (
					<RowNote data={{ "data-cleanup-thinking-unsupported": "" }}>{t("cleanupThinkingUnsupported")}</RowNote>
				) : cleanup.model !== null && models === undefined ? null : (
					<PickRow
						data={{ "data-cleanup-thinking": thinkingShown }}
						description={t("cleanupThinkingHint")}
						label={t("cleanupThinking")}
						onPick={(next) => {
							const thinking = CLEANUP_THINKING_LEVELS.find((level) => level === next) ?? "off";
							saveCleanup({ ...cleanup, thinking });
						}}
						options={thinkingLevels.map((level) => ({ value: level, label: t("thinkingLevel", level) }))}
						value={thinkingShown}
					/>
				)}
				<ValueRow
					data={{ "data-cleanup-prompt": "" }}
					description={t("cleanupPromptHint")}
					label={t("cleanupPrompt")}
					onChoose={() => {
						setPromptDraft(cleanup.prompt);
						sheet.open(PROMPT_SHEET);
					}}
					value={cleanup.prompt === DEFAULT_CLEANUP_PROMPT ? t("cleanupDefault") : t("cleanupCustom")}
				/>
			</RowList>
			<ErrorLine text={action.error ?? loadError} />
			<RowHeading>{t("dictionaryTitle")}</RowHeading>
			<RowNote>{t("dictionaryHint")}</RowNote>
			<RowList data={{ "data-dictionary-rows": "" }}>
				{dictionary.length === 0 ? (
					<RowNote data={{ "data-dictionary-empty": "" }}>{t("dictionaryEmpty")}</RowNote>
				) : (
					dictionary.map((entry, at) => (
						<ValueRow
							data={{ "data-dictionary-entry": entry.term }}
							key={`${entry.term}#${at}`}
							label={entry.term}
							onChoose={() => {
								setEditing({ at, term: entry.term, aliases: formatAliases(entry) });
								sheet.open(ENTRY_SHEET);
							}}
							value={
								entry.aliases !== undefined && entry.aliases.length > 0
									? entry.aliases.join(", ")
									: t("dictionaryNoAliases")
							}
						/>
					))
				)}
				<ActionRow
					data={{ "data-dictionary-add": "" }}
					label={t("dictionaryAdd")}
					onChoose={() => {
						setEditing({ at: undefined, term: "", aliases: "" });
						sheet.open(ENTRY_SHEET);
					}}
				/>
				<ActionRow
					data={{ "data-dictionary-import": "" }}
					label={t("dictionaryImport")}
					onChoose={() => {
						setImportText("");
						sheet.open(IMPORT_SHEET);
					}}
				/>
				{lastLearned === undefined ? null : (
					<ActionRow
						data={{ "data-dictionary-undo-learn": lastLearned.term }}
						label={t("dictionaryUndoLearn", lastLearned.term)}
						onChoose={() => {
							const previous = lastLearned.previous;
							setLastLearned(undefined);
							writeDictionary(previous);
						}}
					/>
				)}
			</RowList>
			{suggestions.length === 0 ? null : (
				<>
					<RowHeading>{t("dictionaryLearnTitle")}</RowHeading>
					<RowNote>{t("dictionaryLearnHint")}</RowNote>
					<RowList data={{ "data-dictionary-suggestions": "" }}>
						{suggestions.map((one) => (
							<ActionRow
								data={{ "data-dictionary-suggestion": `${one.corrected}<-${one.heard}` }}
								key={`${one.corrected}#${one.heard}`}
								label={t("dictionaryLearn", one.corrected, one.heard)}
								onChoose={() =>
									saveDictionary(
										withDictionaryEntry(dictionary, {
											term: one.corrected,
											aliases: [one.heard],
											source: "learned",
										}),
									)
								}
							/>
						))}
					</RowList>
				</>
			)}
			{sheet.isOpen(MODEL_SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("cleanupModel")}>
					<RowList>
						<ChoiceRow
							current={cleanup.model === null}
							data={{ "data-cleanup-model-row": "same" }}
							end={cleanup.model === null ? <CheckIcon /> : null}
							Icon={undefined}
							name={t("cleanupSameModel")}
							onChoose={() => {
								saveCleanup({ ...cleanup, model: null });
								sheet.close();
							}}
						/>
					</RowList>
					{models === undefined ? (
						<RowNote>{t("cleanupModelsLoading")}</RowNote>
					) : models.length === 0 ? (
						<RowNote>{t("cleanupModelsNone")}</RowNote>
					) : (
						models.map((group) => (
							<div key={group.provider}>
								<RowHeading>{group.providerName}</RowHeading>
								<RowList>
									{group.models.map((one) => {
										const current =
											cleanup.model !== null &&
											cleanup.model.provider === group.provider &&
											cleanup.model.model === one.model;
										return (
											<ChoiceRow
												current={current}
												data={{ "data-cleanup-model-row": `${group.provider}/${one.model}` }}
												end={current ? <CheckIcon /> : null}
												Icon={undefined}
												key={one.model}
												name={one.name}
												onChoose={() => {
													saveCleanup({
														...cleanup,
														model: { provider: group.provider, model: one.model },
													});
													sheet.close();
												}}
											/>
										);
									})}
								</RowList>
							</div>
						))
					)}
				</SheetFrame>
			) : null}
			{sheet.isOpen(PROMPT_SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("cleanupPrompt")}>
					<Text>{t("cleanupPromptHint")}</Text>
					<textarea
						aria-label={t("cleanupPrompt")}
						data-cleanup-prompt-editor=""
						onChange={(event) => setPromptDraft(event.target.value)}
						rows={16}
						style={{
							width: "100%",
							boxSizing: "border-box",
							fontFamily: "inherit",
							fontSize: "0.9em",
							lineHeight: 1.45,
							padding: "0.6em",
							resize: "vertical",
						}}
						value={promptDraft}
					/>
					<RowList>
						<ActionRow
							data={{ "data-cleanup-prompt-save": "" }}
							label={t("save")}
							onChoose={() => {
								const next = promptDraft.trim() === "" ? DEFAULT_CLEANUP_PROMPT : promptDraft.trim();
								saveCleanup({ ...cleanup, prompt: next });
								sheet.close();
							}}
						/>
						<ActionRow
							data={{ "data-cleanup-prompt-reset": "" }}
							disabled={cleanup.prompt === DEFAULT_CLEANUP_PROMPT}
							label={t("cleanupPromptReset")}
							onChoose={() => {
								setPromptDraft(DEFAULT_CLEANUP_PROMPT);
								saveCleanup({ ...cleanup, prompt: DEFAULT_CLEANUP_PROMPT });
								sheet.close();
							}}
						/>
					</RowList>
				</SheetFrame>
			) : null}
			{sheet.isOpen(ENTRY_SHEET) && editing !== undefined ? (
				<SheetFrame
					onClose={() => {
						sheet.close();
						setEditing(undefined);
					}}
					title={editing.at === undefined ? t("dictionaryAdd") : t("dictionaryEdit")}
				>
					<RowList>
						<InputRow
							data={{ "data-dictionary-term": "" }}
							label={t("dictionaryTerm")}
							onChange={(term) => setEditing({ ...editing, term })}
							placeholder={t("dictionaryTermPlaceholder")}
							value={editing.term}
						/>
						<InputRow
							data={{ "data-dictionary-aliases": "" }}
							description={t("dictionaryAliasesHint")}
							label={t("dictionaryAliases")}
							onChange={(aliases) => setEditing({ ...editing, aliases })}
							placeholder={t("dictionaryAliasesPlaceholder")}
							value={editing.aliases}
						/>
					</RowList>
					{draftTooLong ? <ErrorLine text={t("dictionaryWordTooLong", DICTIONARY_WORD_MAX_LENGTH)} /> : null}
					<RowList>
						<ActionRow
							data={{ "data-dictionary-save": "" }}
							disabled={editing.term.trim() === "" || draftTooLong}
							label={t("save")}
							onChoose={() => {
								const term = editing.term.trim();
								if (term === "" || draftTooLong) return;
								const aliases = parseAliases(editing.aliases);
								const entry: DictionaryEntry = { term, ...(aliases.length > 0 ? { aliases } : {}) };
								if (editing.at === undefined) {
									saveDictionary(withDictionaryEntry(dictionary, { ...entry, source: "manual" }));
								} else {
									const existing = dictionary[editing.at];
									saveDictionary(
										updateDictionaryEntry(dictionary, editing.at, {
											...entry,
											source: existing?.source ?? "manual",
										}),
									);
								}
								sheet.close();
								setEditing(undefined);
							}}
						/>
						{editing.at === undefined ? null : (
							<ActionRow
								danger
								data={{ "data-dictionary-remove": "" }}
								label={t("dictionaryRemove")}
								onChoose={() => {
									saveDictionary(updateDictionaryEntry(dictionary, editing.at ?? -1, undefined));
									sheet.close();
									setEditing(undefined);
								}}
							/>
						)}
					</RowList>
				</SheetFrame>
			) : null}
			{sheet.isOpen(IMPORT_SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("dictionaryImport")}>
					<Text>{t("dictionaryImportHint")}</Text>
					<textarea
						aria-label={t("dictionaryImport")}
						data-dictionary-import-editor=""
						onChange={(event) => setImportText(event.target.value)}
						placeholder={t("dictionaryImportPlaceholder")}
						rows={8}
						style={{
							width: "100%",
							boxSizing: "border-box",
							fontFamily: "inherit",
							fontSize: "0.9em",
							lineHeight: 1.45,
							padding: "0.6em",
							resize: "vertical",
						}}
						value={importText}
					/>
					<RowNote>
						{t("dictionaryImportReady", importPlan.add.length)}
						{importPlan.tooLong +
							importPlan.unreadable +
							importPlan.overLimit +
							importPlan.duplicates +
							importPlan.skippedExisting >
						0
							? ` ${t(
									"dictionaryImportIgnored",
									importPlan.tooLong +
										importPlan.unreadable +
										importPlan.overLimit +
										importPlan.duplicates +
										importPlan.skippedExisting,
								)}`
							: null}
					</RowNote>
					<RowList>
						<ActionRow
							data={{ "data-dictionary-import-save": "" }}
							disabled={importPlan.add.length === 0}
							label={t("save")}
							onChoose={() => {
								if (importPlan.add.length === 0) return;
								let next = dictionary;
								for (const word of importPlan.add)
									next = withDictionaryEntry(next, { term: word, source: "manual" });
								saveDictionary(next);
								setImportText("");
								sheet.close();
							}}
						/>
					</RowList>
				</SheetFrame>
			) : null}
		</Stack>
	);
}
