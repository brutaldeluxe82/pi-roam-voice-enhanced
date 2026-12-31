## [0.4.0-enhanced.1]

### Changed

- Merge upstream 0.4.0, including dictation, smart endings, Qwen and start-page voice, with the enhanced cleanup and dictionary.
- Model cleanup needs a session worker: the first start-page utterance receives the dictionary but not model cleanup.
- Upstream chooses the voice for the Pi rather than per person; existing speed and language remain personal. Before a shared voice is chosen, an available legacy personal voice remains a playback fallback.
- A spoken stop holds earlier unfinished messages for an explicit send; delivery ownership stays with their conversation across navigation while the page remains open.
- A specifically chosen cleanup model no longer falls back to a different model if unavailable.

## [0.3.1]

### Added

- **Thinking level for cleanup**: alongside the cleanup model, Your settings → Voice now offers Pi Roam's reasoning
  levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), stored in the `cleanup` preference, passed to
  the cleanup task and to `models.completeSimple` as `reasoning` (omitted for `off`). Models that don't reason hide the
  picker and run at `off`; a level a model lacks clamps to the nearest it supports. `VoiceModels` now reports each
  model's `reasoning` flag and `thinkingLevels`. The `cleanup` preference is version 2 with a migration from version 1
  keeping the old settings and setting thinking to `off`.
- **OpenWhispr-style dictionary behaviour**:
  - Deterministic replacement now uses OpenWhispr's snippet matcher semantics: Unicode word boundaries (start/end,
    whitespace, punctuation, symbols), case-insensitive with Turkish `İ/ı` both ways, NFC normalization, longest key
    first, multi-word keys as written, possessives kept (`Pi Roam's`), plurals not matched (`Pi Roams`), canonical terms
    winning over aliases.
  - OpenWhispr's limits: words up to 100 characters, up to 5,000 words, aliases capped at 50 per entry; control
    characters and broken surrogates skipped; dedupe by OpenWhispr's `dictionaryWordKey` (NFC, trimmed, lowercase).
    `dictionary` preference bumped to version 2 with a migration that keeps entries fitting the new limits.
  - Cleanup prompt dictionary suffix now matches OpenWhispr byte for byte: `Custom Dictionary (use these exact spellings
    when they appear in the text): ` followed by every personal term joined with `, ` (no term/character cap, no aliases
    in the LLM list, as OpenWhispr excludes snippet triggers there too).
  - Cleanup output validation ports OpenWhispr's dictionary-run checks: list/JSON/bullet/numbered/CJK prompt-copy
    detection with lexical/fuzzy grounding and alignment growth, so legitimate consecutive terms and phonetic repairs
    pass while leaked lists are rejected.
  - Correction learning follows OpenWhispr's learner: edited-region windowing, word-level LCS substitutions, at most
    half the words changed, at least 3 characters, common-word filter, edit distance ratio ≤ 0.65, dedupe, dictionary
    (and alias) checks; no five-suggestion cap. Suggestions still require confirmation (Pi voice has no target-app edit
    field) and now offer an **Undo** row after adding.
  - Bulk paste **Import words** (comma/newline separated, as OpenWhispr's import) with the same validation and limits.
- English and German texts for thinking levels, import and undo; tests extended for all of the above.

### Changed

- `VoiceModels` and `VoiceCleanup` remote contracts bumped to version 2 for the new fields.

### Not ported (deliberate)

- Shared/team dictionary lists, provider keyword biasing (Parakeet has no hook), Dragon TXT/XML file import, localized
  dictionary prompt suffix, and automatic (unconfirmed) learning from a target-app edit field.

## [0.3.0]

### Added

- **Transcription cleanup** (Your settings → Voice): each final transcript can go through an LLM cleanup before it
  is sent — filler words, stutters and false starts removed, grammar, punctuation and spelling fixed, dictionary
  applied — without answering or acting on its content. On by default (it uses the conversation's model). The default prompt is OpenWhispr's cleanup
  prompt, adapted for Pi voice chat, editable and resettable to the default.
- **Cleanup model selection**: run cleanup on the conversation's active model (**Same as the conversation**, the
  default) or pick another chat model through the session's own models and providers; no new API keys. Persisted per
  person as a preference.
- **Custom dictionary** (Your settings → Voice): per-person entries with a canonical term and optional **Heard as**
  aliases; add, edit and remove them. A deterministic whole-word, Unicode-aware replacement pass runs on every final
  transcript (terms may be used without aliases, casing and aliases included; terms and aliases are replaced with the
  term's spelling, longest first, Turkish İ/ı handled), whether or not cleanup is on. The dictionary terms are also
  added to the cleanup prompt.
- **Dictionary suggestions**: after a transcript, spelling corrections learned from its raw and delivered text are
  offered for confirmation and saved with a `learned` source when added.
- **Cleanup safety**: cleanup runs on the session's worker through the harness models with a 4 s timeout and bounded
  output; stop commands and barge-in still work on the raw transcript. Any model error, timeout, empty, duplicated,
  runaway or dictionary-prompt-leaking answer falls back to the transcript as it was.
- English and German texts for the new settings; tests for the dictionary pass, entries, prompt building, validation,
  soft-fail and suggestions.

## [0.2.3]

### Changed

- Renamed to `pi-roam-voice-enhanced` (npm `pi-roam-voice-enhanced`, GitHub
  `brutaldeluxe82/pi-roam-voice-enhanced`): plugin names, routes, preference keys and cache folder are
  `pi-roam-voice-enhanced`.

## [0.2.2]

### Added

- Mute is kept per conversation while the page is open: muting the microphone, switching to another session and coming
  back leaves it muted until you unmute it there.

### Changed

- Forked from `badlogic/pi-roam-voice` (first as `olly.voice`, renamed `pi-roam-voice-enhanced` in 0.2.3), so it can
  live beside the original. The speech server's executable is still
  fetched from the upstream `release` branch (pinned commit, length and sha256).
## [0.4.0] - 2026-12-31

### Added

- **Dictation**, beside voice mode: tap the microphone with the lines of text. What you say is sent as your message, nothing is
  read aloud, and the agent answers in writing. The waveform is voice mode, as before. While either is on, the orb shows it
  and ends it, and the microphone mutes and unmutes.
- **Both on the start page, too**: your first words make the session, and it goes on there.
- **Smart end of speech**, in Global's Settings → Speech service: what you say is sent when you sound finished, not while you
  only think. **Fixed pause** stays the default. Your settings → Voice keep a pause for each. A small model (21 MB) hears
  the end; it comes with speech recognition, by itself where that is there already.
- **Ten more voices for Qwen**, Female 1 to 5 and Male 1 to 5, each in German, English, Spanish, French, Italian, Portuguese,
  Russian, Japanese and Korean. The list shows one language at a time. The use restrictions of Supertonic's licence apply to them.
- **A place's own Speech service**: a project, a session or a game lab can speak with a model and a voice of its own. In the
  place's Settings → Speech service, tap **Override here**. Until you choose, it speaks as Global does. Downloads and where the
  speech server runs stay in Global.
- **Speech for other plugins**: their server code finds the Speech service of a place and opens voice rooms with it
  (`contract.server.ts`).

### Changed

- Voice mode and dictation stay on when the plugin is updated or the page is loaded again: they go on by themselves, with the
  rest of the answer that was being read.
- What you break off in the middle ("No, I think um") waits for up to 10 seconds of silence, and goes with what you say next.
- You can speak for as long as you like. After 30 seconds any short breath used to send what you had said so far.
- When two people listen to Qwen at once, their answers take turns, and whoever hears nothing yet comes first. Supertonic doesn't
  wait for Qwen, and both stay loaded while both are in use.
- Speech starts sooner where it comes fast and evenly.
- On a laptop's battery Qwen uses fewer processor cores for what it makes ahead, where the machine is fast enough for that.
- Qwen's engine is faster on Macs with an Apple chip. The model and Pipi stay the same.
- The server's log says why each thing you said was sent, never what it was, and who deleted a voice.

### Fixed

- Qwen's speech is clean: the browser added a low noise to it as long as it spoke, and quiet parts were lifted.
- The agent's own first words ("Sure.", "Okay."), heard back from a loudspeaker, are no longer taken for yours.
- Coughs and throat clearing are seldom sent as "Yeah." or "Okay." any more, and seldom interrupt an answer.
- Whoever interrupts the agent is no longer cut off sooner than otherwise, and the microphone hears what you say right after a
  message was sent.

## [0.3.0]

### Added

- **Qwen**, a second speech model beside Supertonic: Qwen3-TTS 1.7B on the CPU, on fast PCs with an Intel or AMD processor
  and on Macs with an Apple chip. It sounds warmer. It comes with two voices, Pipi (EN) and Pipi (DE).
- **Add a voice** for Qwen: record yourself in the browser, reading a short text aloud, or choose a file. What is said in it
  is filled in.
- **One list of downloads**, at the first tap on the microphone and in Global's Settings → Speech service: tick speech
  recognition, Supertonic and Qwen, and download them in one go. Later, single models are added and removed there.

### Changed

- **The model and the voice are the whole Pi's**, chosen in Global's Settings → Speech service. Your settings → Voice keeps
  the language, the speed and the pause. The voice an admin had chosen for themselves becomes the Pi's.
- Speech that comes too slowly, on a busy machine, pauses between sentences or words instead of within them. Speech that
  comes fast starts up to 0.4 s earlier.
- The server's log says who downloaded or removed a model.

## [0.2.1]

### Fixed

- Installed from `https://github.com/badlogic/pi-roam-voice`, the plugin runs its speech server on this machine: the
  executable for the system comes with the download that starts once the voices' licence is accepted.

## [0.2.0]

### Added

- The plugin's own speech server, `pi-speech`, for Linux, macOS and Windows. The Pi runs it on its machine: no address, no
  token, no domain. After an install, the first tap on the microphone shows an admin what is downloaded (1.1 GB) and
  the voices' licence to accept; the download goes on in the background, and voice mode starts by itself once it is done.
  The Speech service's Settings have the same button. On a fast PC it starts to speak in 40 to 150 ms, and the text is there the moment you stop.
- **Remove downloaded models** in the Speech service's Settings frees the 1.1 GB; the next tap on a microphone sets voice
  mode up again.
- It can run on another machine instead: give its address and token. The Pi says when what answers there is no
  `pi-speech`, too old, or not ready.
- Agents that are Admin of Global can choose it (`badlogic__voice__speech__configure`'s `own`); a person accepts the
  licence.
- Speech service tools: the agents' tools over the speech service (`read`, `configure`, `drop`) come from a set, as Pi
  Roam's own do. A place switches single tools off, sets them differently or takes them out (Settings → Things → Agent
  tools).
- The MIT licence, and `THIRD-PARTY-NOTICES.md`: the licences of the voices (Supertonic 3, OpenRAIL-M, whose use
  restrictions bind whoever uses them), the recognizer (Parakeet, CC BY 4.0) and the libraries.

### Changed

- **Only `pi-speech` works.** An address of another speech service (sts-server) no longer does: choose On this machine, or
  run `pi-speech` there.
- Its voices are Supertonic's. A saved Kokoro or Pocket voice falls back to the default voice.
- Needs Pi Roam 1.12. The tools' names stay; in a closed place (Inherit things off) agents no longer have them until
  somebody lets the set in there.
- An agent disables the Speech service at a place only as Admin. People notice nothing.

## [0.1.0]

### Added

- Voice mode in every session's composer: speech to the agent, its answers read aloud, barge-in and "stop", a
  prompt section asking for spoken answers while it is on.
- The Speech service, seeded in Global, its token in Secrets (set in its Settings or dropped from a shell).
- Each person's voice, speed, language and pause in Your settings → Voice.
