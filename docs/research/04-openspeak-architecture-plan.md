# OpenSpeak Pedagogical Architecture & Integration Plan

**Target Repository:** `/Users/ramon/src/openspeak`  
**Scope:** Durable per-language CEFR proficiency tracking, persistent Learner Profile & Interests, background `@earendil-works/pi-durable` pedagogical subagents (`gpt-6.2-sol`), stealth SRS lexical recycling, and interest-driven `i+1` Narrow Listening briefings across `@openspeak/core`, `OpenSpeakDO` (Cloudflare Workers SQLite), Electron Desktop, and Expo Mobile.

---

## 0. Current Codebase Audit & Architectural Baseline

Before adding new capabilities, the existing repository structure reveals five important invariants and gaps that shape our design:

1. **Monorepo layout & re-export convention**
   - [`packages/core/src/`](/Users/ramon/src/openspeak/packages/core/src/index.ts) (`@openspeak/core`) is the canonical shared library for types, env config, Realtime GA protocol (`gpt-realtime-2.1`), Scene Designer / Phrase Mapper agents, context & ambient harnesses, and the Cloudflare DO HTTP client (`doClient.ts`).
   - [`src/{agents,config,harness,realtime/protocol,sync,types}.ts`](/Users/ramon/src/openspeak/src/types.ts) are 1-line re-export shims into `@openspeak/core/...`, consumed by [`mobile/App.tsx`](/Users/ramon/src/openspeak/mobile/App.tsx), [`src/components/*`](/Users/ramon/src/openspeak/src/components/ChatView.tsx), root [`App.tsx`](/Users/ramon/src/openspeak/App.tsx), and [`__tests__/protocol.test.ts`](/Users/ramon/src/openspeak/__tests__/protocol.test.ts). Any new module exported by `@openspeak/core` must either be imported via `@openspeak/core` or have a matching 1-line shim in `src/`.
   - [`desktop/src/`](/Users/ramon/src/openspeak/desktop/src/App.tsx) (Electron 39, 402×844 iPhone companion window, native Chromium WebRTC) imports directly from `@openspeak/core`.
   - [`worker/src/`](/Users/ramon/src/openspeak/worker/src/index.ts) runs two SQLite-backed Durable Objects via `cf` CLI ([`worker/cloudflare.config.ts`](/Users/ramon/src/openspeak/worker/cloudflare.config.ts)): `AuthDO` (global invite-only magic-link/JWT auth) and `OpenSpeakDO` (strictly isolated per authenticated `claims.sub` user). Note that `worker/` has its own `pnpm-workspace.yaml` and `pnpm-lock.yaml`, so `worker/src/types.ts` is currently maintained independently of `@openspeak/core`.

2. **Existing `@earendil-works/pi-durable` runtime inside `OpenSpeakDO`**
   - [`worker/src/index.ts:90-136`](/Users/ramon/src/openspeak/worker/src/index.ts:90-136) already instantiates a `pi-durable@1.7.0` `Harness` over `openDurableObjectSqliteStorage(ctx.storage, { prefix: "pi_" })`, wired to `openaiProvider()` with `OPENAI_SUBAGENT_MODEL = "gpt-6.2-sol"`, an `onWake` callback calling `#armAlarm(wake)`, and an `alarm()` handler calling `this.#harness.resume()`.
   - Currently `OpenSpeakDO` hosts two conversations: `#rootConv` (passive turn log via `{ type: "write" }`) and `#ambientConv` (passive ambient transcript ingestion + on-demand Q&A via `.submit({ type: "input" })` + `.wait()`).
   - **Critical runtime detail (`#requestApiKey` vs `env.OPENAI_API_KEY`)**: `#requestApiKey` is in-memory only and vanishes if the DO hibernates before an alarm resumes a background `pi-durable` task. In production, `env.OPENAI_API_KEY` is a Worker secret (`bindings.secret()`), so background tasks resume seamlessly. For BYOK users without a server key, background subagents must check key availability cleanly and defer/no-op without throwing into infinite retries.

3. **Existing type drift to reconcile**
   - `packages/core/src/types.ts` defines `ConversationMemory` with `{ compressedUpToIndex, summary, learnerProfile, vocabularyLearned, recurringCorrections, lastCompressedAt, compressionCount }`, while [`worker/src/types.ts:37-42`](/Users/ramon/src/openspeak/worker/src/types.ts:37-42) defines `{ summary, knownVocabulary, compressedMessageCount, lastCompressedAt }`.
   - `packages/core/src/types.ts` defines `PhraseSegment` as `{ text, translation, literal? }`, while `worker/src/types.ts` defines `PhraseMapping` with `{ phrase, translation, literalNote?, direction, startIndex, endIndex }`.
   - We should align `worker/src/types.ts` to the exact canonical JSON shapes in `@openspeak/core/types` (and validate wire payloads in Vitest contract tests).

4. **Language-scoping gap**
   - `openspeak_messages` and `memory` are currently single-stream across languages. A user practicing both Japanese (B1) and Spanish (A1) needs:
     - **Global per-user state**: `LearnerProfile` (native language, occupation, interests, hobbies, correction preference).
     - **Per-language state** (keyed by canonical `languageKey`, e.g. `"japanese"`, `"spanish"`): `LanguageProficiency`, `ConversationalIsland[]`, `LexicalItem[]` (SRS), and `ListeningBriefing[]`.
   - `openspeak_messages` should gain a nullable `language_key TEXT` column (safe `ALTER TABLE` migration) so the Proficiency Assessor only evaluates turns in the target language being assessed.

5. **Minor existing hook gaps worth closing**
   - [`packages/core/src/agents/phraseMapper.ts:161`](/Users/ramon/src/openspeak/packages/core/src/agents/phraseMapper.ts:161) does not currently pass `messageId` to `POST /map-phrases`, even though [`worker/src/index.ts:431`](/Users/ramon/src/openspeak/worker/src/index.ts:431) already supports `persistPhrases` when `messageId` is provided. Passing `messageId` eliminates redundant phrase-mapping calls across devices.
   - `POST /state/clear` currently wipes all messages/scene/memory. Clearing a chat conversation must **preserve** durable proficiency, learner profile, and SRS lexical items by default (only resetting them if `{ resetPedagogy: true }` is explicitly sent).

---

## High-Level System Architecture

```mermaid
flowchart LR
  subgraph Client["Desktop (Electron) & Mobile (Expo iOS)"]
    UI["Single-Chat Risograph UI<br/>Header CEFR Pill · ChatView · BriefingCard · SettingsModal"]
    RT["WebRTC Realtime Client<br/>(gpt-realtime-2.1 + DataChannel)"]
    UI <--> RT
  end

  subgraph OpenAI["OpenAI APIs"]
    OAI_RT["Realtime GA<br/>(gpt-realtime-2.1)"]
    OAI_SUB["Subagents<br/>(gpt-6.2-sol)"]
    OAI_TTS["Audio Speech<br/>(gpt-4o-mini-tts)"]
  end

  subgraph DO["Cloudflare OpenSpeakDO (per-user SQLite + pi-durable)"]
    API["HTTP Router<br/>/state · /state/message · /state/pedagogy<br/>/profile · /srs/* · /briefings/*"]
    SQL[("DO SQLite<br/>openspeak_proficiency<br/>openspeak_learner_profile<br/>openspeak_islands<br/>openspeak_lexical_items<br/>openspeak_briefings (+audio)")]
    PI["pi-durable Harness (alarm-backed)<br/>#rootConv · #ambientConv · #assessorConv"]
    GEN["Briefing Generator<br/>(i+1 script + phrases + TTS)"]
    SRS["Stealth SRS Engine<br/>(FSRS-lite + production check)"]

    API <--> SQL
    API -->|every N user turns async| PI
    PI -->|tool: commit_proficiency_assessment| SQL
    API --> SRS
    SRS <--> SQL
    API --> GEN
    GEN <--> SQL
  end

  RT <-->|WebRTC audio + oai-events| OAI_RT
  UI <-->|JWT Bearer HTTPS| API
  PI <--> OAI_SUB
  GEN --> OAI_SUB
  GEN --> OAI_TTS
```

---

## 1. Per-Language Proficiency Assessment & Storage

### 1.1 Canonical Data Model (`packages/core/src/types.ts`)

We represent proficiency with both a **discrete CEFR band** (for UI badges and prompt targeting) and a **continuous numeric level `[0.0, 6.0]`** (for smooth exponential moving average updates and hysteresis).

```ts
export type CefrLevel = 'A0' | 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export interface SubSkillScores {
  speakingFluency: number;        // 0.0 - 6.0
  lexicalRange: number;           // 0.0 - 6.0
  grammarAccuracy: number;        // 0.0 - 6.0
  listeningComprehension: number; // 0.0 - 6.0
  pragmatics: number;             // 0.0 - 6.0 (register, idioms, naturalness)
}

export interface CanDoMilestone {
  id: string;                     // stable slug, e.g. "b1-order-customize-food"
  level: CefrLevel;
  domain: string;                 // e.g. "daily_life", "work", "travel", "storytelling"
  statement: string;              // "Can negotiate menu substitutions politely"
  achievedAt: number;
  evidenceQuote?: string;         // short verbatim user quote demonstrating it
}

export type ErrorCategory =
  | 'grammar'
  | 'vocab'
  | 'pronunciation'
  | 'pragmatics'
  | 'register';

export interface RecurringError {
  id: string;                     // stable slug, e.g. "ja-wa-vs-ga-contrast"
  pattern: string;                // concise tutor-actionable description
  category: ErrorCategory;
  exampleWrong?: string;
  exampleRight?: string;
  count: number;
  lastSeenAt: number;
  resolvedAt?: number | null;     // set once absent across >= 3 assessed windows
}

export interface LanguageProficiency {
  languageKey: string;            // canonical lowercase key, e.g. "japanese"
  displayName: string;            // e.g. "Japanese"
  cefr: CefrLevel;
  numericLevel: number;           // 0.0..6.0 (A0:<0.5, A1:0.5..1.5, ..., C2:>=5.5)
  confidence: number;             // 0.0..1.0 (grows with evidence turns & consistency)
  subSkills: SubSkillScores;
  assessedUserTurns: number;
  totalUserTurns: number;
  milestones: CanDoMilestone[];   // capped at 30 most recent/highest
  recurringErrors: RecurringError[]; // capped at 12 active + recently resolved
  notes: string;                  // <= 60-word tutor calibration note
  selfReportedCefr?: CefrLevel | null;
  lastAssessedAt: number | null;
  lastPromotedAt: number | null;
  updatedAt: number;
}
```

### 1.2 Hysteresis & Evidence Weighting (`packages/core/src/pedagogy/proficiency.ts`)

LLM single-turn judgments are noisy (one short `"はい"` shouldn't drop a B1 learner to A1, and one memorized idiom shouldn't jump an A2 learner to B2). All score updates run through a **pure, unit-tested hysteresis function**:

- **Band boundaries**: `A0: [0, 0.5)`, `A1: [0.5, 1.5)`, `A2: [1.5, 2.5)`, `B1: [2.5, 3.5)`, `B2: [3.5, 4.5)`, `C1: [4.5, 5.5)`, `C2: [5.5, 6.0]`.
- **Evidence-weighted EMA**:
  - Assessor outputs `observedSubSkills` (`0..6`), `batchEvidenceWeight` (`0.1..1.0`, based on target-language word/character count and turn richness), and `confidenceHint`.
  - Cold-start fast calibration: when `assessedUserTurns < 8`, learning rate `alpha = clamp(0.35 * batchEvidenceWeight, 0.10, 0.45)`.
  - Steady-state smoothing: once `assessedUserTurns >= 8`, `alpha = clamp(0.18 * batchEvidenceWeight, 0.05, 0.25)`.
  - Composite `numericLevel` = weighted mean (`0.25 fluency + 0.25 lexical + 0.20 grammar + 0.15 listening + 0.15 pragmatics`).
- **Dead-band hysteresis for discrete `cefr`**:
  - **Promote** from band $k$ to $k+1$ only when `numericLevel >= boundary(k+1) + 0.20` **and** `confidence >= 0.60` **and** `assessedUserTurns >= 6`.
  - **Demote** from band $k$ to $k-1$ only when `numericLevel <= boundary(k) - 0.25` **and** `confidence >= 0.65`.
  - **Max step per assessment**: `±1` CEFR band (except initial calibration when `assessedUserTurns === 0`, which may jump straight from `A0` to the observed band if `batchEvidenceWeight >= 0.5`).
  - If the user sets `selfReportedCefr` in Settings before any assessment, it seeds `numericLevel` at the midpoint of that band with low initial `confidence = 0.25` so real speech quickly refines it.

### 1.3 `OpenSpeakDO` SQLite Schema

```sql
CREATE TABLE IF NOT EXISTS openspeak_proficiency (
  language_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  cefr TEXT NOT NULL DEFAULT 'A1',
  numeric_level REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 0.1,
  sub_skills_json TEXT NOT NULL,
  assessed_user_turns INTEGER NOT NULL DEFAULT 0,
  total_user_turns INTEGER NOT NULL DEFAULT 0,
  turns_since_assessment INTEGER NOT NULL DEFAULT 0,
  last_assessed_message_ts INTEGER NOT NULL DEFAULT 0,
  milestones_json TEXT NOT NULL DEFAULT '[]',
  recurring_errors_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  self_reported_cefr TEXT,
  last_assessed_at INTEGER,
  last_promoted_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS openspeak_proficiency_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  language_key TEXT NOT NULL,
  cefr TEXT NOT NULL,
  numeric_level REAL NOT NULL,
  confidence REAL NOT NULL,
  sub_skills_json TEXT NOT NULL,
  turns_evaluated INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proficiency_history_lang_ts
  ON openspeak_proficiency_history (language_key, created_at DESC);
```

Safe additive migration on existing `openspeak_messages` table (run once in `#initTables()` via `PRAGMA table_info(openspeak_messages)` check):

```sql
ALTER TABLE openspeak_messages ADD COLUMN language_key TEXT;
CREATE INDEX IF NOT EXISTS idx_openspeak_messages_lang_ts
  ON openspeak_messages (language_key, timestamp ASC);
```

### 1.4 Mirroring in `@openspeak/core` `ChatState`

`ChatState` adds:
```ts
export interface ChatState {
  learningLanguage: string | null;
  activeVoice: string | null;
  messages: ChatMessage[];
  memory: ConversationMemory;
  ambient: AmbientContext;
  scene: LearningScene | null;
  // --- New pedagogical fields ---
  profile: LearnerProfile;
  proficiencyByLanguage: Record<string, LanguageProficiency>;
  lexicalItems: LexicalItem[];           // active/due window for current user (capped e.g. 200)
  activeBriefing: ListeningBriefing | null;
  pedagogyVersion: number;               // monotonic DO counter for zero-polling refresh
}
```

Local persistence (`desktop` `chat.json` + `mobile` `openspeak-chat.json`) merges missing keys cleanly with defaults (`EMPTY_LEARNER_PROFILE`, `{}`, `[]`, `null`, `0`) so existing users upgrade with zero migration pain.

---

## 2. User Learner Profile & Interests

### 2.1 Canonical Data Model (`packages/core/src/types.ts`)

```ts
export type CorrectionStyle = 'gentle_recast' | 'explicit_brief' | 'flow_first';

export interface ConversationalIsland {
  id: string;                       // slug, e.g. "island-specialty-coffee"
  languageKey: string;              // e.g. "japanese"
  title: string;                    // "Pour-over coffee & cafés"
  topic: string;                    // concise scenario description
  keyPhrases: string[];             // 4-8 signature anchor phrases
  readiness: 'seed' | 'building' | 'fluent';
  createdAt: number;
  lastPracticedAt: number | null;
}

export interface LearnerProfile {
  displayName: string;
  nativeLanguage: string;           // default "English"
  occupation: string;               // e.g. "Systems engineer"
  interests: string[];              // max 20 tags: ["coffee", "cycling", "sci-fi"]
  hobbies: string[];                // max 15 tags
  goalsByLanguage: Record<string, string>; // { japanese: "Chat with baristas in Kyoto" }
  islands: ConversationalIsland[];  // personalized speaking islands per language
  correctionStyle: CorrectionStyle; // default "gentle_recast"
  updatedAt: number;
}
```

### 2.2 `OpenSpeakDO` SQLite Schema

```sql
CREATE TABLE IF NOT EXISTS openspeak_learner_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  display_name TEXT NOT NULL DEFAULT '',
  native_language TEXT NOT NULL DEFAULT 'English',
  occupation TEXT NOT NULL DEFAULT '',
  interests_json TEXT NOT NULL DEFAULT '[]',
  hobbies_json TEXT NOT NULL DEFAULT '[]',
  goals_by_language_json TEXT NOT NULL DEFAULT '{}',
  correction_style TEXT NOT NULL DEFAULT 'gentle_recast',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS openspeak_islands (
  id TEXT PRIMARY KEY,
  language_key TEXT NOT NULL,
  title TEXT NOT NULL,
  topic TEXT NOT NULL,
  key_phrases_json TEXT NOT NULL DEFAULT '[]',
  readiness TEXT NOT NULL DEFAULT 'seed',
  created_at INTEGER NOT NULL,
  last_practiced_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_openspeak_islands_lang
  ON openspeak_islands (language_key, created_at DESC);
```

### 2.3 Dual Update Pathways (Voice Tool + Lightweight Settings UI)

1. **Conversational Capture via Realtime Tool (`update_learner_profile`)**
   - Registered in `REALTIME_TOOLS`. The Realtime tutor is instructed: *"When the learner casually mentions their job, hobbies, interests, upcoming trips, or learning goals, quietly call `update_learner_profile` so future lessons and stories personalize to their life."*
   - Uses **additive merge semantics** (`addInterests`, `addHobbies`, `occupation`, `languageGoal`, `addIsland`, `correctionStyle`) so voice updates never erase existing profile entries.
   - Client handles `update_learner_profile`:
     1. Calls `patchLearnerProfileOnDO(config, patch)` (`POST /profile`).
     2. Updates local `chat.profile`.
     3. Responds to Realtime with `sendToolOutput(callId, { status: 'saved', profileSummary }, false)` (or `true` only if the user explicitly asked to save it — returning `{ status: 'saved' }` with `triggerResponse: true` lets the tutor naturally acknowledge and keep talking, while avoiding awkward silence; we should pass `triggerResponse: true` so the model finishes its conversational turn smoothly, matching `set_learning_language`).
     4. Immediately refreshes `session.update` instructions with the updated profile.

2. **Lightweight Profile Editor inside `SettingsModal`**
   - Compact "About You" card inside the existing Settings sheet (no new navigation screens).
   - Supports editing occupation, native language, current language goal, correction style (3 tactile Risograph pills), and adding/removing interest chips.
   - Submits via `POST /profile` (with explicit `replaceInterests` / `replaceHobbies` when edited from UI so removals persist cleanly).

---

## 3. Background Pedagogical Subagents inside `OpenSpeakDO`

All three subagents live cleanly inside `OpenSpeakDO` under `worker/src/pedagogy/` using `gpt-6.2-sol` (`env.OPENAI_SUBAGENT_MODEL`) and the existing `@earendil-works/pi-durable` `Harness`.

### 3.1 Subagent 1: Proficiency Assessor (`#assessorConv` via `pi-durable`)

**Why `pi-durable` instead of a one-off `fetch()`?**  
Proficiency assessment runs **asynchronously in the background** after `POST /state/message` has already returned `200 OK` to the client. Using a durable `pi-durable` conversation + `defineTool()` gives us:
- Automatic survival across Cloudflare Worker isolate eviction via DO `alarm()` + `this.#harness.resume()`.
- Built-in queueing (`whenBusy: "followUp"`) if another batch of turns arrives while an assessment is still in flight.
- Schema-validated structured commits via `defineTool` with `control: { terminate: true }` (guaranteed 1-turn execution!).

**Trigger & Cadence:**
- On `POST /state/message` (when `role === 'user'` and `text.trim().length > 0`):
  1. Resolve `languageKey = normalizeLanguageKey(msg.languageKey ?? this.#getMeta("learning_language"))`. If null, skip.
  2. Increment `total_user_turns` and `turns_since_assessment` on `openspeak_proficiency` (inserting a default row if absent).
  3. Determine threshold: `threshold = assessed_user_turns === 0 ? 3 : assessEveryNTurns` (default `6`, configurable via `OPENSPEAK_ASSESS_EVERY_N_TURNS`).
  4. If `turns_since_assessment >= threshold` and an OpenAI API key is available:
     - Reset `turns_since_assessment = 0` optimistically (or track `last_assessed_message_ts`) to prevent duplicate enqueues.
     - Query the last `14` turns (`user` + `assistant` for context) where `language_key = ? AND timestamp > last_assessed_message_ts`.
     - Verify sufficient learner signal (`>= 20` non-whitespace chars across user turns in the batch); otherwise defer.
     - Arm recovery alarm (`await this.#armAlarm({ ...this.#harness.wake(), active: true })`).
     - **Fire-and-forget** `void this.#assessorConv.submit({ type: "input", whenBusy: "followUp", content: formattedBatch }, BACKGROUND_CONTEXT)` (do **not** await `submission.wait()` on the HTTP hot path!).

**`pi-durable` Extension Wiring (`worker/src/pedagogy/proficiencyAgent.ts`):**
- Registered on `createRegistry()` at DO boot via `defineExtension({ name: "openspeak.proficiency", tools: [commitProficiencyTool], sections: [proficiencyStateSection] })`.
- `proficiencyStateSection` (`section("current_proficiency", ...)`) injects the current SQLite proficiency snapshot, existing milestones, active recurring errors, and due SRS phrases into the system prompt right before each run.
- `commitProficiencyTool` (`defineTool({ name: "commit_proficiency_assessment", replay: "safe", parameters: ... })`):
  - Accepts:
    - `languageKey: string`
    - `observedSubSkills: SubSkillScores`
    - `batchEvidenceWeight: number` (`0.1..1.0`)
    - `newMilestones: Array<{ id, level, domain, statement, evidenceQuote }>`
    - `errorObservations: Array<{ id, pattern, category, exampleWrong?, exampleRight?, resolved?: boolean }>`
    - `producedLexicalIds: string[]` (stealth SRS bonus! The assessor ALSO spots conjugated/inflected target-language uses of due SRS phrases in the user's turns!)
    - `tutorNote: string` (`<= 60` words)
  - Inside `execute(args)`:
    1. Applies the deterministic hysteresis algorithm (`applyProficiencyObservation`).
    2. Writes updated row to `openspeak_proficiency` + snapshot to `openspeak_proficiency_history`.
    3. For every `id` in `producedLexicalIds`, records a `'good'` stealth SRS review in `openspeak_lexical_items`!
    4. Increments `pedagogy_version` in `openspeak_meta`.
    5. Every 5 assessments, resets `#assessorConv` (`reset(undefined, BACKGROUND_CONTEXT)`) so its transcript never grows unbounded.
    6. Returns `{ output: "Assessment committed.", control: { terminate: true } }`.

**Zero-Polling Client Sync (`pedagogyVersion`):**
- Every `POST /state/message`, `POST /state/meta`, and `GET /state` response includes `pedagogyVersion: number`.
- Whenever the client receives a `pedagogyVersion > chatRef.current.pedagogyVersion`, it fires a single `GET /state/pedagogy` call, updates `chat.proficiencyByLanguage`, `chat.profile`, and `chat.lexicalItems`, and calls `updateInstructions(...)` on the live Realtime WebRTC DataChannel!
- Result: zero background polling timers, instant live tutor adaptation as soon as the background assessment lands.

---

### 3.2 Subagent 2: Interest-Driven Content / Narrow Listening Generator

**Pedagogical Goal:** Krashen's comprehensible input (`i+1`) + Narrow Listening (multiple short 45–90s authentic audio clips exploring the learner's own interests/conversational islands so vocabulary naturally repeats across contexts).

**Data Model (`ListeningBriefing`):**
```ts
export interface BriefingSegment {
  id: string;
  text: string;                   // 1-2 sentences in target language
  translation: string;            // natural English translation
  phrases: PhraseSegment[];       // pre-mapped clickable phrases!
  startMs: number;                // estimated or measured audio offset
  endMs: number;
}

export interface ListeningBriefing {
  id: string;
  languageKey: string;
  language: string;
  title: string;
  topic: string;
  seriesTag?: string;             // groups Narrow Listening episodes (e.g. "tokyo-coffee")
  islandId?: string;
  targetCefr: CefrLevel;          // learner's i+1 target (e.g. "B1")
  voice: string;
  audioDurationMs: number;
  hasAudio: boolean;              // fetched via GET /briefings/:id/audio
  segments: BriefingSegment[];
  comprehensionPrompt: string;    // casual follow-up question for Realtime tutor
  recycledLexicalIds: string[];   // SRS items woven into this briefing
  createdAt: number;
  listenedAt: number | null;
}
```

**Generation Pipeline (`worker/src/pedagogy/briefingGenerator.ts`, `POST /briefings/generate`):**
1. **Context Assembly**: Reads from DO SQLite:
   - `LearnerProfile` (interests, occupation, goal for `languageKey`, matching `ConversationalIsland`).
   - `LanguageProficiency` (`cefr`, `numericLevel`, top 3 `recurringErrors`).
   - Up to 4 due `LexicalItem`s (`selectDueLexicalItems`) to weave naturally into the narrative.
   - Last 5 briefing titles in `languageKey` (to continue a Narrow Listening series without duplicating content).
2. **Script + Pre-Mapped Phrases (`gpt-6.2-sol` structured JSON output)**:
   - Single strict `json_schema` call (`response_format`) generating 5–8 short spoken segments (~110–180 words for A1–A2, ~180–260 words for B1–C1), tailored to `i+1` (92–95% familiar structures, 5–8% stretch vocabulary), with `phrases: PhraseSegment[]` pre-segmented per sentence and normalized via `normalizePhraseMapping`.
   - Generating `phrases` inline eliminates 6–8 follow-up `map-phrases` calls and makes every word press-and-hold clickable immediately!
3. **Audio Synthesis (`POST ${baseUrl}/audio/speech`)**:
   - Uses `OPENAI_TTS_MODEL` (`gpt-4o-mini-tts`, configurable) with `response_format: "mp3"`.
   - Voice mapping: resolves OpenAI TTS-compatible voice (note: if a Realtime-only voice like `harema` is unsupported by `/audio/speech`, map cleanly to a supported TTS voice such as `marin` / `coral` / `shimmer` / `alloy` with explicit `instructions: "Speak naturally in authentic native ${language} at a clear ${pace} pace"`).
   - Speed calibration by CEFR: `A0/A1 → 0.85`, `A2 → 0.92`, `B1 → 0.97`, `B2/C1/C2 → 1.0`.
   - **Synced Transcript Timing**:
     - **MVP (fast, 1 TTS call, $0 extra latency)**: Compute proportional `startMs..endMs` across segments using weighted character/syllable length (accounting for CJK char weight ≈ 2.2 Latin chars + sentence pause buffers) scaled to actual MP3 duration (parsed from MPEG frame headers or client `<audio>` `duration` metadata on load).
     - **V2 optional upgrade**: Per-segment TTS clips or Whisper `verbose_json` word timestamps if exact karaoke highlighting is desired.
4. **Durable Storage in DO SQLite (Zero Extra Infra Required)**:
   - Store metadata + segments in `openspeak_briefings` and raw MP3 bytes in `openspeak_briefing_audio` (`BLOB`), pruning audio blobs beyond the latest 10 briefings per user (~2–4 MB total, trivial inside DO SQLite's 10 GB quota; easily swap-compatible with R2 later if needed).
   - Served via authenticated `GET /briefings/:id/audio` (`Content-Type: audio/mpeg`, `Cache-Control: private, max-age=86400`, plus HTTP `Range` support for iOS `AVPlayer` / `expo-audio` seeking!).

```sql
CREATE TABLE IF NOT EXISTS openspeak_briefings (
  id TEXT PRIMARY KEY,
  language_key TEXT NOT NULL,
  language TEXT NOT NULL,
  title TEXT NOT NULL,
  topic TEXT NOT NULL,
  series_tag TEXT,
  island_id TEXT,
  target_cefr TEXT NOT NULL,
  voice TEXT NOT NULL,
  audio_duration_ms INTEGER NOT NULL DEFAULT 0,
  segments_json TEXT NOT NULL,
  comprehension_prompt TEXT NOT NULL,
  recycled_lexical_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  listened_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_openspeak_briefings_lang_ts
  ON openspeak_briefings (language_key, created_at DESC);

CREATE TABLE IF NOT EXISTS openspeak_briefing_audio (
  briefing_id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  audio_bytes BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
```

---

### 3.3 Subagent 3: Stealth SRS / Lexical Recycling Tracker

**Philosophy:** Zero flashcard drills. Every lookup, scene sticker, and ambient curiosity silently feeds a personal spaced-repetition schedule, and the Realtime voice tutor naturally recycles 2–3 due items in real conversation until the learner produces them spontaneously.

**Data Model (`packages/core/src/types.ts`):**
```ts
export type LexicalSource =
  | 'phrase_hold'
  | 'scene_item'
  | 'ambient_qa'
  | 'briefing_hold'
  | 'assessor_gap';

export type LexicalState = 'new' | 'learning' | 'review' | 'mastered';

export interface LexicalItem {
  id: string;
  languageKey: string;
  phrase: string;                 // target-language phrase
  normalizedPhrase: string;       // lowercased/trimmed/punctuation-stripped dedupe key
  translation: string;            // English meaning
  literal?: string;               // phonetic / literal nuance
  contextSentence?: string;       // where the user first encountered it
  source: LexicalSource;
  state: LexicalState;
  stabilityDays: number;          // FSRS-lite memory stability in days (starts at 0.25)
  difficulty: number;             // 1.0..10.0 (starts at 5.0)
  reps: number;                   // successful stealth productions/recognitions
  lapses: number;                 // repeated press-and-hold lookups
  dueAt: number;                  // epoch ms when eligible for recycling
  lastSeenAt: number;
  lastInjectedAt: number | null;  // cooldown so tutor doesn't spam same phrase
  lastProducedAt: number | null;
  createdAt: number;
}
```

**SQLite Schema:**
```sql
CREATE TABLE IF NOT EXISTS openspeak_lexical_items (
  id TEXT PRIMARY KEY,
  language_key TEXT NOT NULL,
  phrase TEXT NOT NULL,
  normalized_phrase TEXT NOT NULL,
  translation TEXT NOT NULL,
  literal TEXT,
  context_sentence TEXT,
  source TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new',
  stability_days REAL NOT NULL DEFAULT 0.25,
  difficulty REAL NOT NULL DEFAULT 5.0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_injected_at INTEGER,
  last_produced_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(language_key, normalized_phrase)
);
CREATE INDEX IF NOT EXISTS idx_lexical_due
  ON openspeak_lexical_items (language_key, state, due_at ASC);
```

**Four Automatic Capture Hooks:**
1. **Press-and-hold phrase in `ChatView` or `BriefingCard`** (`source: 'phrase_hold' | 'briefing_hold'`):
   - Only capture target-language phrases (skip pure English UI/user utterances where `phrase.text` is English and `phrase.translation` is target language — in that reverse case, capture `phrase.translation` as `phrase` and `phrase.text` as `translation`! That way holding an English phrase you wanted to say in Japanese STILL captures the Japanese phrase you needed!).
   - Deduplicated on `(language_key, normalized_phrase)`:
     - If new → insert with `state = 'new'`, `stabilityDays = 0.25`, `dueAt = now` (immediately eligible for gentle recycling!).
     - If already exists and was seen > 2 minutes ago → **stealth lapse** (`lapses += 1`, `stabilityDays = max(0.25, stabilityDays * 0.45)`, `difficulty = min(10, difficulty + 0.8)`, `state = 'learning'`, `dueAt = now`).
2. **Scene item practiced / marked learned** (`interact_scene_item` in `App.tsx` or `SceneStage`):
   - `mark_learned` captures with `source: 'scene_item'`, initial `stabilityDays = 1.0`, `dueAt = now + 24h` so it recycles in conversation tomorrow!
3. **Ambient TV/room Q&A** (`POST /ask-ambient` inside `OpenSpeakDO`):
   - Optionally parse quoted target-language phrases (or ask `#ambientConv` to tag `keyPhrases` in structured footer / lightweight pass) and capture them with `source: 'ambient_qa'`.
4. **Proficiency Assessor gaps**:
   - Recurring lexical gaps or corrected target forms captured with `source: 'assessor_gap'`.

**Dual Stealth Production Detection (Free + Accurate):**
- **Fast path (0 ms, 0 LLM cost, on `POST /state/message` for `role === 'user'`)**:
  - Normalized substring/token match (`detectExactLexicalProduction`) against active/due items in `languageKey`.
  - On match: advances `reps += 1`, increases `stabilityDays` (FSRS-lite multiplier: `new/learning → 1d → 3d → 7d → 16d → 35d`, `mastered` once `stabilityDays >= 30 && reps >= 4`), updates `lastProducedAt = now`, bumps `pedagogyVersion`.
- **Smart path (inside background Proficiency Assessor)**:
  - Assessor sees the 5–8 currently active/due SRS phrases in its prompt section and returns `producedLexicalIds` for conjugated/inflected or paraphrased matches (e.g., user said `食べちゃった` for dictionary form `食べてしまう`), crediting the same FSRS-lite review.

**Realtime `session.update` Injection:**
- `selectDueLexicalItems(items, languageKey, now, limit = 3)` filters `state !== 'mastered'`, `dueAt <= now`, and `lastInjectedAt` cooldown (at least 10 min or new session), sorting `learning` overdue items first.
- Injected cleanly into `buildInstructions()` (<= 80 tokens):
  ```text
  Subtle lexical recycling (weave 1-2 of these naturally into your responses or set up a question where the learner can use them — never quiz mechanically):
  - "気をつけて" (be careful / take care)
  - "ちょうどいい" (just right)
  ```

---

## 4. Exact Changes Needed Across the Codebase

### 4.1 `packages/core/src/` (plus `src/` shims)

| File | Action | Concrete Changes |
|---|---|---|
| [`packages/core/src/types.ts`](/Users/ramon/src/openspeak/packages/core/src/types.ts) | Edit | Add `CefrLevel`, `SubSkillScores`, `CanDoMilestone`, `ErrorCategory`, `RecurringError`, `LanguageProficiency`, `CorrectionStyle`, `ConversationalIsland`, `LearnerProfile`, `LexicalSource`, `LexicalState`, `LexicalItem`, `BriefingSegment`, `ListeningBriefing`, `PedagogySnapshot`, `EMPTY_LEARNER_PROFILE`. Extend `ChatState` with `profile`, `proficiencyByLanguage`, `lexicalItems`, `activeBriefing`, `pedagogyVersion` and update `EMPTY_CHAT_STATE`. |
| [`packages/core/src/config/env.ts`](/Users/ramon/src/openspeak/packages/core/src/config/env.ts) | Edit | Add `ttsModel` (`OPENAI_TTS_MODEL`, default `'gpt-4o-mini-tts'`), `assessEveryNTurns` (`OPENSPEAK_ASSESS_EVERY_N_TURNS`, default `6`), `srsPromptLimit` (`OPENSPEAK_SRS_PROMPT_LIMIT`, default `3`). Export `normalizeLanguageKey(language: string \| null): string \| null` and `resolveTtsVoiceForLanguage(language, config)`. |
| `packages/core/src/pedagogy/proficiency.ts` | **New** | Pure CEFR scale & hysteresis module: `cefrToMidpoint`, `scoreToCefr`, `createEmptyProficiency`, `applyProficiencyObservation` (EMA + promotion/demotion dead-band + milestone/error merge), `getCefrPedagogyDirective(cefr)`, `getActiveProficiency(chat)`. |
| `packages/core/src/pedagogy/srs.ts` | **New** | Pure stealth SRS module: `normalizePhraseKey`, `createLexicalItem`, `recordLexicalReview`, `recordPhraseLookupLapse`, `selectDueLexicalItems`, `detectExactLexicalProduction`, `extractCapturablePhrase(segment, messageText, learningLanguage)`. |
| [`packages/core/src/harness/contextHarness.ts`](/Users/ramon/src/openspeak/packages/core/src/harness/contextHarness.ts) | Edit | Add `formatPedagogyForInstructions(profile, proficiency, dueLexicalItems, activeBriefing)` with strict token budget (~300 tokens max) covering: CEFR `i+1` adaptation directive, learner interests/occupation/goal, correction style, top 3 active recurring errors, 2–3 due SRS phrases, and active briefing comprehension follow-up. |
| [`packages/core/src/realtime/protocol.ts`](/Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts) | Edit | 1. Add `update_learner_profile` and `generate_listening_briefing` to `REALTIME_TOOLS`, `RealtimeToolCall`, and `parseToolCallEvent`.<br/>2. Extend `buildInstructions(learningLanguage, memory, scene, pedagogy?)` and `buildSessionUpdateEvent(config, learningLanguage, memory, scene, voiceOverride?, pedagogy?)` (all new params optional for full backward compatibility).<br/>3. Ignore synthetic `[Briefing ...]` cues in `applyRealtimeEventToMessages` alongside `[Scene ...]`. |
| [`packages/core/src/agents/phraseMapper.ts`](/Users/ramon/src/openspeak/packages/core/src/agents/phraseMapper.ts) | Edit | Add optional `messageId?: string` arg to `mapMessagePhrases(...)` and forward it to `POST /map-phrases` so DO persists phrases directly onto `openspeak_messages`. |
| [`packages/core/src/sync/doClient.ts`](/Users/ramon/src/openspeak/packages/core/src/sync/doClient.ts) | Edit | 1. Update `RemoteStatePayload` & `fetchStateFromDO` to hydrate `profile`, `proficiencyByLanguage`, `lexicalItems`, `activeBriefing`, `pedagogyVersion`.<br/>2. Update `syncMessageToDO` to send `languageKey` and return `{ ok: boolean; pedagogyVersion?: number }`.<br/>3. Add `fetchPedagogyFromDO`, `patchLearnerProfileOnDO`, `captureLexicalItemOnDO`, `generateBriefingOnDO`, `markBriefingListenedOnDO`, `fetchBriefingAudioUrl`, `fetchBriefingAudioArrayBuffer`, `triggerProficiencyAssessmentOnDO`. |
| [`packages/core/src/index.ts`](/Users/ramon/src/openspeak/packages/core/src/index.ts) & [`packages/core/package.json`](/Users/ramon/src/openspeak/packages/core/package.json) | Edit | Export `./pedagogy/proficiency` and `./pedagogy/srs`. |
| `src/pedagogy/proficiency.ts` & `src/pedagogy/srs.ts` | **New** | 1-line re-export shims matching existing `src/` pattern so `mobile/` and Jest resolve cleanly. |

### 4.2 `worker/src/` (`OpenSpeakDO` & `cloudflare.config.ts`)

| File | Action | Concrete Changes |
|---|---|---|
| [`worker/cloudflare.config.ts`](/Users/ramon/src/openspeak/worker/cloudflare.config.ts) | Edit | Add `OPENAI_TTS_MODEL: bindings.text("gpt-4o-mini-tts")` and `OPENSPEAK_ASSESS_EVERY_N_TURNS: bindings.text("6")`. |
| [`worker/src/types.ts`](/Users/ramon/src/openspeak/worker/src/types.ts) | Edit | Reconcile `ConversationMemory` & `PhraseSegment` drift with `@openspeak/core`; add `LearnerProfile`, `LanguageProficiency`, `LexicalItem`, `ListeningBriefing`, `PedagogySnapshot`; extend `OpenSpeakState`. |
| `worker/src/pedagogy/schema.ts` | **New** | Idempotent SQLite table initialization for `openspeak_proficiency`, `openspeak_proficiency_history`, `openspeak_learner_profile`, `openspeak_islands`, `openspeak_lexical_items`, `openspeak_briefings`, `openspeak_briefing_audio` + safe `PRAGMA table_info` migration adding `language_key` to `openspeak_messages`. Includes `getPedagogyVersion` / `bumpPedagogyVersion` helpers. |
| `worker/src/pedagogy/proficiencyAgent.ts` | **New** | `pi-durable` extension (`openspeak.proficiency`) with `section("current_proficiency")` + `defineTool("commit_proficiency_assessment")`, hysteresis update engine, `#ensureAssessorConversation`, `maybeEnqueueAssessment(...)`, and manual `runAssessmentNow(...)`. |
| `worker/src/pedagogy/srsStore.ts` | **New** | SQLite queries & FSRS-lite updates: `captureLexicalItem`, `recordProductionMatches`, `getDueLexicalItems`, `listLexicalItems`, `markInjected`. |
| `worker/src/pedagogy/briefingGenerator.ts` | **New** | Level-calibrated `i+1` narrow-listening script + inline phrase mapping via `gpt-6.2-sol`, OpenAI `/audio/speech` MP3 synthesis with CEFR speed & native accent instructions, proportional segment timestamps, SQLite storage + LRU audio pruning (keep latest 10), and HTTP Range audio response helper. |
| [`worker/src/index.ts`](/Users/ramon/src/openspeak/worker/src/index.ts) | Edit | 1. Register `proficiencyExtension` in `createRegistry()`.<br/>2. Initialize `#assessorConv` in constructor `blockConcurrencyWhile`.<br/>3. Wire `POST /state/message` to persist `language_key`, run fast lexical production check, increment `turns_since_assessment`, enqueue async `#assessorConv` run when threshold reached, and return `{ ok, id, pedagogyVersion }`.<br/>4. Extend `GET /state` with `profile`, `proficiencyByLanguage`, `lexicalItems`, `activeBriefing`, `pedagogyVersion`.<br/>5. Keep pedagogy intact on `POST /state/clear` unless `{ resetPedagogy: true }`.<br/>6. Add routes:<br/>- `GET /state/pedagogy`<br/>- `POST /profile`<br/>- `POST /proficiency/assess`<br/>- `POST /srs/capture`<br/>- `GET /srs/due`<br/>- `POST /briefings/generate`<br/>- `GET /briefings`<br/>- `POST /briefings/:id/listened`<br/>- `GET /briefings/:id/audio` (with `Range` header support). |

### 4.3 `desktop/src/`, `mobile/`, & `src/components/` (Playful Minimal Risograph UI)

**Design Principle:** Strictly preserve OpenSpeak's single-chat Risograph storybook aesthetic (`#FAF4E8` dotted paper, `2px` `#1C1917` ink borders, offset hard shadows, Coral/Sun/Mint/Cobalt/Blush accents). **No tabs, no multi-page dashboard, no flashcard deck view, no charts wall.**

| File | Action | Concrete Changes |
|---|---|---|
| [`desktop/src/webrtc/realtimeClient.ts`](/Users/ramon/src/openspeak/desktop/src/webrtc/realtimeClient.ts) & [`mobile/src/ExpoRealtimeBridge.tsx`](/Users/ramon/src/openspeak/mobile/src/ExpoRealtimeBridge.tsx) & [`src/realtime/client.ts`](/Users/ramon/src/openspeak/src/realtime/client.ts) | Edit | Extend `ConnectContext` and `updateInstructions(...)` to accept `pedagogy` (`profile`, `proficiency`, `dueLexicalItems`, `activeBriefing`) and pass it to `buildInstructions` / `buildSessionUpdateEvent`. Add `sendBriefingDiscussionCue(briefing)` so tapping "Discuss" on a finished briefing cues the voice tutor smoothly. |
| [`desktop/src/components/ChatView.tsx`](/Users/ramon/src/openspeak/desktop/src/components/ChatView.tsx) & [`src/components/ChatView.tsx`](/Users/ramon/src/openspeak/src/components/ChatView.tsx) | Edit | Add `onPhraseHold?: (message: ChatMessage, segment: PhraseSegment) => void` triggered when the press-and-hold popover activates. Render a tiny subtle mint pill (`✦ Practicing`) inside the existing popover/tooltip confirming stealth SRS capture without any extra button or friction. |
| `desktop/src/components/BriefingCard.tsx` & `src/components/BriefingCard.tsx` | **New** | Compact dismissible Risograph card (exact same slot & visual weight as `SceneStage`):<br/>- Header: Title + CEFR `i+1` sticker (`B1+`) + Hide button.<br/>- Player bar: chunky Coral Play/Pause pill, `0.85x / 1.0x` toggle, slim ink-bordered scrubber bar, and "Talk about it" button.<br/>- Scrollable synced transcript (max-height ~140px): active segment highlighted in warm Sun tint; every phrase is press-and-hold clickable via the exact same phrase popover + stealth SRS capture!<br/>- Audio playback: HTML5 `<audio>` blob URL in Desktop; `expo-audio` (`useAudioPlayer`) with auth-fetched local cache file via `expo-file-system` in Mobile (zero new dependencies!). |
| [`desktop/src/components/SettingsModal.tsx`](/Users/ramon/src/openspeak/desktop/src/components/SettingsModal.tsx) & [`src/components/SettingsModal.tsx`](/Users/ramon/src/openspeak/src/components/SettingsModal.tsx) | Edit | Add ONE compact Risograph card **"My Learning & Profile"** (top of sheet, below Account):<br/>- Active language CEFR badge + confidence tag + 5 slim ink-bordered sub-skill bars (Fluency, Vocab, Grammar, Listening, Pragmatics) + up to 3 Can-Do milestone chips + stealth SRS summary (`14 phrases · 3 due`).<br/>- Compact editable "About You" form: Occupation, Interests chip row (`+ add` / tap `×` to remove), Goal for active language, Correction style pills (`Gentle`, `Direct`, `Flow`), and optional "Initial Level" override when confidence is low.<br/>- Compact row of other practiced language badges (`Spanish · A2`). |
| [`desktop/src/App.tsx`](/Users/ramon/src/openspeak/desktop/src/App.tsx) & [`mobile/App.tsx`](/Users/ramon/src/openspeak/mobile/App.tsx) & [`desktop/src/styles.css`](/Users/ramon/src/openspeak/desktop/src/styles.css) | Edit | 1. **Header pill**: Show `Japanese · B1` when proficiency exists (tapping opens Settings).<br/>2. **Tool call handlers**: Wire `update_learner_profile` and `generate_listening_briefing` in `handleToolCall`.<br/>3. **Stealth SRS wiring**: Connect `ChatView` / `BriefingCard` `onPhraseHold` + `interact_scene_item(mark_learned)` → `captureLexicalItemOnDO` + live `updateInstructions`.<br/>4. **Zero-polling `pedagogyVersion` sync**: When `syncMessageToDO` returns a newer `pedagogyVersion`, call `fetchPedagogyFromDO`, merge into `chat`, and push `updateInstructions` if connected.<br/>5. **One-tap Narrow Listening trigger**: Add a compact `🎧 Story` pill button in the empty state / beside `Listen` (only when `learningLanguage` is set) that calls `generateBriefingOnDO` using the user's top interest/island. |
| [`mobile/src/expoStorage.ts`](/Users/ramon/src/openspeak/mobile/src/expoStorage.ts) & [`App.tsx`](/Users/ramon/src/openspeak/App.tsx) | Edit | Default-fill new `ChatState` fields (`profile`, `proficiencyByLanguage`, `lexicalItems`, `activeBriefing`, `pedagogyVersion`) on local JSON hydration so older local files load cleanly. |

---

## 5. Parallel Implementation Slices (Zero-Merge-Conflict Fan-Out Plan)

To maximize implementation velocity with zero merge conflicts across subagents, structure execution into **3 waves**:

```mermaid
flowchart TD
  W1["Wave 1: Slice 1<br/>@openspeak/core + src/ shims + Jest unit tests"]
  W2A["Wave 2A: Worker Pedagogy Core<br/>worker/src/types.ts + schema.ts + proficiencyAgent.ts + srsStore.ts"]
  W2B["Wave 2B: Worker Briefing & TTS<br/>worker/src/pedagogy/briefingGenerator.ts"]
  W2C["Wave 2C: Electron Desktop UI<br/>desktop/src/**"]
  W2D["Wave 2D: Expo Mobile & Shared RN UI<br/>mobile/** + src/components/** + src/realtime/client.ts + App.tsx"]
  W3["Wave 3: Slice 3<br/>worker/src/index.ts + cloudflare.config.ts + full E2E verification"]

  W1 --> W2A
  W1 --> W2B
  W1 --> W2C
  W1 --> W2D
  W2A --> W3
  W2B --> W3
  W2C --> W3
  W2D --> W3
```

### File Ownership Matrix (Strict Disjointness)

| Wave | Slice | Exclusive Owned Paths | Verification Gate |
|---|---|---|---|
| **Wave 1** | **Slice 1: Core Contracts & Pure Pedagogy** | `packages/core/src/**`, `packages/core/package.json`, `src/{pedagogy,agents,config,harness,realtime/protocol,sync,types}*`, `__tests__/**` | `pnpm --filter @openspeak/core typecheck && pnpm test` (includes hysteresis, FSRS-lite, prompt builder, and new tool-call parser tests) |
| **Wave 2** *(parallel)* | **Slice 2A: DO Schema, Assessor (`pi-durable`) & SRS Store** | `worker/src/types.ts`, `worker/src/pedagogy/schema.ts`, `worker/src/pedagogy/proficiencyAgent.ts`, `worker/src/pedagogy/srsStore.ts`, `worker/test/pedagogy.test.ts` | Unit/DO-mock tests for schema migrations, hysteresis commits, `pi-durable` tool validation, and stealth SRS capture/production |
| **Wave 2** *(parallel)* | **Slice 2B: Narrow Listening Briefing & TTS Generator** | `worker/src/pedagogy/briefingGenerator.ts`, `worker/test/briefings.test.ts` | Unit tests for `i+1` prompt construction, segment timestamp allocation, MP3 Range response helper, and LRU audio pruning |
| **Wave 2** *(parallel)* | **Slice 2C: Electron Desktop Companion** | `desktop/src/**` | `pnpm --filter openspeak-desktop typecheck && pnpm --filter openspeak-desktop build` |
| **Wave 2** *(parallel)* | **Slice 2D: Expo Mobile & Shared RN Components** | `mobile/**`, `src/components/**`, `src/realtime/client.ts`, `App.tsx` | `pnpm --dir mobile typecheck && pnpm typecheck` |
| **Wave 3** | **Slice 3: Worker Router Integration & Full Verification** | `worker/src/index.ts`, `worker/cloudflare.config.ts`, `worker/test/index.test.ts` | `pnpm --dir worker typecheck && pnpm --dir worker test && pnpm test && pnpm typecheck && pnpm --filter openspeak-desktop build` |

### Why This Fan-Out Works Cleanly
- **Wave 1 locks all TypeScript interfaces, HTTP endpoints, JSON payloads, and pure algorithms first** (~15 min), so Waves 2A–2D never guess field names or endpoint paths.
- **Wave 2 fans out 4 agents simultaneously with 0 shared files**: `worker/src/index.ts` is intentionally untouched during Wave 2 so Slices 2A and 2B build clean, self-contained modules with dependency injection (`sql`, `env`, `harness`), then Wave 3 wires them into `OpenSpeakDO` in a single ~150-line integration diff.
- **Independent rollback & incremental shipping**: Even if `briefingGenerator` TTS takes extra tuning, Proficiency + Learner Profile + Stealth SRS can ship independently without coupling.

---

## 6. Key Edge Cases & Operational Guardrails

1. **Realtime Instruction Token Budget**: Keep the combined `memory + pedagogy` suffix under **~450 tokens** (`memory <= 150`, `proficiency + errors <= 100`, `profile <= 80`, `due SRS (max 3) <= 70`, `active scene/briefing <= 50`) so `gpt-realtime-2.1` maintains crisp low-latency turn-taking and never drops its `ONLY speak <targetLanguage>` constraint.
2. **Audio Playback Auth on iOS (`expo-audio`)**: `AVPlayer` cannot easily attach custom `Authorization: Bearer` headers to streaming URLs. On Mobile, fetch `GET /briefings/:id/audio` with `buildServerHeaders()`, write to `new File(Paths.cache, \`briefing-${id}.mp3\`)` via `expo-file-system`, and pass the local `file://` URI to `expo-audio` — clean, offline-replayable, and avoids token-in-query-string leaks. On Desktop, fetch as `Blob` and use `URL.createObjectURL(blob)` (revoking on unmount).
3. **Multi-Language Switch Mid-Session**: When `set_learning_language` fires, immediately swap the injected `proficiency` and `dueLexicalItems` to `normalizeLanguageKey(nextLanguage)` before reconnecting or sending `session.update`, so Spanish due phrases never leak into a Japanese session.
4. **Ambient Privacy & Noise**: Only run `turns_since_assessment` on `role === 'user'` turns (never `role === 'ambient'` TV speech!) so overheard TV dialogue cannot inflate or distort the learner's CEFR score.
5. **Graceful Degradation in Direct Mode (No Cloudflare Worker)**: When `tokenServerUrl` is empty, local pure helpers in `@openspeak/core/pedagogy/{proficiency,srs}` still handle local profile edits, local stealth SRS capture/selection, and prompt injection from local `ChatState`, while server-backed async `pi-durable` assessment & cached MP3 briefings activate automatically when signed into `OpenSpeakDO`.
