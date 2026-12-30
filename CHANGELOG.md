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
