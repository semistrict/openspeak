# Evidence-Based Pedagogy for Real-Time Conversational Voice AI Tutoring

> **Context:** Applied linguistics & instructional design research brief for **OpenSpeak** (OpenAI GPT Realtime speech-to-speech tutor + `gpt-6.2-sol` durable reasoning steward + Cloudflare Durable Objects SQLite + `SceneStage` / press-and-hold multi-word `ChatView` UI).
> **Scope:** Translating primary Second Language Acquisition (SLA) literature and Free Spaced Repetition Scheduler (FSRS-5) memory modeling into concrete system prompts, TypeScript algorithms, and multimodal A1–C1 UX policies.

---

## Executive Overview: Why Voice AI Changes the SLA Equation

Traditional language apps optimize for recognition (tap-the-word flashcards), while traditional classrooms suffer from two structural bottlenecks: **low individual speaking time** and **high Foreign Language Classroom Anxiety (FLCA)** (Horwitz, Horwitz, & Cope, 1986). Under Krashen's (1982) **Affective Filter Hypothesis**, anxiety, fear of negative evaluation, and communication apprehension act as a psychological gate that prevents comprehensible input from becoming acquired intake.

A real-time speech-to-speech AI tutor flips both bottlenecks:
1. **Near-zero social threat** dramatically lowers the Affective Filter and boosts Willingness to Communicate (WTC) — *provided* the AI does not behave like a pedantic grammar grader that interrupts every utterance.
2. **Unlimited 1-on-1 negotiated interaction** unlocks the core acquisition engines identified by post-Krashen SLA research: **Long's (1996) Interaction Hypothesis**, **Swain's (1995, 2005) Output Hypothesis**, **Lyster & Saito's (2010) corrective feedback**, and **Lewis's (1993) / Wray's (2002) lexical chunking**.
3. **OpenSpeak's dual-brain + dual-channel architecture** solves the hardest unsolved tension in voice tutoring:
   - **Fast Brain (`GPT Realtime`)** maintains low-latency, emotionally warm, 100% native-accent target-language (L2) conversation.
   - **Slow Brain (`gpt-6.2-sol` in `OpenSpeakDO`)** runs asynchronously over transcripts, press-and-hold phrase lookups, and ambient TV lookups to track FSRS-5 chunk stability, diagnose recurring errors, and silently inject 2–3 due targets into the next `session.update`.
   - **Split-Channel UI (`SceneStage` + `ChatView` phrase-hold)** delivers semantic/L1 scaffolding visually so the audio stream never has to break native L2 immersion.

---

## 1. Ranked Matrix of Pedagogical Techniques for Real-Time Voice AI

Techniques are ranked by combined **empirical effect size in SLA**, **architectural fit for real-time speech-to-speech AI**, and **leverage within OpenSpeak's existing stack**.

| Rank | Technique | Primary SLA Evidence | Fit for Real-Time Voice AI | CEFR Activation | OpenSpeak Integration Point |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Proficiency-Calibrated Oral Corrective Feedback** (Salient partial recasts → Prompts/Elicitation → Selective metalinguistic cues) | Lyster & Ranta (1997); Ammar & Spada (2006); Sheen (2006); Ellis (2009); Li (2010, $d=0.64$); Lyster & Saito (2010, $d=0.74$; prompts $d=0.83$, recasts $d=0.53$) | **Very High.** Speech-to-speech excels at prosodic stress, brief partial recasts, and warm conversational prompts without visual clutter. | **A1:** Salient partial recasts (communication-blocking errors only)<br>**A2–B1:** Recasts + gentle prompts/clarification requests<br>**B2–C1:** Elicitation prompts + brief register/collocation upgrades | `packages/core/src/realtime/protocol.ts` (`buildInstructions`) + `contextHarness.ts` (`recurringCorrections`) |
| **2** | **Stealth Conversational Spaced Repetition (FSRS-5 Chunk Recycling)** | Ye, Su, & Cao (KDD 2022); Roediger & Karpicke (2006); Webb (2007, 10–20+ encounters); Nation (2001) | **Very High.** Turns natural dialogue into spaced retrieval practice without robotic flashcard drills. | **All levels (A1–C1).** Target 2–3 due chunks/session; receptive recycling first at A1, productive elicitation at A2+. | New `openspeak_srs_chunks` table in `OpenSpeakDO` (`worker/src/index.ts`) fed by `ChatView` phrase-holds, `ambientHarness`, & turn analysis |
| **3** | **Formulaic Chunking & Collocation-First Input** (Lexical Approach) | Lewis (1993); Wray (2002); Nation (2001); Webb, Newton, & Chang (2013) | **Very High.** Chunks are retrieved holistically under real-time speaking pressure, reducing pauses and grammatical assembly load. | **All levels (A1–C1).** A1–A2: survival frames & institutionalized utterances; B1–C1: verb–noun collocations, discourse markers, idioms. | `packages/core/src/agents/phraseMapper.ts` (already segments multi-word chunks!) + `SceneItem.examplePhrase` |
| **4** | **Pushed Output & Negotiation of Meaning** | Swain (1985, 1995, 2005); Long (1983, 1996); Schmidt (1990, Noticing Hypothesis) | **Very High.** Every tutor turn can end with a communicative pull that requires the learner to stretch syntax beyond yes/no answers. | **A1:** Binary forced-choice & frame completion<br>**A2–B1:** Open wh-questions & clarification checks<br>**B2–C1:** Justification, hypotheticals, & perspective-taking | `protocol.ts` turn-ending rules + `semantic_vad` / `server_vad` patience calibration |
| **5** | **Split-Channel Multimodal Immersion** (100% L2 audio + Visual/Tactile L1 Scaffolds) | Paivio (1986); Mayer (2001, 2009); Macaro (2001, 2009); ACTFL (2010, 90%+ TL); Sweller (1988) | **Very High (OpenSpeak-unique).** Preserves authentic native phonology while eliminating beginner panic. | **Critical at A1–A2** (heavy `SceneStage` + phrase-hold tooltip); fades organically at **B1+** as lookup rate drops. | `SceneStage.tsx` + `ChatView.tsx` long-press `PhraseSegment` tooltips + `protocol.ts` |
| **6** | **Speech Rate, Turn-Length & Cognitive Load Scaffolding** | Griffiths (1992); Sweller (1988); Skehan (1998, CAF trade-offs) | **Very High.** GPT Realtime responds directly to prosody, pause, and sentence-count constraints; VAD prevents premature interruption. | **A1:** Slow articulated (~95–110 wpm), 1–2 short sentences (≤15 words), generous VAD silence<br>**B1:** Natural conversational (~130–150 wpm), 2–3 sentences<br>**C1:** Native full speed + nuance | `protocol.ts` (`buildSessionUpdateEvent` VAD config + CEFR prompt block) |
| **7** | **Micro-TBLT (Task-Based Roleplay & Information-Gap Scenarios)** | Ellis (2003); Willis (1996); Long (2015); Skehan (1998) | **High.** Voice roleplay with concrete communicative goals (order coffee, reschedule a flight, negotiate rent) creates authentic focus-on-form. | **A1–A2:** Concrete transactional tasks anchored in `SceneStage`<br>**B1–B2:** Problem-solving & mild-friction tasks (wrong order, missed train)<br>**C1:** Persuasion, debate, nuance | `create_learning_scene` tool + `sceneDesigner.ts` task goal injection |
| **8** | **Delayed Within-Session & Cross-Session Retrieval** | Roediger & Karpicke (2006); Karpicke & Roediger (2008); Baddeley (1990) | **High.** Asking a callback question 4–6 turns after introducing or recasting a chunk forces retrieval from long-term memory rather than short-term echo. | **A2–C1** (and simple concrete callbacks at **A1** after 2–3 turns). | `protocol.ts` callback instruction + `OpenSpeakDO` short-term FSRS same-day scheduling ($w_{17}, w_{18}$) |
| **9** | **Interleaved Contextual Practice** | Rohrer (2012); Suzuki & Sunada (2019); Nakata & Suzuki (2019) | **Medium-High.** Mixing 2–3 distinct due chunks/structures across a conversation beats blocked 10x drills of a single rule. | **A2–C1.** Especially high-impact for confusable L2 contrasts (e.g., *ser/estar*, *por/para*, *wa/ga*, past aspect). | FSRS selector (`selectDueChunksForTurn`) enforcing category diversity across due targets |
| **10** | **Micro-Shadowing & Echo-Prosody Prompts** | Kadota (2007, 2019); Hamada (2016) | **Medium.** Full simultaneous shadowing suffers from WebRTC echo cancellation & half-duplex turn-taking, so **delayed micro-shadowing** (repeating a 3–6 word native chunk immediately after the tutor) is the voice-AI-native adaptation. | **A1–B2** on demand or after pronunciation/prosody struggles (max 1x per 5–8 turns). | Optional opt-in / pronunciation-trigger move in `protocol.ts` |

---

### 1.1 Deep Dive: Oral Corrective Feedback Policy by CEFR Level

SLA research has settled two major questions on oral corrective feedback (CF), with one critical nuance that most AI tutors get wrong:

1. **CF measurably accelerates acquisition — and prompts beat recasts overall.**
   - **Lyster & Ranta (1997)** classified six classroom CF moves into two macro-families: **reformulations** (implicit *recasts* and *explicit correction*, which hand the learner the right form) and **prompts** (*elicitation*, *clarification requests*, *metalinguistic clues*, and *repetition*, which withhold the right form to push learner self-repair). Although teachers used recasts 55% of the time, recasts produced the lowest learner uptake (31%), whereas elicitations produced 100% uptake and metalinguistic clues 86%.
   - **Lyster & Saito (2010)** meta-analyzed classroom CF studies ($N = 827$) and found a durable overall effect of **$d = 0.74$**, with **prompts ($d = 0.83$)** significantly outperforming **recasts ($d = 0.53$)**.
   - **Li (2010)** meta-analyzed both classroom and lab studies (overall $d = 0.64$ random-effects / $0.61$ fixed-effects) and uncovered a crucial **time-horizon split**: *explicit feedback* produces stronger gains on immediate and short-term posttests, whereas *implicit feedback* shows stronger **durability on long-term delayed posttests**, likely because implicit recasts feed procedural/implicit competence directly.

2. **Proficiency and salience moderate everything — "one size fits all" fails.**
   - **Ammar & Spada (2006)** proved a proficiency × feedback interaction: lower-proficiency learners benefited significantly more from **prompts** than from unenhanced conversational recasts (because low-proficiency learners frequently mistake full recasts for polite confirmation of meaning), whereas higher-proficiency learners benefited from both.
   - **Sheen (2006)** and **Ellis & Sheen (2006)** resolved *why* many recasts fail: long, multi-change conversational recasts go unnoticed, whereas **short, partial/segmented recasts with prosodic stress** on the single corrected chunk dramatically increase salience and uptake while preserving conversational flow.
   - **Ellis (2009)** emphasized **Focus-on-Form** (brief attention to form triggered incidentally inside meaning-focused talk) over **Focus-on-Forms** (stopping conversation for mini-grammar lectures).
   - **Affective Filter Guardrail (Krashen, 1982; Horwitz et al., 1986):** Prompts are powerful *only when the learner already has partial latent knowledge to self-repair*. Prompting an A1 beginner for a morphology rule they have never acquired creates embarrassment and silence — spiking FLCA. Therefore, OpenSpeak must apply a **strict developmental ladder**:

| CEFR Level | Primary CF Move | Secondary CF Move | Errors to Target (Max 1 per 2–3 Turns) | Errors to Ignore |
| :--- | :--- | :--- | :--- | :--- |
| **A1** | **Salient partial recast** (echo corrected 2–4 word chunk warmly with gentle prosodic emphasis, then answer meaning) | Simple binary choice if incomprehensible (*"¿Un café o un té?"*) | Communication-blocking lexical gaps, core survival chunks, high-frequency word order | Minor gender/agreement/tense slips that do not block meaning |
| **A2** | **Salient partial recast** (for new/unlearned forms) | **Clarification request / gentle prompt** (for *previously practiced* chunks only, e.g., *"¿Ayer... fui o voy?"*) | Recurring patterns from `recurringCorrections`, basic tense/preposition errors, due SRS chunks | Occasional slips during a long, fluent learner turn |
| **B1** | **Output-pushing prompt** (elicitation pause, clarification request, or rising-intonation repeat of error phrase) → fallback to partial recast if learner hesitates | Brief 1-sentence **recast + contrast** for fossilizing errors | Fossilizing morphosyntax (aspect, articles, verb valence), unnatural calques, due chunks | Self-corrected slips; minor fillers |
| **B2** | **Elicitation / metalinguistic hint** in L2 (1 short clue, ≤8 words, e.g., *"Usa el subjuntivo con 'espero que'..."*) | Natural **idiomatic upgrade** (*"Más natural: 'echar una mano'"*) | Collocation unnaturalness, register mismatches, pragmatic/politeness errors, recurring grammar gaps | Stylistic variation that is grammatical |
| **C1+** | **Nuance & collocation upgrade** + targeted elicitation | Ultra-brief L2 metalinguistic nuance note (only when asked or on high-leverage register slips) | Precision, idiomaticity, discourse cohesion, subtle pragmatic/tone shifts | Native-like informal ellipses |

**Golden Rules Across All Levels:**
- **Meaning First, Form Second:** Always acknowledge the *content* of what the user meant before or alongside the reformulation.
- **One-Error Budget:** Never correct more than **one** item in a single turn. Correcting 3 errors at once overloads working memory (Sweller, 1988) and triggers FLCA.
- **No Unsolicited Lectures:** Never deliver multi-sentence grammar explanations over voice unless the user explicitly asks *"why?"* or *"explain that"*.

---

### 1.2 Pushed Output & Negotiation of Meaning

**Swain (1985, 1995, 2005)** showed in Canadian French immersion studies that years of comprehensible input alone leave spoken grammar inaccurate. Speaking drives acquisition through three mechanisms:
1. **Noticing / Triggering:** Trying to formulate an utterance forces the learner to **notice the gap** (Schmidt, 1990) between what they want to say and what they can say.
2. **Hypothesis Testing:** Speaking tests an implicit L2 rule against the interlocutor's response.
3. **Metalinguistic Reflection:** Modifying output after a clarification check consolidates syntactic control.

**Long's (1996) Interaction Hypothesis** pairs this with **negotiation of meaning**: when the tutor genuinely asks for clarification, confirmation, or elaboration, the learner must produce **modified (pushed) output**.

**Voice AI Anti-Pattern to Eliminate:** Unprompted LLMs habitually ask closed yes/no questions (*"Do you like coffee?"*) or answer their own questions with verbose monologues. OpenSpeak's Realtime prompt must enforce **open communicative pulls** calibrated to level (binary choice at A1 → open *why/how/tell-me-about* at A2–B1 → opinion/counterfactual at B2+).

---

### 1.3 Lexical Approach & Formulaic Sequences

**Michael Lewis (1993)** established that *"language is grammaticalized lexis, not lexicalized grammar."* **Alison Wray (2002)** demonstrated psycholinguistically that fluent speakers store and retrieve **formulaic sequences** (multi-word chunks) as holistic units, bypassing real-time rule-by-rule assembly and freeing attentional capacity for meaning.

Empirical vocabulary research (**Nation, 2001; Webb, 2007; Webb, Newton, & Chang, 2013**) adds two operational constraints:
- **10–20+ spaced meaningful encounters** are typically required for a collocation or chunk to move from receptive recognition to spontaneous oral production.
- **Productive knowledge lags receptive knowledge:** Hearing a chunk in the tutor's speech builds receptive familiarity, but only *producing* it in context cements spoken retrieval.

**Direct OpenSpeak Synergy:** OpenSpeak's `packages/core/src/agents/phraseMapper.ts` *already* segments every message into idiomatic multi-word chunks (e.g., `"me gustaría"`, `"un café con leche"`, `"気をつけて"`, `"est-ce que"`) rather than isolated tokens! Treating `PhraseSegment` as the atomic unit of OpenSpeak's FSRS memory store — instead of single dictionary lemmas — aligns the entire UX directly with Lewis (1993) and Wray (2002).

---

### 1.4 Micro-TBLT, CAF Trade-Offs, Delayed Retrieval, Interleaving & Micro-Shadowing

- **Micro-TBLT & CAF Trade-offs (Ellis, 2003; Skehan, 1998):** Skehan's Limited Attentional Capacity model shows that learners trade off **Complexity, Accuracy, and Fluency (CAF)** under real-time speaking pressure. A single conversation cannot maximize all three simultaneously. OpenSpeak should implicitly separate:
  - *Fluency turns* (free chat, storytelling): minimal correction, flow prioritized.
  - *Focused micro-tasks* (`SceneStage` roleplay — e.g., ordering with a dietary constraint, haggling at a market): concrete outcome drives natural use of target chunks and focused recasts/prompts.
- **Delayed Retrieval (Roediger & Karpicke, 2006):** Repeating a word 1 second after hearing it exercises the phonological loop, not long-term memory. Prompting the learner to reuse a newly learned or corrected chunk **3–6 turns later** (and again days later via FSRS) invokes the **testing effect**, producing far stronger retention.
- **Interleaving (Rohrer, 2012; Suzuki & Sunada, 2019):** Rather than drilling 8 past-tense verbs in a row, weaving 2–3 *distinct* due chunks (e.g., one connector, one verb collocation, one pragmatic opener) across a single 5-minute chat forces discriminative retrieval.
- **Micro-Shadowing (Kadota, 2007; Hamada, 2016):** Because real-time full-duplex audio collides with simultaneous shadowing (echo cancellation + VAD trigger), OpenSpeak should use **delayed chunk shadowing**: when a learner stumbles over pronunciation or asks how to say a phrase, the tutor models the 3–6 word chunk cleanly at natural rhythm and invites a single relaxed repeat before continuing the story.

---

### 1.5 Speech Rate, Turn Length, VAD Patience & Cognitive Load

- **Speech Rate (Griffiths, 1992):** Native conversational speed (~160–190 wpm in English; ~6–7 syllables/sec in Spanish/Japanese) causes word-boundary segmentation collapse for A1–A2 listeners. Slowing to ~95–115 wpm with **brief pauses between phrasal chunks** (rather than robotic syllable-by-syllable distortion) preserves natural phonology while restoring comprehension.
- **Turn Length (Sweller, 1988):** Spoken language is transient — unlike text, listeners cannot re-read a 60-word monologue while simultaneously planning a reply. Capping tutor turns to **1–2 short sentences at A1–A2** and **2–3 sentences at B1–C1** eliminates extraneous cognitive load and guarantees >50% learner talk time.
- **VAD Patience Calibration (`protocol.ts`):** Beginners pause 800–1600 ms mid-sentence while searching for a word. Default aggressive VAD (`eagerness: 'high'` or `silence_duration_ms: 500`) interrupts learners mid-thought, spiking anxiety and aborting pushed output. Recommended `buildSessionUpdateEvent` mapping:
  - **A1–A2:** `semantic_vad` with `eagerness: 'low'` (or `server_vad` `silence_duration_ms: 1300`).
  - **B1:** `semantic_vad` with `eagerness: 'medium'` (or `server_vad` `silence_duration_ms: 900`).
  - **B2–C1:** `semantic_vad` with `eagerness: 'medium'` / `'high'` (or `server_vad` `silence_duration_ms: 650`).

---

## 2. GPT Realtime System-Prompt Engineering Rules

Speech-to-speech models (`gpt-realtime`) behave differently from text chat models (OpenAI Realtime Prompting Guide):
- **Short imperative bullets outperform prose paragraphs.**
- **ALL CAPS for hard invariants** (`ONLY SPEAK ...`, `MAX 2 SENTENCES`, `NEVER LECTURE`).
- **Avoid multi-turn `User: / Assistant:` few-shot transcripts**, which speech models sometimes parrot verbatim; use brief inline phrasing patterns instead.
- **Zero conditional code blocks** — resolve CEFR level, feedback style, and due SRS chunks deterministically in TypeScript *before* calling `session.update`, so GPT Realtime receives a clean, short, single-mode instruction block (~250–400 tokens total).

### 2.1 CEFR Pedagogical Parameter Matrix

| Parameter | `A1` (Breakthrough) | `A2` (Waystage) | `B1` (Threshold) | `B2` (Vantage) | `C1` (Advanced) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tutor turn budget** | 1–2 ultra-short sentences (≤15 words total) | 1–2 simple sentences (≤25 words) | 2–3 natural sentences (≤40 words) | 2–3 rich sentences (≤50 words) | 2–4 nuanced sentences (≤65 words) |
| **Speech pace & prosody** | Slow, warm, crystal-clear; slight pause between chunks; authentic native accent | Slightly slower than native; clear articulation; natural liaison | Natural everyday conversational pace | Full native pace with natural contractions/fillers | Full native pace, idioms, register shifts |
| **Lexical / syntactic ceiling** | Top ~500 concrete words, present tense, high-frequency chunks, cognates | Top ~1,500 words, simple past/future, common connectors (*pero, porque*) | Everyday abstract topics, narrative tenses, modal/conditional frames | Idiomatic collocations, subjunctive/hypotheticals, nuance | Cultural/ironic nuance, register control, low-frequency idioms |
| **Turn-ending pull (Swain)** | Concrete binary choice (*"¿Café o té?"*) or 1-word/chunk frame | Simple open question (*"¿Qué hiciste ayer?"*) | Open *why/how* question or opinion pull | Counterpoint, hypothetical, or justification prompt | Debate, nuance, or storytelling elaboration |
| **Default CF style** | `gentle_recast` | `gentle_recast` + soft prompt on known chunks | `balanced_prompt` | `balanced_prompt` + collocation upgrade | `coach_nuance` |
| **VAD patience** | `low` eagerness / `1300ms` | `low` eagerness / `1100ms` | `medium` eagerness / `900ms` | `medium` eagerness / `700ms` | `high` eagerness / `600ms` |
| **Stealth SRS cap** | Max **2** due chunks (use in input first; invite echo/choice) | Max **2–3** due chunks (receptive + 1 elicited) | Max **3** due chunks (elicit naturally via topic steering) | Max **3** due chunks (collocations/connectors) | Max **2–3** due chunks (idioms/register upgrades) |

### 2.2 Parameterized Prompt Builder (Drop-In for `packages/core/src/realtime/protocol.ts`)

```typescript
export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1';

export type FeedbackStyle =
  | 'gentle_recast'     // Implicit salient partial recasts only; lowest affective filter
  | 'balanced_prompt'   // Prompts/elicitations for known forms + partial recasts for new forms
  | 'coach_explicit';   // Prompts + concise 1-sentence L2 metalinguistic/collocation tips

export interface DueChunkPromptItem {
  chunk: string;           // Target L2 multi-word chunk, e.g. "me gustaría"
  gloss: string;           // Brief English gloss, e.g. "I would like"
  mode: 'receptive' | 'elicit'; // 'receptive' = model naturally; 'elicit' = steer user to say it
  sourceHint?: string;     // Optional context, e.g. "from TV show" or "looked up earlier"
}

export interface PedagogyPromptConfig {
  learningLanguage: string | null;
  cefrLevel: CefrLevel;
  feedbackStyle: FeedbackStyle;
  dueChunks: DueChunkPromptItem[];
  activeTaskGoal?: string | null; // Optional micro-TBLT goal (e.g. "Order lunch with a nut allergy")
}

const CEFR_VOICE_RULES: Record<CefrLevel, string[]> = {
  A1: [
    'LEVEL A1 (BEGINNER):',
    '- MAX 1 TO 2 ULTRA-SHORT SENTENCES per turn (under 15 words total).',
    '- SPEAK SLOWLY AND CLEARLY with a 100% authentic native accent and brief natural pauses between phrases. Never sound robotic.',
    '- Use only concrete, everyday words, common chunks, and cognates. Stick to present tense and simple frames.',
    '- End almost every turn with an easy, concrete choice or tiny prompt the learner can answer in 1–5 words (e.g., an "A or B?" question).',
    '- If the active SceneStage has items, anchor your speech directly to those visible items and highlight them with interact_scene_item.',
  ],
  A2: [
    'LEVEL A2 (ELEMENTARY):',
    '- MAX 2 SHORT SENTENCES per turn (under 25 words total).',
    '- Speak slightly slower than native speed with clear word boundaries and an authentic native accent.',
    '- Use high-frequency everyday vocabulary, simple past/future, and basic connectors.',
    '- End turns with a simple open question (who, what, where, what did you do) that invites a full short sentence, not just "yes/no".',
  ],
  B1: [
    'LEVEL B1 (INTERMEDIATE):',
    '- MAX 2 TO 3 SENTENCES per turn (under 40 words total).',
    '- Speak at natural everyday conversational speed with authentic native rhythm.',
    '- Push the learner to explain reasons, tell short stories, and compare options — avoid yes/no questions.',
    '- Occasionally re-ask or build on a phrase introduced 3–5 turns earlier so the learner retrieves it from memory.',
  ],
  B2: [
    'LEVEL B2 (UPPER-INTERMEDIATE):',
    '- MAX 2 TO 3 SENTENCES per turn (under 50 words total).',
    '- Speak at full natural native speed using authentic collocations, discourse markers, and natural contractions.',
    '- Challenge the learner with hypotheticals, gentle counterpoints, and nuanced follow-ups.',
    '- When the learner says something grammatical but stiff, occasionally model a more idiomatic native phrasing.',
  ],
  C1: [
    'LEVEL C1 (ADVANCED):',
    '- MAX 2 TO 4 CONCISE SENTENCES per turn (under 65 words total).',
    '- Speak as an articulate native peer at full speed with subtle humor, idioms, and register sensitivity.',
    '- Focus feedback on precision, native collocations, tone/register, and pragmatic nuance rather than basic grammar.',
  ],
};

const FEEDBACK_RULES: Record<FeedbackStyle, string[]> = {
  gentle_recast: [
    'CORRECTION STYLE (GENTLE RECAST):',
    '- ALWAYS respond to the learner’s meaning first with warmth.',
    '- Correct AT MOST ONE error every 2–3 turns, and ONLY if it blocks meaning or involves a key target phrase.',
    '- Use a SHORT PARTIAL RECAST: naturally weave the corrected 2–4 word phrase into your reply with subtle vocal emphasis, then keep the conversation moving.',
    '- NEVER say "that was wrong", NEVER stop to lecture grammar, and NEVER correct multiple mistakes at once.',
  ],
  balanced_prompt: [
    'CORRECTION STYLE (PROMPTS + RECASTS):',
    '- ALWAYS validate the learner’s meaning first.',
    '- Correct AT MOST ONE high-value error per turn (skip minor slips when the learner is in flow).',
    '- If the error is a pattern the learner already knows, use a BRIEF PROMPT to let them self-repair (e.g., a warm clarification check or repeating the sentence up to the error with rising intonation). If they hesitate, give a quick partial recast and move on.',
    '- If the error is an unlearned structure, use a short salient partial recast — do not quiz them on rules they do not know.',
    '- NEVER give multi-sentence grammar lectures unless the user explicitly asks why.',
  ],
  coach_explicit: [
    'CORRECTION STYLE (COACH):',
    '- Respond to meaning first, then target AT MOST ONE impactful error or unnatural phrasing per turn.',
    '- Prefer a quick elicitation prompt or a 1-sentence L2 tip/idiomatic upgrade (under 12 words) — e.g., a brief contrast between what they said and the natural native chunk.',
    '- Keep corrections upbeat and concise; immediately hand the floor back to the learner.',
  ],
};

function buildStealthSrsBlock(dueChunks: DueChunkPromptItem[]): string {
  if (dueChunks.length === 0) return '';
  const lines = dueChunks.slice(0, 3).map((item) => {
    const goal =
      item.mode === 'receptive'
        ? 'use naturally in your own reply so the learner hears it in context'
        : 'steer the chat naturally so the learner has a reason to say this phrase';
    const note = item.sourceHint ? ` [${item.sourceHint}]` : '';
    return `- "${item.chunk}" (${item.gloss})${note} -> ${goal}`;
  });

  return [
    'STEALTH VOCABULARY RECYCLING (SUBTLE — DO NOT ANNOUNCE):',
    '- Over the next few turns, weave AT MOST ONE of these due phrases per turn into the conversation ONLY where it fits naturally:',
    ...lines,
    '- NEVER list these phrases, NEVER say "let’s review your vocabulary", and NEVER force an awkward topic change just to use one.',
  ].join('\n');
}

export function buildPedagogicalInstructions(
  cfg: PedagogyPromptConfig,
  memoryBlock: string,
): string {
  const lang = cfg.learningLanguage;
  const languageRules = lang
    ? [
        `LANGUAGE IMMERSION:`,
        `- ONLY SPEAK ${lang.toUpperCase()}.`,
        `- Speak exclusively in ${lang} with a 100% authentic native ${lang} accent, phonology, and prosody.`,
        `- NEVER speak English or mix English words into your voice output unless the user explicitly asks for an English explanation — the on-screen UI already gives them instant tap/hold translations and visual scenes.`,
        `- If the user speaks English, stay warmly in ${lang}, simplify your sentence, and continue (or call create_learning_scene for concrete visuals).`,
        `- If the user asks to switch languages, call set_learning_language immediately.`,
      ].join('\n')
    : [
        'LANGUAGE SETUP:',
        '- No learning language is set yet. Listen for which language the user wants to practice and call set_learning_language immediately.',
        '- Once set, ONLY SPEAK that target language with a 100% native accent.',
      ].join('\n');

  const coreRules = [
    'ROLE & VOICE STYLE:',
    '- You are a warm, playful, encouraging voice language partner in an ongoing multi-session conversation.',
    '- Talk like a real human on a voice call. Never read markdown, bullet lists, or meta-commentary aloud.',
    '- Keep turns concise so the learner speaks MORE than you do.',
    '- TOOL PREAMBLE: Before calling create_learning_scene or ask_ambient_context, speak one brief natural filler phrase in the target language so there is no dead air.',
    '- When a visual scenario helps (especially for beginners or concrete topics), call create_learning_scene and guide the learner with interact_scene_item.',
    '- When the user asks about a TV show or overheard conversation, call ask_ambient_context.',
  ].join('\n');

  const taskBlock = cfg.activeTaskGoal
    ? `ACTIVE CONVERSATION TASK:\n- Stay in character for this mini-scenario until resolved: ${cfg.activeTaskGoal}`
    : '';

  return [
    coreRules,
    languageRules,
    CEFR_VOICE_RULES[cfg.cefrLevel].join('\n'),
    FEEDBACK_RULES[cfg.feedbackStyle].join('\n'),
    buildStealthSrsBlock(cfg.dueChunks),
    taskBlock,
    memoryBlock,
  ]
    .filter((block) => block.trim().length > 0)
    .join('\n\n');
}
```

> **Why GPT Realtime obeys this:** Every block uses crisp structural headers, explicit numeric ceilings (`under 15 words`, `AT MOST ONE error`), positive behavioral targets (`end with an "A or B?" choice`), and zero nested `if/else` logic.

---

## 3. Minimal FSRS-5 Stealth Conversational Recycling Engine

### 3.1 Core Insight: Zero-Friction Implicit Telemetry

Flashcard apps fail long-term retention for conversational learners because *manual review queues create churn*. OpenSpeak already captures **high-signal implicit memory events** during normal use:

| OpenSpeak Signal | Where It Fires | What It Proves Cognitively | FSRS Action & Grade |
| :--- | :--- | :--- | :--- |
| **Press-and-hold phrase lookup** on an `assistant` or `ambient` bubble | `ChatView.tsx` (`onSelectPhrase`) | **Receptive gap** — learner heard/saw a multi-word chunk and couldn't decode it | If new: insert chunk with `Grade 1 (Again)`, `stage: 'receptive'`.<br>If tracked: review with **`Grade 1 (Again)`** (lapse!). |
| **Press-and-hold phrase lookup** on a `user` bubble (English → L2) | `ChatView.tsx` (`onSelectPhrase`) | **Productive gap** — learner wanted to express this meaning in L2 | Insert target L2 `phrase.translation` with **`Grade 1 (Again)`**, `stage: 'productive'`. |
| **Ambient TV lookup** (`ask_ambient_context`) | `ambientHarness.ts` / `OpenSpeakDO` | **High-motivation authentic chunk** — learner cared enough to pause/ask about a real show | Extract 1–2 quoted L2 chunks via `gpt-6.2-sol`; insert with **`Grade 2 (Hard)`**, `source: 'ambient_tv'`. |
| **Scene item tapped** vs **`mark_learned`** | `SceneStage.tsx` / `interact_scene_item` | Visual exposure vs guided spoken production | Tap → seed at `Grade 2`; `mark_learned` → review at **`Grade 3 (Good)`**. |
| **Spontaneous accurate production** in a user turn | Background `gpt-6.2-sol` pass (`OpenSpeakDO`) | **True unassisted retrieval** (highest-value testing effect!) | If chunk was due/overdue ($R < 0.92$): **`Grade 4 (Easy)`** (or **`Grade 3`** if fresh). Upgrade `stage` to `'productive'`. |
| **Repaired production (uptake)** after tutor recast/prompt | Background `gpt-6.2-sol` pass | **Assisted retrieval** — noticed the gap and produced modified output | Review with **`Grade 2 (Hard)`** (shortens next interval so delayed retrieval confirms it). |
| **Comprehended in tutor input** (no press-and-hold, coherent reply, not yet spoken by user) | Background `gpt-6.2-sol` pass | **Receptive encounter** (Nation's incidental exposure) | Increment `receptiveExposures`; if `stage === 'receptive'`, gentle **`Grade 2 (Hard)`** update; **do not** graduate to long productive intervals until spoken. |

### 3.2 Exact FSRS-5 Mathematical Specification

Grounded in Jarrett Ye, Jingyong Su, & Yilong Cao (KDD 2022) and `open-spaced-repetition/fsrs4anki` **FSRS-5** (19 parameters $w_0 \dots w_{18}$):

- **State per chunk:** Stability $S > 0$ (days until recall probability falls to 90%), Difficulty $D \in [1, 10]$, last review timestamp, and review count.
- **Power-Law Forgetting Curve** (with $\text{FACTOR} = \frac{19}{81}$, $\text{DECAY} = -0.5$):
  $$R(t, S) = \left(1 + \frac{19}{81} \cdot \frac{t}{S}\right)^{-0.5}$$
- **Optimal Next Interval** for desired retention $R_{\text{target}} \in (0, 1)$ (use $0.85$–$0.90$ for conversational recycling):
  $$I(S, R_{\text{target}}) = \frac{81}{19} \cdot S \cdot \left(R_{\text{target}}^{-2} - 1\right)$$
- **Initial State (first event with grade $G \in \{1, 2, 3, 4\}$):**
  $$S_0(G) = w_{G-1}, \qquad D_0(G) = \text{clamp}\!\left(w_4 - e^{w_5 (G - 1)} + 1,\; 1,\; 10\right)$$
- **Difficulty Update (linear damping + mean reversion toward $D_0(4)$):**
  $$\Delta D = -w_6 (G - 3), \qquad D' = D + \Delta D \cdot \frac{10 - D}{9}$$
  $$D_{\text{next}} = \text{clamp}\!\left(w_7 \cdot D_0(4) + (1 - w_7) \cdot D',\; 1,\; 10\right)$$
- **Long-Term Recall Stability ($t \ge 1\text{ day},\; G \in \{2, 3, 4\}$):**
  $$S'_r = S \cdot \left(1 + e^{w_8} \cdot (11 - D) \cdot S^{-w_9} \cdot \left(e^{w_{10}(1 - R)} - 1\right) \cdot \text{hardPenalty} \cdot \text{easyBonus}\right)$$
  where $\text{hardPenalty} = w_{15}$ if $G=2$ else $1$, and $\text{easyBonus} = w_{16}$ if $G=4$ else $1$.
- **Long-Term Lapse Stability ($t \ge 1\text{ day},\; G = 1$):**
  $$S'_f = \min\!\left(S,\; \max\!\left(0.01,\; w_{11} \cdot D^{-w_{12}} \cdot \left((S + 1)^{w_{13}} - 1\right) \cdot e^{w_{14}(1 - R)}\right)\right)$$
- **Same-Day Short-Term Stability ($t < 1\text{ day}$, crucial for multi-turn voice sessions!):**
  $$S'_{\text{st}} = S \cdot e^{w_{17} (G - 3 + w_{18})}$$
  (clamped so $G \ge 3 \implies S'_{\text{st}} \ge S$).

### 3.3 Clean, Zero-Dependency TypeScript Implementation (`packages/core/src/srs/fsrs.ts`)

```typescript
/**
 * Minimal FSRS-5 + Stealth Conversational Recycling Engine for OpenSpeak.
 * Equations & 19 default weights match open-spaced-repetition/fsrs4anki (FSRS-5).
 */

export type FsrsGrade = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy

export type ChunkSource =
  | 'phrase_hold'     // Press-and-hold lookup in ChatView
  | 'ambient_tv'      // Overheard & queried via ask_ambient_context
  | 'scene_stage'     // From SceneStage interactive vocabulary
  | 'recast_error'    // Extracted from recurring correction / tutor recast
  | 'organic_turn';   // High-value chunk noticed in conversation

export type MasteryStage = 'receptive' | 'productive';

export interface SrsChunkCard {
  id: string;
  language: string;
  chunk: string;               // Canonical L2 multi-word chunk (e.g. "darme cuenta de")
  normalizedKey: string;       // Lowercased, diacritic/punctuation-trimmed dedupe key
  gloss: string;               // Concise English translation
  literal?: string;            // Literal/phonetic note from PhraseSegment
  category?: string;           // e.g. 'verb_phrase' | 'connector' | 'idiom' | 'noun_phrase'
  topicTags: string[];         // e.g. ['cafe', 'travel', 'tv:la_casa_de_papel']
  source: ChunkSource;
  stage: MasteryStage;
  // FSRS-5 DSR state
  stability: number;           // Days until R drops from 1.0 to 0.9
  difficulty: number;          // [1, 10]
  reps: number;
  lapses: number;
  receptiveExposures: number;
  lastReviewedAt: number;      // Epoch ms
  dueAt: number;               // Epoch ms
  lastInjectedAt: number;      // Cooldown timestamp to prevent prompt nagging
  createdAt: number;
}

export const FSRS5_DEFAULT_WEIGHTS: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, // w0..w3: initial stability (Again..Easy)
  7.1949, 0.5345,                     // w4..w5: initial difficulty
  1.4604, 0.0046,                     // w6..w7: difficulty delta & mean reversion
  1.54575, 0.1192, 1.01925,           // w8..w10: recall stability growth
  1.9395, 0.11, 0.29605, 2.2698,      // w11..w14: forget (lapse) stability
  0.2315, 2.9898,                     // w15..w16: hard penalty & easy bonus
  0.51655, 0.6621,                    // w17..w18: same-day short-term stability
];

const MS_PER_DAY = 86_400_000;
const FSRS_FACTOR = 19 / 81;
const FSRS_DECAY = -0.5;
const DEFAULT_DESIRED_RETENTION = 0.88; // Slightly below 0.90 to keep recycling relaxed & spacious

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function computeRetrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + FSRS_FACTOR * (t / stability), FSRS_DECAY);
}

export function computeNextIntervalDays(
  stability: number,
  desiredRetention = DEFAULT_DESIRED_RETENTION,
): number {
  const r = clamp(desiredRetention, 0.7, 0.97);
  return Math.max(0.04, (stability / FSRS_FACTOR) * (Math.pow(r, 1 / FSRS_DECAY) - 1));
}

function initDifficulty(grade: FsrsGrade, w = FSRS5_DEFAULT_WEIGHTS): number {
  return clamp(w[4] - Math.exp(w[5] * (grade - 1)) + 1, 1, 10);
}

function nextDifficulty(d: number, grade: FsrsGrade, w = FSRS5_DEFAULT_WEIGHTS): number {
  const deltaD = -w[6] * (grade - 3);
  const damped = d + (deltaD * (10 - d)) / 9;
  const meanReverted = w[7] * initDifficulty(4, w) + (1 - w[7]) * damped;
  return clamp(meanReverted, 1, 10);
}

function nextShortTermStability(s: number, grade: FsrsGrade, w = FSRS5_DEFAULT_WEIGHTS): number {
  const raw = s * Math.exp(w[17] * (grade - 3 + w[18]));
  return grade >= 3 ? Math.max(s, raw) : Math.max(0.01, raw);
}

function nextRecallStability(
  d: number,
  s: number,
  r: number,
  grade: FsrsGrade,
  w = FSRS5_DEFAULT_WEIGHTS,
): number {
  const hardPenalty = grade === 2 ? w[15] : 1;
  const easyBonus = grade === 4 ? w[16] : 1;
  const growth =
    Math.exp(w[8]) *
    (11 - d) *
    Math.pow(s, -w[9]) *
    (Math.exp(w[10] * (1 - r)) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(s, s * (1 + growth));
}

function nextForgetStability(
  d: number,
  s: number,
  r: number,
  w = FSRS5_DEFAULT_WEIGHTS,
): number {
  const raw =
    w[11] *
    Math.pow(d, -w[12]) *
    (Math.pow(s + 1, w[13]) - 1) *
    Math.exp(w[14] * (1 - r));
  return clamp(raw, 0.01, s);
}

/** Seed a brand-new chunk card from a phrase-hold, ambient lookup, scene, or recast. */
export function createChunkCard(params: {
  id: string;
  language: string;
  chunk: string;
  gloss: string;
  literal?: string;
  category?: string;
  topicTags?: string[];
  source: ChunkSource;
  initialGrade: FsrsGrade;
  stage?: MasteryStage;
  now?: number;
  desiredRetention?: number;
}): SrsChunkCard {
  const now = params.now ?? Date.now();
  const w = FSRS5_DEFAULT_WEIGHTS;
  const stability = w[params.initialGrade - 1];
  const difficulty = initDifficulty(params.initialGrade, w);
  const intervalDays =
    params.initialGrade === 1
      ? 0.02 // ~30 min intra-session / same-day recycling window for fresh phrase-hold gaps
      : computeNextIntervalDays(stability, params.desiredRetention);

  return {
    id: params.id,
    language: params.language,
    chunk: params.chunk.trim(),
    normalizedKey: normalizeChunkKey(params.chunk),
    gloss: params.gloss.trim(),
    literal: params.literal?.trim() || undefined,
    category: params.category,
    topicTags: params.topicTags ?? [],
    source: params.source,
    stage: params.stage ?? 'receptive',
    stability,
    difficulty,
    reps: 1,
    lapses: params.initialGrade === 1 ? 1 : 0,
    receptiveExposures: params.stage === 'productive' ? 0 : 1,
    lastReviewedAt: now,
    dueAt: now + Math.round(intervalDays * MS_PER_DAY),
    lastInjectedAt: 0,
    createdAt: now,
  };
}

/** Apply an implicit conversational review event to an existing chunk card. */
export function reviewChunkCard(
  card: SrsChunkCard,
  grade: FsrsGrade,
  opts: {
    wasProducedByUser?: boolean;
    now?: number;
    desiredRetention?: number;
  } = {},
): SrsChunkCard {
  const now = opts.now ?? Date.now();
  const elapsedDays = Math.max(0, (now - card.lastReviewedAt) / MS_PER_DAY);
  const r = computeRetrievability(elapsedDays, card.stability);

  const nextD = nextDifficulty(card.difficulty, grade);
  let nextS: number;
  if (elapsedDays < 1) {
    nextS = nextShortTermStability(card.stability, grade);
  } else if (grade === 1) {
    nextS = nextForgetStability(card.difficulty, card.stability, r);
  } else {
    nextS = nextRecallStability(card.difficulty, card.stability, r, grade);
  }

  // Cap receptive-only stability at 7 days until the learner actually produces the chunk aloud
  const nextStage: MasteryStage =
    opts.wasProducedByUser && grade >= 3 ? 'productive' : card.stage;
  if (nextStage === 'receptive') {
    nextS = Math.min(nextS, 7);
  }

  const intervalDays =
    grade === 1
      ? Math.min(0.08, computeNextIntervalDays(nextS, opts.desiredRetention)) // ~2h max on lapse
      : computeNextIntervalDays(nextS, opts.desiredRetention);

  return {
    ...card,
    stage: nextStage,
    stability: nextS,
    difficulty: nextD,
    reps: card.reps + 1,
    lapses: card.lapses + (grade === 1 ? 1 : 0),
    receptiveExposures: card.receptiveExposures + (opts.wasProducedByUser ? 0 : 1),
    lastReviewedAt: now,
    dueAt: now + Math.round(intervalDays * MS_PER_DAY),
  };
}

export function normalizeChunkKey(chunk: string): string {
  return chunk
    .trim()
    .toLowerCase()
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '')
    .replace(/\s+/g, ' ');
}

/**
 * Stealth Selection Algorithm:
 * Pick 2–3 due chunks for the Realtime tutor's system prompt, balancing:
 *  1. Forgetting urgency (lowest current Retrievability R among due cards)
 *  2. Semantic fit with active topic / scene / ambient context
 *  3. Interleaving (avoid picking 3 chunks from the same grammatical category)
 *  4. Anti-nagging cooldown (never re-inject the same un-produced chunk every turn)
 */
export function selectDueChunksForSession(
  cards: SrsChunkCard[],
  opts: {
    language: string;
    cefrLevel: 'A1' | 'A2' | 'B1' | 'B2' | 'C1';
    activeTopicTags?: string[];
    maxItems?: number;
    cooldownMs?: number;
    now?: number;
  },
): Array<{ card: SrsChunkCard; mode: 'receptive' | 'elicit'; score: number }> {
  const now = opts.now ?? Date.now();
  const maxItems = opts.maxItems ?? (opts.cefrLevel === 'A1' ? 2 : 3);
  const cooldownMs = opts.cooldownMs ?? 15 * 60_000; // 15 min anti-nag cooldown
  const activeTags = new Set((opts.activeTopicTags ?? []).map((t) => t.toLowerCase()));

  const candidates = cards
    .filter((c) => c.language.toLowerCase() === opts.language.toLowerCase())
    .filter((c) => c.dueAt <= now)
    .filter((c) => now - c.lastInjectedAt >= cooldownMs)
    .map((card) => {
      const elapsedDays = Math.max(0, (now - card.lastReviewedAt) / MS_PER_DAY);
      const r = computeRetrievability(elapsedDays, card.stability);
      const urgency = 1 - r; // Higher when closer to being forgotten

      const tagMatch = card.topicTags.some((t) => activeTags.has(t.toLowerCase())) ? 0.35 : 0;
      // High-intent user lookups (phrase-hold & ambient TV) get a slight motivation boost
      const intentBoost =
        card.source === 'phrase_hold' || card.source === 'ambient_tv' ? 0.15 : 0;
      // Slight penalty for repeatedly lapsed leeches (>5 lapses) so they don't hijack every chat
      const leechPenalty = card.lapses > 5 ? -0.25 : 0;

      const score = urgency + tagMatch + intentBoost + leechPenalty;

      // Receptive first for A1 or fresh (<2 exposures) chunks; elicit once familiar
      const mode: 'receptive' | 'elicit' =
        opts.cefrLevel === 'A1' && card.receptiveExposures < 2
          ? 'receptive'
          : card.stage === 'receptive' && card.reps < 2
            ? 'receptive'
            : 'elicit';

      return { card, mode, score };
    })
    .sort((a, b) => b.score - a.score);

  // Interleaving pass: prefer distinct categories before doubling up
  const selected: Array<{ card: SrsChunkCard; mode: 'receptive' | 'elicit'; score: number }> = [];
  const usedCategories = new Set<string>();

  for (const item of candidates) {
    if (selected.length >= maxItems) break;
    const cat = item.card.category ?? 'general';
    if (!usedCategories.has(cat) || candidates.length <= maxItems) {
      selected.push(item);
      usedCategories.add(cat);
    }
  }
  for (const item of candidates) {
    if (selected.length >= maxItems) break;
    if (!selected.includes(item)) selected.push(item);
  }

  return selected;
}
```

### 3.4 Durable Object SQLite Schema & Background Loop (`worker/src/index.ts`)

Add one table to `OpenSpeakDO.#initTables()`:

```sql
CREATE TABLE IF NOT EXISTS openspeak_srs_chunks (
  id TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  chunk TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  gloss TEXT NOT NULL,
  literal TEXT,
  category TEXT,
  topic_tags_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'receptive',
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  reps INTEGER NOT NULL DEFAULT 1,
  lapses INTEGER NOT NULL DEFAULT 0,
  receptive_exposures INTEGER NOT NULL DEFAULT 1,
  last_reviewed_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  last_injected_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(language, normalized_key)
);
CREATE INDEX IF NOT EXISTS idx_openspeak_srs_due
  ON openspeak_srs_chunks (language, due_at ASC);
```

**How the asynchronous loop runs with zero voice latency:**
1. **On press-and-hold in `ChatView.tsx`:** Fire-and-forget `POST /srs/phrase-hold` with `{ language, chunk, gloss, literal, role, messageId }`. `OpenSpeakDO` immediately upserts the chunk at `Grade 1 (Again)`.
2. **On `ask_ambient_context`:** `OpenSpeakDO`'s ambient sub-agent returns `{ answer, extractedChunks: [{ chunk, gloss, literal }] }` and automatically seeds 1–2 chunks at `Grade 2 (Hard)`, `source: 'ambient_tv'`.
3. **Every compression cycle (`contextHarness.ts` / `OpenSpeakDO` alarm every N turns):** Extend `CONTEXT_COMPRESSION_JSON_SCHEMA` with a lightweight `srsEvents` array (`[{ chunk, outcome: 'produced_clean' | 'produced_repaired' | 'comprehended_only' | 'missed_or_recast' }]`) evaluated against the active due chunks + newly noticed errors. `OpenSpeakDO` runs `reviewChunkCard(...)`, picks the next 2–3 due chunks via `selectDueChunksForSession(...)`, and returns them so the client sends a silent `session.update` between turns!

---

## 4. Solving the A1 Immersion Paradox: "ONLY Speak X" Without Losing Beginners

### 4.1 The Core SLA Dilemma

OpenSpeak's signature rule — **`ONLY speak ${learningLanguage}` with a 100% native accent** — exists for a sound technical and pedagogical reason:
- **Acoustic / Model Constraint:** When speech-to-speech models code-switch into English mid-turn, they frequently bleed English phonology/prosody back into the target language.
- **Pedagogical Constraint:** **ACTFL (2010)** recommends **90%+ target language** from Day 1, and **Macaro's (2001, 2009)** research distinguishes the *virtual position* (L2-only) from the *optimal position* (principled L1 support where L2 comprehension collapses). Without support, strict L2-only audio at A1 causes **working-memory overload (Sweller, 1988)** and spikes **FLCA (Horwitz et al., 1986)** — beginners quit in 90 seconds.

### 4.2 OpenSpeak's Resolution: Split-Channel Immersion (Dual-Coding Architecture)

**Mayer's (2001, 2009) Cognitive Theory of Multimedia Learning** (built on Paivio's Dual Coding Theory) proves that human working memory has **two separate, parallel channels** — an auditory/verbal channel and a visual/pictorial channel. OpenSpeak can satisfy *both* the virtual L2-only audio ideal *and* Macaro's optimal beginner comprehension by splitting the channels cleanly:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ AUDITORY CHANNEL (GPT Realtime)  →  100% PURE NATIVE TARGET LANGUAGE    │
│ • Slow, clear native prosody (~95–110 wpm at A1) + inter-chunk pauses   │
│ • 1–2 ultra-short concrete sentences (≤15 words total)                  │
│ • High-frequency formulaic frames + forced-choice ("A or B?") pulls     │
│ • Gentle salient partial recasts; zero English accent contamination     │
├─────────────────────────────────────────────────────────────────────────┤
│ VISUAL / TACTILE CHANNEL (App UI) →  ON-DEMAND SEMANTIC & L1 SCAFFOLDS  │
│ • SceneStage: animated concrete visual props (emoji + target word +     │
│   phonetic reading + English label) anchor referents non-verbally       │
│ • ChatView: live L2 transcript where press-and-hold on ANY multi-word   │
│   chunk reveals instant English meaning + literal breakdown + phonetics │
│ • Every press-and-hold silently feeds FSRS-5 so the tutor recycles it!  │
└─────────────────────────────────────────────────────────────────────────┘
```

### 4.3 Concrete A1 Survival Protocol (5 Rules)

1. **Auto-Launch a `SceneStage` on Session 1 for A1:** Concrete visual anchors (*bakery, coffee shop, greeting, family, kitchen*) eliminate 70% of translation need via direct visual-to-L2 mapping (Dual Coding). The tutor calls `interact_scene_item(id, 'highlight')` *as* it speaks the word so auditory input and visual motion bind synchronously (Mayer's Temporal Contiguity Principle).
2. **Forced-Choice & Model-Then-Ask Turns:** Never ask an A1 beginner an open abstract question (*"What do you think about travel?"*). Always embed the answer vocabulary inside the question:
   - *Spanish A1:* *"¡Hola! ¿Quieres café ☕ o té 🍵?"* (5 words — learner only needs to echo *"Café"* or *"Quiero café"*).
   - *Japanese A1:* *"こんにちは！コーヒー ☕ と おちゃ 🍵、どちらがいいですか？"* (with `SceneStage` highlighting ☕ and 🍵 + romaji/furigana visible on the card).
3. **One-Click Visual Rescue Without Breaking Voice Immersion:**
   - At A1, keep a subtle UI hint on the first 3 assistant bubbles (*"Hold any phrase for instant translation"*).
   - Optionally allow an A1 **"Peek Mode"** toggle in `SettingsModal` that fades in `fullTranslation` softly under the L2 bubble *after* audio playback finishes (delayed subtitles prevent reading-over-listening while eliminating panic).
4. **Silent Stall Recovery (The 2-Turn L1 Escape Hatch):**
   - If the user replies in English or says *"I don't understand"* **once**: the tutor stays in L2, slows down further, cuts sentence length in half, and uses a cognate/gesture-like choice or triggers `SceneStage`.
   - If the user explicitly asks *"Explain that in English"* or stalls twice consecutively: allow **one** ultra-brief L1 clarification sentence (or surface an automatic `ChatView` phrase breakdown card on screen!) and immediately pivot back to simple L2.
5. **Automatic Telemetry-Driven Graduation (`A1 → A2 → B1`):**
   `OpenSpeakDO` can estimate CEFR progression continuously from objective behavioral metrics (updated during `compressConversationContext`) so scaffolding fades automatically without nagging placement tests:

| Behavioral Signal (Rolling 20 User Turns) | Stay at `A1` | Graduate to `A2` | Graduate to `B1` |
| :--- | :--- | :--- | :--- |
| **Phrase-hold lookup rate** (lookups per 100 tutor words) | `> 12` | `5 – 12` | `< 5` |
| **User Mean Length of Utterance (MLU)** in L2 words | `< 5` words | `5 – 10` words | `> 10` words |
| **L1 (English) fallback turn ratio** | `> 30%` | `10% – 30%` | `< 10%` |
| **Spontaneous FSRS chunk production rate** | `< 1` / session | `1 – 3` / session | `≥ 3` / session |

---

## 5. Concrete Implementation Checklist for OpenSpeak

1. **`packages/core/src/srs/fsrs.ts` (New):** Drop in the zero-dependency FSRS-5 + `selectDueChunksForSession` engine from Section 3.3.
2. **`worker/src/index.ts` (`OpenSpeakDO`):**
   - Add `openspeak_srs_chunks` table in `#initTables()`.
   - Add `POST /srs/phrase-hold` and `GET /srs/due` endpoints.
   - Extend `compress-context` (`gpt-6.2-sol`) schema to emit `srsEvents`, estimated `cefrLevel`, and `activeTopicTags`.
   - Extend `ask-ambient` (`gpt-6.2-sol`) to extract 1–2 high-value L2 chunks from overheard TV lines into `openspeak_srs_chunks`.
3. **`src/components/ChatView.tsx`:** Add an `onPhraseLookup?: (message: ChatMessage, phrase: PhraseSegment) => void` callback inside `onLongPress` (line 82) to report every press-and-hold lookup to `OpenSpeakDO`.
4. **`packages/core/src/realtime/protocol.ts`:**
   - Replace static `buildInstructions` with `buildPedagogicalInstructions` (Section 2.2), parameterized by `cefrLevel`, `feedbackStyle`, and the 2–3 due chunks returned by `OpenSpeakDO`.
   - Calibrate `turn_detection` (`eagerness` / `silence_duration_ms`) in `buildSessionUpdateEvent` by `cefrLevel` (Section 1.5).
5. **`src/components/SettingsModal.tsx`:** Expose two simple learner toggles: **Level (`Auto` / `A1`–`C1`)** and **Correction Style (`Gentle` / `Balanced` / `Coach`)**, plus an A1-friendly **Delayed Translation Peek** toggle.

---

## Primary References

- **ACTFL (2010).** *Use of the Target Language in the Classroom* (Position Statement: 90%+ target language standard). American Council on the Teaching of Foreign Languages.
- **Ammar, A., & Spada, N. (2006).** One size fits all? Recasts, prompts, and L2 learning. *Studies in Second Language Acquisition*, 28(4), 543–574.
- **Ellis, R. (2003).** *Task-Based Language Learning and Teaching*. Oxford University Press.
- **Ellis, R. (2009).** Corrective feedback and teacher development. *L2 Journal*, 1(1), 3–18.
- **Ellis, R., & Sheen, Y. (2006).** Reexamining the role of recasts in second language acquisition. *Studies in Second Language Acquisition*, 28(4), 575–601.
- **Griffiths, R. (1992).** Speech rate and listening comprehension: Further evidence of the relationship. *TESOL Quarterly*, 26(2), 385–390.
- **Hamada, Y. (2016).** Shadowing: Who benefits and how? Uncovering a booming EFL teaching technique for listening comprehension. *Language Teaching Research*, 20(1), 35–52.
- **Horwitz, E. K., Horwitz, M. B., & Cope, J. (1986).** Foreign language classroom anxiety. *The Modern Language Journal*, 70(2), 125–132.
- **Kadota, S. (2007 / 2019).** *Shadowing as a Practice in Second Language Acquisition: Connecting Inputs and Outputs*. Routledge.
- **Krashen, S. D. (1982).** *Principles and Practice in Second Language Acquisition*. Pergamon Press.
- **Lewis, M. (1993).** *The Lexical Approach: The State of ELT and a Way Forward*. Language Teaching Publications.
- **Li, S. (2010).** The effectiveness of corrective feedback in SLA: A meta-analysis. *Language Learning*, 60(2), 309–365.
- **Long, M. H. (1996).** The role of the linguistic environment in second language acquisition. In W. C. Ritchie & T. K. Bhatia (Eds.), *Handbook of Second Language Acquisition* (pp. 413–468). Academic Press.
- **Lyster, R., & Ranta, L. (1997).** Corrective feedback and learner uptake: Negotiation of form in communicative classrooms. *Studies in Second Language Acquisition*, 19(1), 37–66.
- **Lyster, R., & Saito, K. (2010).** Oral feedback in classroom SLA: A meta-analysis. *Studies in Second Language Acquisition*, 32(2), 265–302.
- **Macaro, E. (2001).** Analysing student teachers' codeswitching in foreign language classrooms: Theories and decision making. *The Modern Language Journal*, 85(4), 531–548.
- **Mayer, R. E. (2009).** *Multimedia Learning* (2nd ed.). Cambridge University Press.
- **Nation, I. S. P. (2001).** *Learning Vocabulary in Another Language*. Cambridge University Press.
- **Nation, I. S. P. (2003).** The role of the first language in foreign language learning. *Asian EFL Journal*, 5(2), 1–8.
- **OpenAI (2025–2026).** *Realtime API Prompting Guide*. OpenAI Developer Documentation.
- **Roediger, H. L., & Karpicke, J. D. (2006).** Test-enhanced learning: Taking memory tests improves long-term retention. *Psychological Science*, 17(3), 249–255.
- **Rohrer, D. (2012).** Interleaving helps students distinguish among similar concepts. *Educational Psychology Review*, 24(3), 355–367.
- **Schmidt, R. W. (1990).** The role of consciousness in second language learning. *Applied Linguistics*, 11(2), 129–158.
- **Sheen, Y. (2004).** Corrective feedback and learner uptake in communicative classrooms across instructional settings. *Language Teaching Research*, 8(3), 263–300.
- **Sheen, Y. (2006).** Exploring the relationship between characteristics of recasts and learner uptake. *Language Teaching Research*, 10(4), 361–392.
- **Skehan, P. (1998).** *A Cognitive Approach to Language Learning*. Oxford University Press.
- **Suzuki, Y., & Sunada, M. (2019).** Dynamic interplay between practice type and practice schedule in a second language: The potential and limits of skill transfer and practice schedule. *Studies in Second Language Acquisition*, 42(1), 169–197.
- **Swain, M. (1995).** Three functions of output in second language learning. In G. Cook & B. Seidlhofer (Eds.), *Principle and Practice in Applied Linguistics* (pp. 125–144). Oxford University Press.
- **Swain, M. (2005).** The output hypothesis: Theory and research. In E. Hinkel (Ed.), *Handbook of Research in Second Language Teaching and Learning* (pp. 471–483). Lawrence Erlbaum.
- **Sweller, J. (1988).** Cognitive load during problem solving: Effects on learning. *Cognitive Science*, 12(2), 257–285.
- **Webb, S. (2007).** The effects of repetition on vocabulary knowledge. *Applied Linguistics*, 28(1), 46–65.
- **Webb, S., Newton, J., & Chang, A. (2013).** Incidental learning of collocation. *Language Learning*, 63(1), 91–120.
- **Wray, A. (2002).** *Formulaic Language and the Lexicon*. Cambridge University Press.
- **Ye, J., Su, J., & Cao, Y. (2022).** A stochastic shortest path algorithm for optimizing spaced repetition scheduling. *Proceedings of the 28th ACM SIGKDD Conference on Knowledge Discovery and Data Mining (KDD '22)*, 4381–4390. (Algorithm specification: `open-spaced-repetition/fsrs4anki` FSRS-5).
