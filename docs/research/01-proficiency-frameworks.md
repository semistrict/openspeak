# Oral Proficiency Frameworks & Continuous Assessment Architecture for OpenSpeak

**Status:** Research Brief & Implementation Specification  
**Target Stack:** OpenAI GPT Realtime (voice) · GPT-6.2-Sol (background evaluator via `@earendil-works/pi-durable`) · Cloudflare Durable Objects (native SQLite) · TypeScript  
**Scope:** Multilingual voice tutoring across typologically diverse languages (Spanish, French, German, Japanese, Korean, Hindi, and generalizable to additional L2s)

---

## Executive Summary

OpenSpeak currently injects a static, L2-only prompt (`Adapt your vocabulary and pace to the user's level`) and stores a single session-level `learningLanguage` and `memory` object ([`protocol.ts`](../../packages/core/src/realtime/protocol.ts), [`worker/src/types.ts`](../../worker/src/types.ts)). To deliver genuine, research-grade adaptive voice tutoring across multiple languages simultaneously, OpenSpeak needs a formal proficiency framework, a calibrated behavioral control loop, and a noise-resistant continuous assessment engine.

**Core Architectural Recommendation:**
1. **Hybrid Proficiency Model — CEFR 2020 (+ Plus Bands) Externally, Continuous Latent Scale Internally:** Adopt the **Council of Europe CEFR Companion Volume (2020)** with **Pre-A1** and **Plus levels (`A2+`, `B1+`, `B2+`)** as the user-facing, multilingual pedagogical standard, backed internally by a **continuous numeric ability scale $\theta \in [10, 90]$** (psychometrically modeled on Pearson's GSE band geometry) with Gaussian uncertainty $(\mu, \sigma^2)$ per CAF+P sub-skill. Borrow **ACTFL OPI adaptive probing mechanics** (warm-up → floor check → ceiling probe → wind-down) for cold-start placement.
2. **Language-Normalized Calibration:** Never use raw words-per-minute (WPM) or uniform grammatical checklists across languages. Normalize speech rate as a percentage of each language's native syllable/mora baseline (per Pellegrino et al., 2011; Coupé et al., 2019), decouple oral proficiency from non-Latin script literacy (Japanese, Korean, Hindi), and explicitly track sociolinguistic register (*keigo*, *jondaetmal*, *aap/tum/tu*, *Sie/du*).
3. **Two-Tier Stealth Assessment with Anti-Oscillation Math:** Extract fast deterministic signals in TypeScript (L2 token counts via `Intl.Segmenter`, sliding-window MTLD, code-switch ratios, VAD-derived speech timing) and run **GPT-6.2-Sol** asynchronously on batched informative turns (`≥ 3` substantive turns or `≥ 45` L2 tokens). Fuse scores via an **uncertainty-weighted Kalman/Glicko update** with **asymmetric censoring** (short closed turns like *"Sí"* carry zero downward weight) and **Schmitt-trigger hysteresis + dwell counts** for band transitions.
4. **Per-Language Isolated Profiles in DO SQLite:** Store proficiency profiles, sub-skill posteriors, user overrides, and observation history keyed by canonical BCP-47 language code (`es`, `ja`, `ko`, `hi`, `fr`, `de`) in `OpenSpeakDO`'s SQLite store so a learner can be `C1` in Spanish and `A1` in Japanese simultaneously without cross-contamination.

---

## 1. Comparative Analysis of Language Proficiency Frameworks

### 1.1 Side-by-Side Comparison for a Multilingual AI Voice Tutor

| Dimension | **CEFR + Companion Volume (2020)** | **ACTFL Proficiency Guidelines (2024)** | **ILR (Interagency Language Roundtable)** | **Pearson GSE (Global Scale of English)** |
| :--- | :--- | :--- | :--- | :--- |
| **Authority & Latest Spec** | Council of Europe (2001; overhauled Companion Volume 2020) | ACTFL (4th ed., April 2024; FACT criteria) | U.S. Federal Interagency Language Roundtable | Pearson Education (psychometrically linked to CEFR) |
| **Scale Structure** | 6 main bands (`A1–C2`) + `Pre-A1` + 3 Plus bands (`A2+`, `B1+`, `B2+`) = **10 bands** | 5 major tiers (`Novice`, `Intermediate`, `Advanced`, `Superior`, `Distinguished`) = **11 sublevels** | `0` to `5` with `+` half-steps (`0+` to `4+`) = **11 levels** | Continuous integer scale **10–90** mapped directly onto CEFR bands |
| **Primary Construct** | Action-oriented "Can-Do" communication; 2020 adds **Mediation**, **Plurilingualism**, and **Intelligibility** (explicitly rejecting native-speakerism) | Spontaneous real-world oral/written performance via **FACT** (Functions, Accuracy, Context/Content, Text Type) | Workplace, diplomatic, and intelligence operational capability (Level 5 = educated native speaker) | Fine-grained curriculum & item-level Can-Do milestones (thousands of descriptors) |
| **Beginner / Lower-Mid Resolution** | Good *only* when `Pre-A1` and `A2+`/`B1+` are included; 6-band CEFR alone is too coarse | **Best-in-class** (`NL`, `NM`, `NH`, `IL`, `IM`, `IH` = 6 levels below B2) | Weak at consumer beginner levels (`0`, `0+`, `1` compress early growth) | **Excellent** (10–42 gives 33 numeric steps across Pre-A1–A2+) |
| **Multilingual / Non-Latin Ecosystem** | **Strongest globally:** Official localizations exist for Japanese (**JF Standard**), Korean (**TOPIK** / King Sejong), Chinese, Arabic, and European languages; widely adopted in Hindi academic curricula | Strong in U.S. universities across Japanese, Korean, Hindi, Arabic, Chinese (OPI/OPIc certified in 80+ languages) | Strong inside U.S. government (paired with FSI Category I–IV hours); rare outside defense/diplomacy | **English-only** and proprietary (not licensable or validated for non-English languages) |
| **Suitability for L1 Scaffolding** | **High:** 2020 Companion Volume explicitly validates *plurilingual/pluricultural competence* and cross-linguistic mediation | Moderate: OPI penalizes L1 switches as breakdown, though ACTFL classroom guidance allows strategic L1 at Novice | Low: Designed for testing operational L2 autonomy | Moderate: English curriculum focus |
| **Suitability for Continuous AI Estimation** | Coarse discrete bands risk oscillation unless backed by a continuous latent score | Good conceptual floor/ceiling probing (OPI); discrete labels awkward for global consumer UX | Too bureaucratic/governmental for consumer UX; Level 5 target is counterproductive | **Ideal numerical geometry** for Bayesian/EWMA progress tracking and micro-progress UI |
| **Open-Source Licensing / Adoption** | Open, public-domain European standard; universal LLM rubric literacy | Public guidelines; OPI certification/branding is trademarked | U.S. public domain | Proprietary ecosystem |

### 1.2 Cross-Framework Alignment Matrix (Oral Production / Speaking)

> **Important methodological caveat:** Per ACTFL's official linking study (*Assigning CEFR Ratings to ACTFL Assessments*), ACTFL→CEFR alignments are **one-directional** and differ between receptive (reading/listening) and productive (speaking/writing) skills. Non-Latin test mappings (JF Standard, TOPIK, Hindi) reflect functional oral equivalents rather than formal exam equivalence (notably, standard JLPT and TOPIK I/II historically omitted speaking components, causing literacy and oral proficiency to diverge sharply).

| OpenSpeak Band (CEFR 2020) | Internal $\theta$ Range (10–90) | ACTFL 2024 Speaking (One-Way → CEFR) | ILR Speaking (Approx.) | Japanese (JF Standard / Oral) | Korean (TOPIK / Oral Equiv.) | Hindi (Academic / ACTFL-CEFR Oral) |
| :--- | :---: | :--- | :---: | :--- | :--- | :--- |
| **Pre-A1** | `10 – 21` | Novice Low / Novice Mid | `0` | Pre-A1 (isolated formulas) | Below TOPIK 1 | Novice Low–Mid (isolated words) |
| **A1** | `22 – 29` | Novice High | `0+` | JF A1 (*desu/masu* formulas) | TOPIK 1 (survival phrases) | Novice High (basic *aap/tum* formulas) |
| **A2** | `30 – 35` | Intermediate Low | `1` | JF A2 (routine exchanges) | TOPIK 2 (basic *haeyoche*) | Int. Low (simple present/past routines) |
| **A2+** | `36 – 42` | Intermediate Low–Mid | `1 / 1+` | JF A2+ (connected short turns) | TOPIK 2+ | Int. Low–Mid |
| **B1** | `43 – 50` | Intermediate Mid | `1+` | JF B1 (experiences, plain/polite shift) | TOPIK 3 (routine social, *banmal/jondaetmal*) | Int. Mid (narration, basic postpositions) |
| **B1+** | `51 – 58` | Intermediate High | `2` | JF B1+ (sustained familiar narration) | TOPIK 3+ | Int. High (all major tenses, emerging ergative) |
| **B2** | `59 – 66` | Advanced Low | `2+` | JF B2 (spontaneous interaction, basic *keigo*) | TOPIK 4 (abstract social, formal endings) | Adv. Low (paragraph narration, register control) |
| **B2+** | `67 – 75` | Advanced Mid | `2+ / 3` | JF B2+ (detailed argumentation) | TOPIK 4+ | Adv. Mid (colloquial ↔ formal register shift) |
| **C1** | `76 – 84` | Advanced High | `3 / 3+` | JF C1 (fluent *keigo* & nuanced mediation) | TOPIK 5 (professional/academic honorifics) | Adv. High (idiomatic, nuanced persuasion) |
| **C2** | `85 – 90` | Superior / Distinguished | `4 – 5` | JF C2 (effortless stylistic/cultural precision) | TOPIK 6 (full socio-pragmatic mastery) | Superior (effortless diglossia & rhetoric) |

### 1.3 Multilingual & Non-Latin Linguistic Realities

A single English-centric rubric breaks immediately on Japanese, Korean, Hindi, German, Spanish, and French. Four empirical SLA/typological findings must be built into OpenSpeak's assessment and tutoring engine:

1. **Cross-Linguistic Speech Rate vs. Information Density Invariance (Pellegrino et al., 2011; Coupé et al., 2019):**  
   Across 17 languages from 9 families, Coupé et al. (2019, *Science Advances*) showed that while **native speech rates vary dramatically in syllables per second**—Japanese (`~8.03 syl/s`), Spanish (`~7.73 syl/s`), French (`~6.88 syl/s`), English (`~6.34 syl/s`), German (`~6.09 syl/s`), Vietnamese (`~5.3 syl/s`)—all languages converge on an almost constant **information transmission rate of `~39.15 bits/sec`** because syllable-simple languages carry lower Shannon information per syllable.  
   *Implication for OpenSpeak:* **Never calibrate tutor speed or score learner fluency using raw words-per-minute (WPM).** Japanese has no spaces between words; Korean and Turkish are agglutinative (one orthographic "word" equals an English phrase); Spanish and Japanese natively run 25–30% faster in syllables/second than German or English. OpenSpeak must express speed as a **percentage of the target language's native syllable/mora rate** (`L1_baseline_syl_per_sec`).

2. **Oral–Literacy Dissociation in Non-Latin Scripts:**  
   Learners of Japanese (Kana + Kanji), Korean (Hangul + Hanja loanwords), and Hindi (Devanagari abugida) frequently exhibit asymmetric oral vs. reading proficiency—especially heritage speakers (high oral B1–B2, low literacy) or audio-first learners. Because OpenSpeak is voice-first, **proficiency estimation must evaluate spoken communicative ability independently of script literacy**. Transcript UI overlays should provide script-appropriate scaffolding at `Pre-A1`–`A2+` (e.g., furigana/romaji for Japanese, optional romanization for Hindi/Korean) and fade them at `B1+`.

3. **Sociolinguistic Register as a Core Assessment Dimension (Not an Afterthought):**  
   In European languages, politeness is largely binary (*tú/usted*, *tu/vous*, *du/Sie*). In Japanese (*tameguchi* vs. *desu/masu* vs. *sonkeigo/kenjōgo* keigo), Korean (*banmal* vs. *haeyoche* vs. *hapsyoche* + honorific *-si-*), and Hindi (*tu* / *tum* / *aap* + colloquial Hindustani vs. Sanskritized *Shuddh Hindi* / Persianate registers), **register selection is grammatically obligatory on virtually every finite clause**. Following the **JF Standard** and ACTFL guidelines for Asian languages:
   - `A1–A2`: Default tutor to polite-neutral baseline (*desu/masu* in Japanese, *haeyoche* `-아/어요` in Korean, *aap* in Hindi) and do not penalize learners for sticking to one polite register.
   - `B1–B2`: Assess consistent register maintenance and deliberate shifts between casual and polite contexts.
   - `C1–C2`: Assess full sociolinguistic agility (honorific/humble *keigo*, formal Korean *hapsyoche*, Hindi register/diglossia, German *Konjunktiv* politeness).

4. **FSI Typological Distance & Progression Pacing:**  
   The U.S. Foreign Service Institute estimates classroom hours for English L1 speakers to reach ILR 3 (~CEFR C1):
   - **Category I (`~600–690h`):** Spanish, French (high lexical cognate overlap; rapid early A1→A2 comprehension).
   - **Category II (`~828h`):** German (shared Germanic roots, but case morphology & V2/verb-final syntax slow A2→B1 accuracy).
   - **Category III (`~1,012h`):** Hindi (SOV word order, postpositions, split ergativity with *ne*, gender agreement, aspirated/retroflex phonology).
   - **Category IV (`~2,200h`):** Japanese, Korean (SOV agglutinative morphology, topic-comment structure, zero European cognates, honorific grammar).  
   *Implication for OpenSpeak:* Category III/IV languages require **slower lexical ramp-up**, **higher early L1 scaffolding tolerance at Pre-A1–A2**, and **lower process-noise expectations** (learners legitimately spend longer in A1–A2+ in Japanese/Korean than in Spanish; the system should not misclassify steady A2 consolidation as stagnation).

### 1.4 Clear Recommendation

**Adopt a 3-layer hybrid framework:**
1. **User-Facing & Rubric Standard:** **CEFR Companion Volume (2020) with `Pre-A1` and Plus Bands (`A2+`, `B1+`, `B2+`)** (10 discrete levels). Globally recognized, open, non-native-speakerist (intelligibility-centered), plurilingual-friendly, and natively mapped to Japanese (JF Standard), Korean (TOPIK), Hindi, Spanish, French, and German.
2. **Internal Psychometric Engine:** **Continuous numeric scale $\theta \in [10, 90]$** (aligned to Pearson GSE band cutpoints) with per-dimension Gaussian posteriors $(\mu, \sigma^2)$ across **Complexity, Accuracy, Fluency, Pragmatics, and Comprehension**. This eliminates coarse step jumps, surfaces visible micro-progress inside long bands (like B1→B2), and powers Bayesian anti-oscillation math.
3. **Diagnostic Interaction Mechanics:** **ACTFL OPI 4-phase adaptive loop** (Warm-Up → Floor Check → Ceiling Probe → Wind-Down) for cold-start onboarding and periodic upward ceiling probes.

---

## 2. CEFR-Calibrated Behavioral Rubric for the Voice Tutor

### 2.1 Theoretical Grounding

- **Comprehensible Input ($i+1$):** Tutor output targets roughly **+4 to +7 $\theta$-points above** the learner's current estimate—comprehensible without strain while continuously introducing next-band syntax and lexicon (Krashen, 1985; Long, 1996).
- **Temporal Fluency & Pause Sensitivity (De Jong & Wempe, 2009; Kormos, 2006; Tavakoli, Nakatsuhara & Hunter, 2020):** Tavakoli et al. (2020) demonstrated that `A2` vs. `B1/B2` speakers are separated primarily by **breakdown fluency** (frequent, long mid-clause pauses while retrieving words), whereas articulation speed plateaus near the `B2/C1` boundary. Consequently, **GPT Realtime's VAD turn-detection eagerness MUST scale with proficiency**—otherwise the tutor interrupts A1/A2 learners mid-sentence while they search for a word!
- **Optimal L1 Scaffolding (Macaro, 2001; Nation, 2003; Swain & Lapkin, 2000):** SLA consensus rejects both dogmatic L2-only immersion for absolute beginners (which spikes the affective filter and causes shutdown) and unbounded L1 reliance at intermediate stages. OpenSpeak should replace its current blanket `"never speak English"` rule with **level-gated L1 scaffolding** (sandwiching / micro-glosses at Pre-A1–A2, fading to near-zero by B1+ and strict L2 by B2+, unless user-overridden).
- **Proficiency-Moderated Oral Corrective Feedback (Lyster & Ranta, 1997; Lyster & Saito, 2010):** Lyster & Saito's (2010) meta-analysis showed that **prompts** (elicitation, clarification requests, metalinguistic cues) produce significantly larger developmental gains than implicit **recasts** for **low-proficiency learners**, who often mistake recasts for mere conversational agreement. At **B2–C2**, learners have sufficient metalinguistic awareness to notice and absorb subtle conversational recasts without breaking flow.

### 2.2 Master Behavioral Calibration Matrix (A1–C2)

*(Pre-A1 behaves as an ultra-scaffolded floor beneath A1: 50–60% L1 bridge, 2–5 word L2 chunks, 55–60% native speed. Plus bands `A2+`, `B1+`, `B2+` interpolate halfway between adjacent rows.)*

| Behavioral Parameter | **A1** (Breakthrough · $\theta$ 22–29) | **A2** (Waystage · $\theta$ 30–42) | **B1** (Threshold · $\theta$ 43–58) | **B2** (Vantage · $\theta$ 59–75) | **C1** (Effective Operational · $\theta$ 76–84) | **C2** (Mastery · $\theta$ 85–90) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tutor Speech Rate (% of Native Baseline)** | **65–75%** of L1 baseline; crisp articulation, deliberate pauses between phrases | **75–85%** of L1 baseline; clear phrasing, slight pauses at clause boundaries | **85–95%** of L1 baseline; natural rhythm, clear enunciation | **95–100%** native speed; natural connected speech & reductions | **100%** native conversational speed including lively/rapid turns | **100–110%** natural native variance (rapid, elliptical, regional) |
| **Realtime API VAD Setting** | `semantic_vad: low` (or `server_vad`: `1400–1600ms` silence) | `semantic_vad: low` (`1100–1300ms` silence) | `semantic_vad: medium` (`800–1000ms`) | `semantic_vad: medium` (`650–800ms`) | `semantic_vad: high` (`500–650ms`) | `semantic_vad: high` (`450–550ms`, natural overlap) |
| **Tutor Utterance & Turn Length** | **1–2 short clauses** (4–8 words / 8–14 moras); ≤ 5 sec/turn; one question at a time | **2–3 simple sentences** (8–14 words); ≤ 8 sec/turn; concrete single-step prompts | **2–4 connected sentences** (12–22 words); ≤ 12 sec/turn; open follow-up questions | **3–5 natural sentences** (18–30 words); ≤ 15 sec/turn; multi-part or follow-up probes | **Flexible paragraph turns** (20–40+ words when appropriate); natural conversational ratio | **Unconstrained natural turns** matching authentic adult peer discourse |
| **Lexical Range (Target Input Band)** | Top **300–500** high-frequency concrete words; max 1–2 new words per turn; prefer cognates (Cat I/II) | Top **1,000–1,500** everyday words (routines, food, travel, family); literal meanings; avoid idioms | Top **2,500–3,500** words; familiar abstract nouns (opinions, plans, work); common transparent idioms | Top **5,000–6,000** words; common collocations, phrasal verbs, discourse markers, everyday idioms | Top **8,000–10,000+** words; precise synonyms, domain vocabulary, cultural idioms, colloquialisms | Unrestricted lexicon; subtle connotations, irony, wordplay, regional slang, specialized jargon |
| **Grammar Complexity (Input & Expected Output)** | Present tense, formulaic frames, simple SVO/SOV; 1 clause/AS-unit; fixed polite register (*desu/masu*, *haeyoche*, *aap*) | Present + simple past/future; simple coordination (*and, but, because*); 1.0–1.3 clauses/AS-unit; basic polite forms | Narrative past/imperfect/future; relative & adverbial clauses (*when, if, although*); 1.3–1.7 clauses/AS-unit; plain ↔ polite awareness | Subjunctive/conditionals, passive, reported speech, complex subordination; 1.7–2.2 clauses/AS-unit; emerging *keigo* / *hapsyoche* / register shifts | Full tense-aspect-mood control, nominalization, discourse cohesion, nuanced hedging, accurate honorifics/register; 2.0–2.6 clauses/AS-unit | Effortless stylistic syntax, rhetorical inversion, ellipsis, full diglossic/honorific/regional command |
| **L1 Fallback vs. L2-Only Policy** | **20–35% strategic L1** ("sandwiching": L2 → brief L1 gloss → L2) for instructions, new vocabulary, and emotional reassurance | **5–15% targeted L1** only on comprehension breakdown or brief 3-word lexical gloss; immediately return to L2 | **< 5% L1 (L2-primary):** Resolve breakdowns via L2 paraphrase/simplification first; L1 micro-gloss only after 2 failed repairs or explicit request | **L2-only** by default; resolve unknown words via L2 circumlocution, synonyms, and examples; L1 only if explicitly requested | **Strict L2-only** including metalinguistic explanations | **Strict L2-only** (seamless peer interlocutor; code-switch only if authentic to bilingual context) |
| **Error Tolerance & Corrective Feedback** | **Very high tolerance.** Ignore minor morphology/articles/tense errors if meaning succeeds. Fix only **communication-blocking** errors via **warm explicit model + simple repeat prompt** (1 error max every 3–4 turns) | **High tolerance.** Ignore slips outside current focus. Address recurring high-frequency errors (core word order, key particles, basic tense) via **brief clarification prompt or slowed explicit model** | **Moderate tolerance.** Ignore low-impact slips during fluent narration. Use **prompts (elicitation/metalinguistic cue)** for recurring grammar targets and **salient recasts** for vocabulary gaps | **Selective precision.** Meaning is usually clear; gently address fossilized grammar errors (aspect, subjunctive, particles, register) via **conversational recasts** or end-of-thought nudge | **Refinement focus.** Target subtle **collocational unnaturalness, pragmatic register slips, and lexical imprecision** via brief, seamless recasts or alternative phrasing | **Peer-level polish.** Correct only rare stylistic, idiomatic, cultural-pragmatic, or nuance mismatches—only when learner opts into coaching mode |
| **Cognitive & Conversational Tasks (CEFR / ACTFL)** | Greetings, self-intro, naming objects, ordering single items, yes/no + choice questions, visual scene labeling | Daily routines, shopping/directions, simple past weekend recap, likes/dislikes, predictable role-plays | Narrating stories/events across time frames, explaining plans/reasons, solving travel snags, comparing familiar options | Defending opinions with evidence, handling unexpected complications, describing abstract trends, structured role-play/debate | Hypothesizing, negotiating delicate scenarios, summarizing & mediating complex ideas, adapting tone across audiences | Nuanced debate, devil's advocate, humor/irony, specialized professional/cultural analysis, rapid register-shifting |

### 2.3 Language-Specific Speech Rate Calibration Table (Syllables / Moras per Second)

Derived from Coupé et al. (2019) native baselines and De Jong / Tavakoli L2 empirical curves:

| Language | Native Baseline (`100%`) | A1 Tutor (`~70%`) | A2 Tutor (`~80%`) | B1 Tutor (`~90%`) | B2–C1 Tutor (`100%`) | Unit & Special Note |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Japanese** (`ja`) | `~8.0` | `5.2–5.8` | `6.0–6.6` | `6.8–7.4` | `7.6–8.2` | Moras/sec; avoid slurring particles (`は/が/を/に`) at A1–A2 |
| **Spanish** (`es`) | `~7.7` | `5.0–5.6` | `5.8–6.4` | `6.6–7.2` | `7.4–8.0` | Syllables/sec; reduce sinalefa elision at A1–A2 |
| **French** (`fr`) | `~6.9` | `4.5–5.0` | `5.2–5.7` | `6.0–6.4` | `6.6–7.1` | Syllables/sec; pronounce *ne* and reduce fast *enchaînement* at A1–A2 |
| **English** (`en`) | `~6.3` | `4.1–4.6` | `4.8–5.3` | `5.4–5.9` | `6.0–6.6` | Syllables/sec; avoid heavy vowel reduction/gonna at A1 |
| **German** (`de`) | `~6.1` | `4.0–4.4` | `4.6–5.1` | `5.2–5.7` | `5.8–6.3` | Syllables/sec; clear separable prefixes & consonant clusters at A1–A2 |
| **Korean** (`ko`) | `~6.5–7.0` | `4.4–4.9` | `5.1–5.7` | `5.8–6.3` | `6.5–7.2` | Syllables/sec; clear batchim/liaison boundaries at A1–A2 |
| **Hindi** (`hi`) | `~6.5–7.2` | `4.4–5.0` | `5.2–5.8` | `5.9–6.5` | `6.5–7.4` | Syllables/sec; distinct aspiration & retroflex contrast at A1–A2 |

> **Practical note for OpenAI GPT Realtime:** GPT Realtime voice output responds strongly to **prosodic and lexical prompt directives** (sentence length cap, clause simplicity, explicit phrasing pauses, and avoiding slurred contractions) combined with **VAD eagerness control**. Where the Realtime API exposes output speech `speed` (e.g., `0.85` for A1, `0.92` for A2, `1.0` for B1+), keep acoustic speed scaling modest (`≥ 0.85`) so TTS prosody does not sound robotic; rely primarily on **shorter rhythmic chunks and inter-clause pauses** for natural slow delivery.

---

## 3. Stealth / Continuous Oral Proficiency Assessment Architecture

### 3.1 System Architecture (Evidence-Centered Design in OpenSpeak)

Following **Valerie Shute's (2011) Evidence-Centered Design (ECD)**—Competency Model, Evidence Model, Task Model—and recent ACL/BEA/Interspeech findings that **hybrid deterministic-feature + LLM rubric pipelines** achieve human-rater-ceiling reliability ($\rho > 0.80$, QWK $0.75$–$0.85$; Bannò et al., 2024/2025), OpenSpeak splits assessment into a **zero-latency deterministic tier** and an **asynchronous GPT-6.2-Sol rubric tier** running inside `OpenSpeakDO`:

```mermaid
flowchart LR
    U["User Speech (WebRTC/WS)"] --> RT["GPT Realtime (Live Voice Tutor)"]
    RT -->|"Transcript + VAD turn duration"| DO["OpenSpeakDO (Cloudflare Worker)"]
    DO --> SQL[("DO SQLite: messages & profiles")]
    DO --> FE["Tier 1: Deterministic Signal Extractor (TS)"]
    FE -->|"Turn Informativeness Gate"| BUF["Evidence Window Buffer (3-5 substantive turns or >=45 L2 tokens)"]
    BUF -->|"Async via pi-durable Harness"| SOL["Tier 2: GPT-6.2-Sol Rubric Evaluator (JSON Schema)"]
    SOL --> FUSE["Kalman / Glicko Bayesian Fusion Engine"]
    FUSE --> HYST["Schmitt-Trigger Hysteresis & Dwell Resolver"]
    HYST --> SQL
    HYST -->|"Band changed OR Warmup settled"| UPD["Realtime session.update (New Rubric + VAD)"]
    UPD --> RT
```

**Why this never interrupts flow:**
- `GPT Realtime` stays completely unburdened—it never runs grading logic or outputs JSON mid-conversation.
- `GPT-6.2-Sol` runs asynchronously via OpenSpeak's existing `@earendil-works/pi-durable` `Harness` (`OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol"`), using a dedicated per-language evaluator prompt or stateless structured call so evaluation costs stay tiny (~1 call every 4–5 substantive turns, or once per turn during the 4-turn cold-start warmup).
- `session.update` is only emitted when the **resolved effective band changes** (or warmup concludes), keeping the live voice stream stable and cache-friendly.

### 3.2 Observable Signals from Transcripts & Turns

Because ASR transcripts lose some fine acoustic detail (though Realtime VAD timestamps preserve utterance duration and response latency), OpenSpeak extracts **7 complementary signal families** mapped onto the **CAF+P** triad + **Comprehension**:

| Signal Family | Tier 1 (Deterministic TS — Every Turn) | Tier 2 (GPT-6.2-Sol — Windowed Batch) | Maps to Dimension(s) | Key Pitfall & Safeguard |
| :--- | :--- | :--- | :--- | :--- |
| **1. Lexical Diversity & Range** | `Intl.Segmenter(lang, { granularity: 'word' })` word tokenization (handles Japanese/Chinese/Korean/Hindi cleanly!); sliding-window **MTLD** (McCarthy & Jarvis, 2010) over last `≥ 50` L2 tokens (never raw TTR!) | Band-level lexical sophistication (concrete survival vs. abstract/domain/idiomatic), collocation naturalness, successful circumlocution | **Complexity** | Raw TTR collapses on long turns and spikes on 3-word turns → strictly use MTLD over a `≥ 50`-token sliding window |
| **2. Syntactic Complexity** | Mean tokens per utterance; presence of language-specific subordination/conjunction markers (sanity check) | **AS-unit** segmentation (Foster, Tonkyn & Wigglesworth, 2000), clauses per AS-unit, tense/aspect/mood breadth, morphosyntactic accuracy (case, particles, verb agreement, ergativity) | **Complexity**, **Accuracy** | Formulaic chunks (*"Me gustaría mucho"*) inflate single-turn syntax → require novel recombination across turns |
| **3. Turn Length & Discourse Cohesion** | L2 content token count per turn; median substantive turn length; ratio of L2 tokens vs. tutor prompt tokens | Cohesive paragraph-level discourse vs. discrete sentences vs. isolated fragments; discourse connectors; topic elaboration | **Fluency**, **Complexity** | Short answer to a yes/no tutor question is **task-constrained**, not low proficiency → apply Elicitation Demand Gating (§3.3) |
| **4. Fluency & Self-Repair** | Estimated articulation/speech rate (`estimated_syllables / vad_speech_duration_sec`) normalized by `L1_baseline_syl_per_sec`; response latency; filler token rate | Distinguish **productive self-repair** (*"ayer fui—digo, iba a..."* = positive metacognitive monitoring at B1+) from **breakdown restarts** (abandoned clauses) | **Fluency**, **Accuracy** | ASR may auto-clean disfluencies (`gpt-4o-transcribe` normalizes punctuation/fillers) → weight speech rate & clause completeness alongside transcript disfluencies |
| **5. Comprehension Breakdowns** | Explicit repair triggers (*"what?", "slower", "no entiendo", "もう一度", "क्या मतलब"*) | Implicit breakdown detection: off-topic answer, literal misunderstanding of nuance/tense/question word, verbatim echo of tutor words without answering | **Comprehension** | One misheard word due to mic noise ≠ comprehension collapse → distinguish acoustic mishearing from semantic mismatch |
| **6. L1 Switches (Code-Switching)** | Script/language detector per token (Unicode script blocks for `ja/ko/hi` + lightweight stopword/trigram detector for `es/fr/de` vs. L1) → `l1TokenRatio` | Classify switch *function*: (a) **full-turn L1 retreat** (strong ceiling signal), (b) **lexical-gap borrowing** (*"necesito un... stapler"* = mild A2/B1 signal), (c) **metalinguistic query** (*"how do you say X?"* = neutral/positive learning strategy) | **Fluency**, **Complexity**, **Comprehension** | Do not penalize intentional metalinguistic questions as proficiency drops |
| **7. Pragmatics & Sociolinguistics** | Register marker heuristics (e.g., Japanese `-です/-ます` vs. plain; Korean `-요/-습니다`; Hindi `आप/तुम/तू`; German `Sie/du`) | Politeness/register alignment with scenario, hedging & indirectness, cultural/idiomatic appropriateness, conversational turn-taking naturalness | **Pragmatics** | Only evaluate register mismatches against the *active scenario's* social relationship |

### 3.3 Anti-Oscillation Mathematics

A naive per-turn evaluator fails catastrophically in real voice conversations: a C1 Spanish speaker replying *"Sí, claro"* or *"Exacto"* to a tutor's question would be scored A1 and suddenly spoken to like a toddler. OpenSpeak eliminates oscillation with **three stacked mathematical defenses**.

#### Defense 1: Elicitation-Demand Gating & Asymmetric Censoring (Turn Informativeness Weight $w_t$)

Before any turn updates proficiency, compute its **informativeness weight** $w_t \in [0, 1]$:

1. **Token-Floor Gate:** Count L2 content tokens $n_t$ (excluding fillers/interjections like *uh, sí, oui, はい, 네, हाँ*).
   - If $n_t < 5$ **and** no comprehension breakdown or full-L1 retreat occurred, set $w_t = 0$. The turn is logged to transcript history, **not** pushed to the proficiency evidence window.
2. **Elicitation-Demand Classification:** Tag the preceding tutor turn as:
   - `closed` (yes/no, choice, confirmation, backchannel) → **No downward evidence allowed** ($w_t^{\downarrow} = 0$). A short reply is pragmatically optimal!
   - `open_routine` (personal info, daily life, concrete description — probes A1–B1).
   - `open_complex` (narration across time, opinion + justification, hypothetical, abstract negotiation — probes B1–C2).
3. **Asymmetric Censoring Rule (IRT Floor/Ceiling Principle):**
   - **Below-ceiling performance on an easy prompt is right-censored:** If a `B2` user ($\mu = 65$) answers an `A2` routine prompt (*"¿Qué desayunaste hoy?"*) cleanly in 8 words (*"Tomé café con tostadas"*), that turn proves $\theta \ge 35$, **not** $\theta = 35$! In mathematical terms, if $y_{\text{obs}} < \mu - \sigma$ **and** `promptDemandLevel < currentBand` **and** `breakdownDetected === false` **and** `l1Retreat === false`, down-weight observation weight by $0.1\times$ (or set $w_k = 0$).
   - **Genuine downward evidence** requires *either*:
     - A comprehension breakdown or L1 retreat at or below the learner's current band, **or**
     - Sustained morphosyntactic/lexical breakdown across an `open_routine` or `open_complex` window of `≥ 45` L2 tokens.

#### Defense 2: Uncertainty-Weighted Bayesian / Kalman-Glicko Fusion

Maintain a **Gaussian latent state** $(\mu_d, \sigma_d^2)$ on the $[10, 90]$ scale for each of the 5 sub-skills $d \in \{\text{complexity}, \text{accuracy}, \text{fluency}, \text{pragmatics}, \text{comprehension}\}$ plus a weighted composite $\theta$.

1. **Glicko-Style Time-Decay Uncertainty Growth** (Glickman, 1999, 2012):  
   At the start of a new session after $\Delta t_{\text{days}}$ since the last assessment in that language:
   $$\sigma_{d,\text{prior}}^2 = \min\!\left(\sigma_{\max}^2,\; \sigma_{d,\text{prev}}^2 + \tau_{\text{lang}}^2 \cdot \Delta t_{\text{days}}\right)$$
   Typical defaults: $\sigma_{\max} = 16.0$, $\sigma_{\min} = 2.5$, $\tau_{\text{lang}} = 0.35\text{ points}/\sqrt{\text{day}}$ (so a 30-day break increases uncertainty slightly, allowing faster re-calibration on return without forgetting the learner's level).

2. **Windowed Observation Variance $r_k^2$:**  
   When the evidence buffer hits threshold (`≥ 3` informative turns **or** `≥ 45` L2 tokens in steady state; `1` turn during cold-start warmup), **GPT-6.2-Sol** evaluates the window (seeing both tutor prompts and learner turns, plus Tier-1 deterministic metrics) and outputs for each observable dimension $d$:
   - Point estimate $y_{k,d} \in [10, 90]$
   - Evidence confidence $c_{k,d} \in [0, 1]$ (0 if dimension not observable in this window)
   - Effective sample size factor $s_k = \min(1.0,\; N_{\text{L2\_tokens}} / 80)$

   Compute observation noise variance:
   $$r_{k,d}^2 = \frac{\sigma_{\text{obs,base}}^2}{\max(0.05,\; c_{k,d} \cdot s_k \cdot w_k)}$$
   where $\sigma_{\text{obs,base}} = 8.5$ (reflecting single-window LLM+human scoring noise of roughly half a CEFR band).

3. **Kalman / Conjugate Gaussian Update with Step-Clamping:**
   $$K_{k,d} = \frac{\sigma_{d,\text{prior}}^2}{\sigma_{d,\text{prior}}^2 + r_{k,d}^2}$$
   $$\delta_{k,d} = \text{clip}\!\left(K_{k,d} \cdot (y_{k,d} - \mu_{d,\text{prior}}),\; -\Delta_{\max},\; +\Delta_{\max}\right)$$
   $$\mu_{d,\text{post}} = \text{clip}\!\left(\mu_{d,\text{prior}} + \delta_{k,d},\; 10,\; 90\right)$$
   $$\sigma_{d,\text{post}}^2 = \max\!\left(\sigma_{\min}^2,\; (1 - K_{k,d})\,\sigma_{d,\text{prior}}^2 + q_{\text{drift}}^2\right)$$
   - `q_drift = 0.6` (small process noise ensuring the learner's estimate never "freezes" permanently as they improve over months—turning the Kalman filter into an **uncertainty-aware adaptive EWMA** where steady-state $K_{\infty} \approx 0.08$–$0.14$).
   - Step clamp $\Delta_{\max}$: `12.0` during cold-start `warmup` (rapid convergence), `3.5` during `steady` state (no single batch can jump a full CEFR band).

4. **Composite Overall Score $\theta$:**  
   Weighted average of sub-skills (reflecting communicative primacy in oral interaction):
   $$\theta = 0.25\,\mu_{\text{fluency}} + 0.20\,\mu_{\text{complexity}} + 0.20\,\mu_{\text{accuracy}} + 0.20\,\mu_{\text{comprehension}} + 0.15\,\mu_{\text{pragmatics}}$$
   *(At `Pre-A1`–`A2`, if pragmatics is unobservable, renormalize remaining weights over observed dimensions.)*

#### Worked Numerical Proof (Anti-Oscillation Verification)

| Scenario | Prior $(\mu, \sigma)$ | Observation $(y_k, c_k, s_k, w_k)$ | Kalman Gain $K_k$ | Posterior $\mu_{\text{post}}$ | Result |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **1. B2 user says *"Sí, claro"* to closed question** | `(64.0, 3.5)` | Gated out (`n_t = 2 < 5`, `w_k = 0`) | `0.000` | **`64.0`** | Zero movement. Still `B2`. |
| **2. B2 user gives short clean answer to A2 prompt** | `(64.0, 3.5)` | `y=38`, asymmetric censor (`w_k = 0`) | `0.000` | **`64.0`** | Zero movement. Right-censored. |
| **3. B2 user has 1 tired/off window (50 tokens)** | `(64.0, 3.5)` | `y=48, c=0.7, s=0.625, w=0.8` → $r_k^2 = 206.4$ | `0.056` | **`63.1`** (`-0.9`) | Stays solidly `B2` (cutpoint 59). |
| **4. Cold-start user (actually C1) starts uninformative** | `(35.0, 16.0)` | Turn 1: `y=76, c=0.75, s=0.6, w=1.0` → $r_k^2 = 160.6$ | `0.614` | **`47.0`** (clamped `+12`) → after 3 turns: **`75.4` (`C1`)** | Converges within 3–4 turns! |
| **5. Cold-start user (actually A1) starts uninformative** | `(35.0, 16.0)` | Turn 1 L1 retreat: `y=18, c=0.8, s=0.5, w=1.0` → $r_k^2 = 180.6$ | `0.586` | **`25.0`** (`A1`), $\sigma=10.3$ | Immediately drops to gentle `A1` scaffolding on Turn 2! |

#### Defense 3: Schmitt-Trigger Hysteresis & Dwell-Time for Band Changes

Even with smoothed $\theta$, a learner hovering near a cutpoint (e.g., `B1+`/`B2` at `59.0`) could oscillate between `58.8` and `59.2`. Apply a **Schmitt trigger** with **asymmetric margins** (promoting slightly faster than demoting to protect learner morale):

- Let $T_{\text{up}}$ be the lower threshold of the next band above `currentBand`, and $T_{\text{down}}$ be the lower threshold of `currentBand`.
- **Promote** (`currentBand → nextBand`) only if:
  1. $\theta \ge T_{\text{up}} + 1.5$ (in steady state; $+0.0$ during warmup), **AND**
  2. $\sigma_{\theta} \le 7.5$ (sufficient certainty; relaxed during warmup exit), **AND**
  3. `pendingDirection === 'up'` for **$M_{\text{up}} \ge 2$ consecutive evaluation windows**.
- **Demote** (`currentBand → prevBand`) only if:
  1. $\theta \le T_{\text{down}} - 2.5$ (wider downward buffer prevents false demotions from fatigue), **AND**
  2. `pendingDirection === 'down'` for **$M_{\text{down}} \ge 2$ consecutive evaluation windows** *(exception: immediate fast-drop if user hits 2 consecutive comprehension breakdowns + L1 retreats in the same session, ensuring the tutor never leaves a struggling user stranded)*.

### 3.4 Cold-Start Strategy (Brand-New Language)

When a user starts a language with no existing profile in `proficiency_profiles`, OpenSpeak runs a **seamless, zero-test-anxiety 3–4 turn adaptive diagnostic** modeled directly on the **ACTFL OPI** (Warm-Up → Floor Check → Ceiling Probe → Wind-Down):

1. **Optional 1-Tap Self-Calibration Prior (UI / Voice):**
   Before or during the first turn, the learner may optionally pick a self-estimate (or simply start speaking):
   - *Complete beginner ("First time")* → Prior $\mu_0 = 18, \sigma_0 = 8$ (`Pre-A1/A1`)
   - *Basics ("Travel / some study")* → Prior $\mu_0 = 32, \sigma_0 = 10$ (`A2`)
   - *Conversational ("Hold a chat")* → Prior $\mu_0 = 50, \sigma_0 = 10$ (`B1/B1+`)
   - *Advanced ("Fluent / refining")* → Prior $\mu_0 = 72, \sigma_0 = 10$ (`B2+/C1`)
   - *Skipped (just starts talking)* → Uninformative prior $\mu_0 = 35, \sigma_0 = 16$ (`A2` entry, matching OPI's standard Intermediate-entry warm-up heuristic, shifted gently down to `A2` for consumer learners).

2. **The 4-Turn Natural Warm-Up Diagnostic (Woven into Conversation):**
   During `assessmentPhase === 'warmup'`, the tutor receives a subtle diagnostic directive and `GPT-6.2-Sol` evaluates **after every substantive user turn** (`Δ_max = 12.0`):
   - **Turn 1 — Warm-Up & Entry Check:** Tutor greets warmly in L2 (with a brief L1 invitation if `μ_0 < 30`) and asks a low-stakes concrete question (*"What brings you to practicing Japanese today?"* / *"¿Qué tal tu día hoy?"*).  
     *Branch:* Silence / L1-only / 1–2 isolated words → immediate drop to `A1` with L1 sandwiching. Fluent multi-clause L2 reply → jump probe to `B1/B2`.
   - **Turn 2 — Floor Check (Confirm What They Can Do Consistently):**
     - If Turn 1 looked `A1/A2`: Ask a concrete routine question (*"What do you usually eat or do in the morning?"*) to separate `Pre-A1/A1` from `A2`.
     - If Turn 1 looked `B1+`: Ask for a brief **past-tense narration** (*"Tell me about a trip or something interesting that happened to you recently"*) — the classic ACTFL Intermediate/Advanced discriminator.
   - **Turn 3 — Ceiling Probe (Find Where Breakdown Begins):**
     - Spiral one band *up* from Turn 2's floor: for `A2`, ask *why* they prefer something (`B1` justification); for `B1`, ask a mild opinion or hypothetical (`B2` argumentation/conditional); for `B2`, introduce a nuanced abstract follow-up or register twist (`C1`).
     - Notice whether the learner sustains discourse, circumlocutes gracefully, or hits breakdown/L1 retreat.
   - **Turn 4 — Wind-Down & Steady-State Lock:**
     - Tutor smoothly drops back to the learner's comfortable $i+1$ zone so the opening feels encouraging, never like an exam.
     - `OpenSpeakDO` sets `assessmentPhase = 'steady'`, locks the initial `confirmedBand`, tightens `Δ_max` to `3.5`, and pushes a quiet `session.update` to `GPT Realtime`.

3. **User Self-Override & Live Pace Controls:**
   Learners must always have agency—both in UI settings and via natural voice commands (exposed as a new Realtime tool `adjust_tutor_calibration` or explicit UI picker):
   - **`seed_prior` ("I'm around B1"):** Resets $\mu$ to the midpoint of B1 with $\sigma = 8.0$, letting stealth assessment refine it naturally over subsequent turns.
   - **`soft_anchor` ("Push me harder / Go easier"):** Applies a temporary tutor target offset (`tutorChallengeOffset`, e.g., `+6` or `-6` $\theta$-points) while keeping the underlying estimated proficiency $\mu$ truthful.
   - **`hard_lock` ("Keep tutor locked at B2"):** Pins `effectiveTutorBand = overrideBand` for prompt generation while continuing to track `estimatedBand` silently in the background (so analytics remain accurate and the user can toggle back to adaptive mode anytime).

---

## 4. TypeScript Data Schema & Cloudflare Durable Object SQLite Storage

### 4.1 Design Principles for OpenSpeak

- **Strict Per-Language Isolation:** Key every profile by canonical BCP-47 primary language subtag (`es`, `fr`, `de`, `ja`, `ko`, `hi`, `zh`, `en`, etc.) normalized via `Intl.Locale`. A user can be `C1` in `es`, `A1` in `ja`, and `B1+` in `fr` simultaneously, each with its own posterior, warmup state, override, and observation history.
- **Additive Integration with `OpenSpeakDO`:** Fits directly alongside `openspeak_meta`, `openspeak_messages`, and `openspeak_ambient` in [`worker/src/index.ts`](../../worker/src/index.ts) using Cloudflare DO's synchronous `this.ctx.storage.sql` API.
- **Full Auditability & Reproducibility:** Store both the live summary row (`openspeak_proficiency_profiles`) and append-only window evaluations (`openspeak_proficiency_observations`) so band transitions can be inspected, debugged, or replayed if calibration weights are tuned.

### 4.2 TypeScript Types (`packages/core/src/proficiency/types.ts`)

```typescript
/** Canonical CEFR Companion Volume (2020) bands including Pre-A1 and Plus levels */
export type CefrBand =
  | 'Pre-A1'
  | 'A1'
  | 'A2'
  | 'A2+'
  | 'B1'
  | 'B1+'
  | 'B2'
  | 'B2+'
  | 'C1'
  | 'C2';

export type ProficiencyDimension =
  | 'complexity'
  | 'accuracy'
  | 'fluency'
  | 'pragmatics'
  | 'comprehension';

export type FsiDifficultyCategory = 1 | 2 | 3 | 4;

export type AssessmentPhase = 'uninitialized' | 'warmup' | 'steady';

export type OverrideMode = 'none' | 'seed_prior' | 'soft_anchor' | 'hard_lock';

export type ElicitationDemand = 'closed' | 'open_routine' | 'open_complex';

export type L1SwitchType =
  | 'none'
  | 'metalinguistic_query'
  | 'lexical_gap_borrowing'
  | 'full_turn_retreat';

/** Gaussian posterior estimate on the continuous [10, 90] latent scale */
export interface LatentEstimate {
  /** Posterior mean on [10, 90] scale (aligned to GSE/CEFR cutpoints) */
  mu: number;
  /** Posterior standard deviation (uncertainty); decays with evidence, grows with time */
  sigma: number;
  /** Total informative observation windows contributing to this estimate */
  sampleCount: number;
  /** Epoch ms of last update */
  updatedAt: number;
}

/** Schmitt-trigger hysteresis tracker preventing rapid band oscillation */
export interface HysteresisState {
  pendingDirection: 'up' | 'down' | null;
  pendingTargetBand: CefrBand | null;
  consecutiveWindows: number;
  lastTransitionAt: number | null;
}

/** Cold-start OPI-style 4-turn warmup state */
export interface WarmupState {
  phase: AssessmentPhase;
  completedTurns: number;
  targetTurns: number; // default: 4
  floorConfirmed: boolean;
  ceilingProbed: boolean;
  initialSelfPlacement: CefrBand | null;
}

/** User-initiated calibration or level override */
export interface UserCalibrationOverride {
  mode: OverrideMode;
  /** Pinned or anchored band (used for 'hard_lock' and 'seed_prior') */
  overrideBand: CefrBand | null;
  /** Continuous challenge offset in theta points (e.g., -6 = easier, +6 = harder) */
  challengeOffset: number;
  /** Optional explicit L1 scaffolding preference overriding band default */
  l1PolicyOverride: 'auto' | 'l2_only' | 'allow_l1_help';
  updatedAt: number | null;
}

/** Per-language proficiency profile — one independent record per BCP-47 language code */
export interface LanguageProficiencyProfile {
  /** Canonical BCP-47 language code (e.g., "es", "ja", "ko", "hi", "fr", "de") */
  languageCode: string;
  /** Display name (e.g., "Spanish", "Japanese") */
  languageName: string;
  /** User's primary/native interface language for L1 scaffolding (e.g., "en") */
  nativeLanguageCode: string;
  /** FSI typological difficulty category (1–4) relative to nativeLanguageCode */
  fsiCategory: FsiDifficultyCategory;

  /** Composite continuous ability estimate on [10, 90] */
  overall: LatentEstimate;
  /** Independent CAF+P + Comprehension posteriors (captures jagged learner profiles) */
  dimensions: Record<ProficiencyDimension, LatentEstimate>;

  /** Hysteresis-stabilized estimated CEFR band */
  confirmedBand: CefrBand;
  /** Effective band driving GPT Realtime prompts (respects hard_lock / challengeOffset) */
  effectiveTutorBand: CefrBand;

  hysteresis: HysteresisState;
  warmup: WarmupState;
  override: UserCalibrationOverride;

  /** Rolling deterministic fluency/lexical stats (sliding window over recent L2 turns) */
  rollingMetrics: {
    mtldWindow50: number | null;
    medianSubstantiveL2Tokens: number | null;
    meanNormalizedSpeechRate: number | null; // ratio vs language native baseline (e.g., 0.72)
    recentL1Ratio: number; // 0.0–1.0 over last 5 turns
    totalSubstantiveTurns: number;
    totalL2TokensObserved: number;
  };

  /** Compact language-specific pedagogical notes (e.g. recurring grammar targets, register) */
  activeFocusAreas: string[];
  createdAt: number;
  updatedAt: number;
}

/** Tier-1 deterministic metrics extracted per user turn in TypeScript */
export interface TurnDeterministicSignals {
  messageId: string;
  languageCode: string;
  timestamp: number;
  l2TokenCount: number;
  l2ContentTokenCount: number;
  l1TokenCount: number;
  l1Ratio: number;
  estimatedSyllables: number;
  speechDurationMs: number | null; // from Realtime VAD speech_started -> speech_stopped
  normalizedSpeechRate: number | null;
  explicitRepairTrigger: boolean;
  informative: boolean; // false for short closed backchannels
}

/** Tier-2 structured JSON output returned by GPT-6.2-Sol for an evidence window */
export interface WindowEvaluatorOutput {
  languageCode: string;
  elicitationDemand: ElicitationDemand;
  breakdownDetected: boolean;
  l1SwitchType: L1SwitchType;
  /** Estimated scores [10, 90] and confidences [0, 1] per dimension */
  scores: Record<
    ProficiencyDimension,
    {
      theta: number;
      confidence: number; // 0 = not observable in this window
      evidenceQuote?: string;
    }
  >;
  /** Estimated clauses per AS-unit across substantive learner turns */
  clausesPerAsUnit: number | null;
  /** Whether learner demonstrated productive self-repair */
  productiveSelfRepair: boolean;
  /** Sociolinguistic register notes (e.g., "consistent desu/masu", "missed aap register") */
  registerObservation: string | null;
  /** Up to 3 concise pedagogical focus targets for next turns */
  suggestedFocusAreas: string[];
  /** One-sentence audit rationale */
  rationale: string;
}

/** Compiled behavioral directives injected into GPT Realtime session.update */
export interface TutorBehaviorProfile {
  targetBand: CefrBand;
  targetTheta: number; // learner mu + i+1 offset (typically +5)
  speechRatePctOfNative: [number, number]; // e.g. [0.75, 0.85]
  realtimeAudioSpeed: number; // clamped [0.85, 1.05] for natural prosody
  vadEagerness: 'low' | 'medium' | 'high';
  vadSilenceMs: number;
  maxSentencesPerTurn: number;
  maxL1Ratio: number; // 0.0 to 0.35
  l1ScaffoldingMode: 'sandwich' | 'micro_gloss_on_breakdown' | 'l2_paraphrase_first' | 'l2_only';
  feedbackStrategy: 'high_tolerance_model_prompt' | 'prompt_and_salient_recast' | 'conversational_recast' | 'pragmatic_polish';
  diagnosticDirective: string | null; // non-null during 4-turn warmup
  promptBlock: string; // compiled text appended to buildInstructions()
}
```

### 4.3 Cloudflare Durable Object SQLite Schema

Designed to plug directly into `OpenSpeakDO.#initTables()` in [`worker/src/index.ts`](../../worker/src/index.ts):

```sql
-- One row per target language per Durable Object (user/session scope)
CREATE TABLE IF NOT EXISTS openspeak_proficiency_profiles (
  language_code TEXT PRIMARY KEY,          -- Canonical BCP-47, e.g., 'es', 'ja', 'ko', 'hi'
  language_name TEXT NOT NULL,
  native_language_code TEXT NOT NULL DEFAULT 'en',
  fsi_category INTEGER NOT NULL DEFAULT 1, -- 1..4

  -- Overall latent Gaussian posterior [10, 90]
  overall_mu REAL NOT NULL,
  overall_sigma REAL NOT NULL,
  overall_sample_count INTEGER NOT NULL DEFAULT 0,

  -- Confirmed vs. effective tutor band (CEFR 2020 + Plus)
  confirmed_band TEXT NOT NULL,
  effective_tutor_band TEXT NOT NULL,

  -- Structured sub-skill posteriors, hysteresis, warmup, override, and rolling metrics
  dimensions_json TEXT NOT NULL,           -- Record<ProficiencyDimension, LatentEstimate>
  hysteresis_json TEXT NOT NULL,           -- HysteresisState
  warmup_json TEXT NOT NULL,               -- WarmupState
  override_json TEXT NOT NULL,             -- UserCalibrationOverride
  rolling_metrics_json TEXT NOT NULL,      -- rolling MTLD, speech rate, token totals
  active_focus_areas_json TEXT NOT NULL DEFAULT '[]',

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Unbatched informative turns awaiting the next GPT-6.2-Sol evaluation window
CREATE TABLE IF NOT EXISTS openspeak_proficiency_turn_buffer (
  message_id TEXT PRIMARY KEY,
  language_code TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  prompt_text TEXT NOT NULL,               -- Preceding tutor turn (needed for elicitation gating)
  user_text TEXT NOT NULL,
  signals_json TEXT NOT NULL,              -- TurnDeterministicSignals
  evaluated_at INTEGER                     -- NULL until consumed by an observation batch
);

CREATE INDEX IF NOT EXISTS idx_proficiency_buffer_pending
  ON openspeak_proficiency_turn_buffer (language_code, evaluated_at, timestamp ASC);

-- Append-only audit log of every GPT-6.2-Sol window evaluation & Bayesian update
CREATE TABLE IF NOT EXISTS openspeak_proficiency_observations (
  id TEXT PRIMARY KEY,
  language_code TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  message_ids_json TEXT NOT NULL,          -- Array of user message IDs in this batch
  l2_token_count INTEGER NOT NULL,
  elicitation_demand TEXT NOT NULL,        -- 'closed' | 'open_routine' | 'open_complex'
  effective_weight REAL NOT NULL,          -- Final gated w_k in [0, 1]
  evaluator_output_json TEXT NOT NULL,     -- WindowEvaluatorOutput
  prior_mu REAL NOT NULL,
  post_mu REAL NOT NULL,
  post_sigma REAL NOT NULL,
  band_before TEXT NOT NULL,
  band_after TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proficiency_obs_lang_ts
  ON openspeak_proficiency_observations (language_code, timestamp DESC);
```

> **Note on `openspeak_messages` and per-language isolation:** Currently `openspeak_messages` and `openspeak_meta` (`memory_summary`, `known_vocabulary`) in [`worker/src/index.ts`](../../worker/src/index.ts) are single-language per DO. Adding a nullable `language_code TEXT` column to `openspeak_messages` (plus keying memory/vocabulary per language) ensures switching from Spanish (`C1`) to Japanese (`A1`) never leaks Spanish vocabulary or C1 summaries into the Japanese tutor context.

### 4.4 Reference Bayesian + Hysteresis Update Implementation (TypeScript)

```typescript
export const CEFR_CUTPOINTS: ReadonlyArray<{ band: CefrBand; min: number; max: number }> = [
  { band: 'Pre-A1', min: 10, max: 21.99 },
  { band: 'A1',     min: 22, max: 29.99 },
  { band: 'A2',     min: 30, max: 35.99 },
  { band: 'A2+',    min: 36, max: 42.99 },
  { band: 'B1',     min: 43, max: 50.99 },
  { band: 'B1+',    min: 51, max: 58.99 },
  { band: 'B2',     min: 59, max: 66.99 },
  { band: 'B2+',    min: 67, max: 75.99 },
  { band: 'C1',     min: 76, max: 84.99 },
  { band: 'C2',     min: 85, max: 90.00 },
];

const DIMENSION_WEIGHTS: Record<ProficiencyDimension, number> = {
  fluency: 0.25,
  complexity: 0.20,
  accuracy: 0.20,
  comprehension: 0.20,
  pragmatics: 0.15,
};

const PARAMS = {
  sigmaMin: 2.5,
  sigmaMax: 16.0,
  obsBaseSigma: 8.5,
  driftSigma: 0.6,
  timeDecayTauPerSqrtDay: 0.35,
  warmupMaxStep: 12.0,
  steadyMaxStep: 3.5,
  hysteresisUpMargin: 1.5,
  hysteresisDownMargin: 2.5,
  requiredDwellWindows: 2,
} as const;

export function thetaToBand(theta: number): CefrBand {
  const clamped = Math.max(10, Math.min(90, theta));
  for (const row of CEFR_CUTPOINTS) {
    if (clamped >= row.min && clamped <= row.max) return row.band;
  }
  return 'C2';
}

export function bandIndex(band: CefrBand): number {
  return CEFR_CUTPOINTS.findIndex((c) => c.band === band);
}

export function applyWindowObservation(
  profile: LanguageProficiencyProfile,
  obs: WindowEvaluatorOutput,
  windowL2Tokens: number,
  nowMs = Date.now(),
): LanguageProficiencyProfile {
  const isWarmup = profile.warmup.phase === 'warmup';
  const maxStep = isWarmup ? PARAMS.warmupMaxStep : PARAMS.steadyMaxStep;
  const elapsedDays = Math.max(0, (nowMs - profile.overall.updatedAt) / 86_400_000);
  const sampleFactor = Math.min(1.0, windowL2Tokens / 80);

  // Defense 1: Asymmetric Elicitation Gate
  let windowWeight = 1.0;
  if (obs.elicitationDemand === 'closed' && !obs.breakdownDetected && obs.l1SwitchType !== 'full_turn_retreat') {
    windowWeight = 0.0;
  } else if (windowL2Tokens < 12 && !obs.breakdownDetected && obs.l1SwitchType !== 'full_turn_retreat') {
    windowWeight = isWarmup ? 0.5 : 0.15;
  }

  // Defense 2: Per-dimension Kalman/Glicko update
  const nextDims = { ...profile.dimensions };
  let weightedMuSum = 0;
  let weightedSigmaSum = 0;
  let weightTotal = 0;

  for (const dim of Object.keys(DIMENSION_WEIGHTS) as ProficiencyDimension[]) {
    const prev = profile.dimensions[dim];
    const priorVar = Math.min(
      PARAMS.sigmaMax ** 2,
      prev.sigma ** 2 + PARAMS.timeDecayTauPerSqrtDay ** 2 * elapsedDays,
    );

    const score = obs.scores[dim];
    let dimWeight = windowWeight;

    // Asymmetric censoring: easy prompt without breakdown cannot pull down a higher-band learner
    const isEasyPromptBelowLevel =
      obs.elicitationDemand === 'open_routine' &&
      score.theta < prev.mu - prev.sigma &&
      bandIndex(profile.confirmedBand) >= bandIndex('B2') &&
      !obs.breakdownDetected &&
      obs.l1SwitchType !== 'full_turn_retreat';
    if (isEasyPromptBelowLevel) {
      dimWeight = 0.0;
    }

    let postMu = prev.mu;
    let postVar = priorVar;
    let nextCount = prev.sampleCount;

    if (dimWeight > 0 && score.confidence >= 0.15) {
      const effSignal = Math.max(0.05, score.confidence * Math.max(0.25, sampleFactor) * dimWeight);
      const obsVar = (PARAMS.obsBaseSigma ** 2) / effSignal;
      const gain = priorVar / (priorVar + obsVar);
      const delta = Math.max(-maxStep, Math.min(maxStep, gain * (score.theta - prev.mu)));
      postMu = Math.max(10, Math.min(90, prev.mu + delta));
      postVar = Math.max(PARAMS.sigmaMin ** 2, (1 - gain) * priorVar + PARAMS.driftSigma ** 2);
      nextCount += 1;
    }

    nextDims[dim] = {
      mu: Number(postMu.toFixed(2)),
      sigma: Number(Math.sqrt(postVar).toFixed(2)),
      sampleCount: nextCount,
      updatedAt: nowMs,
    };

    const w = DIMENSION_WEIGHTS[dim];
    weightedMuSum += w * postMu;
    weightedSigmaSum += w * Math.sqrt(postVar);
    weightTotal += w;
  }

  const nextOverallMu = Number((weightedMuSum / weightTotal).toFixed(2));
  // Conservative comonotonic composite SD (accounts for strong positive correlation across CAF+P sub-skills)
  const nextOverallSigma = Number((weightedSigmaSum / weightTotal).toFixed(2));

  // Defense 3: Schmitt-Trigger Hysteresis & Dwell-Time Band Resolution
  const curIdx = bandIndex(profile.confirmedBand);
  const curCut = CEFR_CUTPOINTS[curIdx];
  const nextCut = CEFR_CUTPOINTS[curIdx + 1];
  const hyst = { ...profile.hysteresis };
  let nextConfirmedBand = profile.confirmedBand;

  if (isWarmup) {
    // During cold-start warmup, allow direct snapping after each probe turn
    nextConfirmedBand = thetaToBand(nextOverallMu);
    hyst.pendingDirection = null;
    hyst.pendingTargetBand = null;
    hyst.consecutiveWindows = 0;
  } else {
    const wantsUp = nextCut !== undefined && nextOverallMu >= nextCut.min + PARAMS.hysteresisUpMargin;
    const wantsDown = curIdx > 0 && nextOverallMu <= curCut.min - PARAMS.hysteresisDownMargin;
    const fastDropEmergency =
      curIdx > 0 && obs.breakdownDetected && obs.l1SwitchType === 'full_turn_retreat';

    if (wantsUp && nextOverallSigma <= 7.5) {
      const target = CEFR_CUTPOINTS[curIdx + 1].band;
      hyst.consecutiveWindows = hyst.pendingDirection === 'up' ? hyst.consecutiveWindows + 1 : 1;
      hyst.pendingDirection = 'up';
      hyst.pendingTargetBand = target;
      if (hyst.consecutiveWindows >= PARAMS.requiredDwellWindows) {
        nextConfirmedBand = target;
        hyst.pendingDirection = null;
        hyst.pendingTargetBand = null;
        hyst.consecutiveWindows = 0;
        hyst.lastTransitionAt = nowMs;
      }
    } else if (wantsDown || fastDropEmergency) {
      const target = CEFR_CUTPOINTS[curIdx - 1].band;
      hyst.consecutiveWindows = hyst.pendingDirection === 'down' ? hyst.consecutiveWindows + 1 : 1;
      hyst.pendingDirection = 'down';
      hyst.pendingTargetBand = target;
      if (hyst.consecutiveWindows >= PARAMS.requiredDwellWindows) {
        nextConfirmedBand = target;
        hyst.pendingDirection = null;
        hyst.pendingTargetBand = null;
        hyst.consecutiveWindows = 0;
        hyst.lastTransitionAt = nowMs;
      }
    } else {
      hyst.pendingDirection = null;
      hyst.pendingTargetBand = null;
      hyst.consecutiveWindows = 0;
    }
  }

  // Advance warmup phase
  const nextWarmup = { ...profile.warmup };
  if (isWarmup) {
    nextWarmup.completedTurns += 1;
    if (nextWarmup.completedTurns >= nextWarmup.targetTurns) {
      nextWarmup.phase = 'steady';
    }
  }

  // Resolve effective tutor band respecting user override
  const effectiveTutorBand =
    profile.override.mode === 'hard_lock' && profile.override.overrideBand
      ? profile.override.overrideBand
      : thetaToBand(nextOverallMu + profile.override.challengeOffset);

  return {
    ...profile,
    overall: {
      mu: nextOverallMu,
      sigma: nextOverallSigma,
      sampleCount: profile.overall.sampleCount + (windowWeight > 0 ? 1 : 0),
      updatedAt: nowMs,
    },
    dimensions: nextDims,
    confirmedBand: nextConfirmedBand,
    effectiveTutorBand,
    hysteresis: hyst,
    warmup: nextWarmup,
    activeFocusAreas:
      obs.suggestedFocusAreas.length > 0
        ? obs.suggestedFocusAreas.slice(0, 3)
        : profile.activeFocusAreas,
    updatedAt: nowMs,
  };
}
```

---

## 5. OpenSpeak Integration Plan & Validation Protocol

### 5.1 Direct Codebase Touchpoints

1. **Shared Core (`packages/core/src/proficiency/`):**
   - `types.ts`: Schema above (`LanguageProficiencyProfile`, `TutorBehaviorProfile`, `WindowEvaluatorOutput`).
   - `rubric.ts`: Language-aware `compileTutorBehavior(profile)` returning speech-rate directives, L1 scaffolding instructions, corrective feedback rules, and VAD settings.
   - `signals.ts`: Tier-1 deterministic extractor using `Intl.Segmenter`, Unicode script detection for non-Latin L1/L2 ratios, and sliding-window MTLD (`threshold = 0.72`).
   - `fusion.ts`: `applyWindowObservation()` Bayesian/Kalman + hysteresis engine.
2. **Realtime Protocol ([`packages/core/src/realtime/protocol.ts`](../../packages/core/src/realtime/protocol.ts)):**
   - Update `buildInstructions(learningLanguage, memory, scene, behaviorProfile)` to replace the hardcoded `"never speak English"` sentence with `behaviorProfile.promptBlock` (preserving strict L2-only for `B2–C2` and user-pinned L2-only mode, while enabling research-backed scaffolding for `Pre-A1–A2+`).
   - Update `buildSessionUpdateEvent()` to dynamically set `turn_detection.eagerness` (`low` for `Pre-A1–A2+`, `medium` for `B1–B2+`, `high` for `C1–C2`) and `silence_duration_ms`.
   - Add a Realtime tool `adjust_tutor_calibration` so learners can say *"Speak a bit slower"* or *"Treat me like a B2 speaker"* mid-conversation.
3. **Cloudflare Worker DO ([`worker/src/index.ts`](../../worker/src/index.ts)):**
   - Add the 3 `openspeak_proficiency_*` tables in `#initTables()`.
   - When `set_learning_language` fires, load (or cold-start initialize) that language's row from `openspeak_proficiency_profiles` without touching any other language's profile.
   - On each finalized user speech message, run Tier-1 signal extraction synchronously (~1ms) and insert into `openspeak_proficiency_turn_buffer`. When the pending buffer hits threshold (`1` turn in `warmup`, `3` informative turns or `≥ 45` L2 tokens in `steady`), dispatch a background `GPT-6.2-Sol` structured-output evaluation via `#harness`, run `applyWindowObservation()`, persist, and broadcast updated `TutorBehaviorProfile` to the client for `session.update` if `effectiveTutorBand` changed.

### 5.2 Empirical Validation & Regression Tests

Before shipping to learners, validate the pipeline against four automated test suites:
1. **Oscillation Stress Suite (Unit):** Feed 20 consecutive closed backchannel turns (*"Sí"*, *"Claro"*, *"はい"*, *"네"*) to a `B2` profile → assert `0.0` change in $\mu$ and zero band transitions. Feed 1 noisy slip window → assert band remains `B2`.
2. **Cold-Start Convergence Suite (Simulated Conversations):** Simulate `Pre-A1`, `A2`, `B1+`, and `C1` learners across Spanish, Japanese, Korean, and Hindi from an uninformative prior → assert convergence within $\pm 1$ adjacent band by Turn 4.
3. **Multilingual Isolation Suite:** Interleave `C1` Spanish and `A1` Japanese sessions in the same `OpenSpeakDO` instance → assert completely independent posteriors, VAD settings, and L1 policies.
4. **Human-Anchor Calibration (Offline Benchmark):** Score labeled spoken transcripts from public CEFR-annotated L2 corpora (e.g., **ICNALE Spoken Dialogue**, **NICT-JLE**, **MERLIN/L2 spoken samples**) with the `GPT-6.2-Sol` evaluator prompt and verify **Quadratic Weighted Kappa (QWK) $\ge 0.75$** and **Spearman $\rho \ge 0.80$** before tuning `obsBaseSigma`.

---

## References

1. **ACTFL** (2024). *ACTFL Proficiency Guidelines 2024* (4th ed.). American Council on the Teaching of Foreign Languages.
2. **ACTFL** (2016). *Assigning CEFR Ratings to ACTFL Assessments*. American Council on the Teaching of Foreign Languages.
3. **Bannò, S., Rais, R., Knill, K., & Gales, M.** (2024/2025). Automated Spoken Language Assessment with Foundation Models and Large Language Models mapped to CEFR. *ALTA Institute, University of Cambridge* (Interspeech / BEA / arXiv).
4. **Council of Europe** (2001). *Common European Framework of Reference for Languages: Learning, Teaching, Assessment*. Cambridge University Press.
5. **Council of Europe** (2020). *Common European Framework of Reference for Languages: Learning, Teaching, Assessment — Companion Volume*. Council of Europe Publishing, Strasbourg.
6. **Coupé, C., Oh, Y. M., Dediu, D., & Pellegrino, F.** (2019). Different languages, similar encoding efficiency: Comparable information rates across the human communicative niche. *Science Advances*, 5(9), eaaw2594.
7. **De Jong, N. H., & Wempe, T.** (2009). Praat script to detect syllable nuclei and measure speech rate automatically. *Behavior Research Methods*, 41(2), 385–390.
8. **Foreign Service Institute (FSI)** (2024). *Foreign Language Training — Language Difficulty Categories*. U.S. Department of State.
9. **Foster, P., Tonkyn, A., & Wigglesworth, G.** (2000). Measuring spoken language: A unit for all reasons. *Applied Linguistics*, 21(3), 354–375.
10. **Glickman, M. E.** (1999; 2012). Parameter estimation in large dynamic paired comparison experiments (Glicko / Glicko-2). *Journal of the Royal Statistical Society: Series C*, 48(3), 377–394.
11. **Housen, A., & Kuiken, F.** (2009). Complexity, accuracy, and fluency in second language acquisition. *Applied Linguistics*, 30(4), 461–473.
12. **Interagency Language Roundtable (ILR)** (2011). *ILR Language Skill Level Descriptions — Speaking*. U.S. Government.
13. **Japan Foundation** (2010; 2017). *JF Standard for Japanese-Language Education* (CEFR-aligned oral/interactive framework).
14. **Kormos, J.** (2006). *Speech Production and Second Language Acquisition*. Lawrence Erlbaum Associates.
15. **Krashen, S. D.** (1985). *The Input Hypothesis: Issues and Implications*. Longman.
16. **Long, M. H.** (1996). The role of the linguistic environment in second language acquisition. In W. Ritchie & T. Bhatia (Eds.), *Handbook of Second Language Acquisition* (pp. 413–468). Academic Press.
17. **Lyster, R., & Ranta, L.** (1997). Corrective feedback and learner uptake: Negotiation of form in communicative classrooms. *Studies in Second Language Acquisition*, 19(1), 37–66.
18. **Lyster, R., & Saito, K.** (2010). Oral feedback in classroom SLA: A meta-analysis. *Studies in Second Language Acquisition*, 32(2), 265–302.
19. **Macaro, E.** (2001). Analysing student teachers' codeswitching in foreign language classrooms: Theories and decision making. *The Modern Language Journal*, 85(4), 531–548.
20. **McCarthy, P. M., & Jarvis, S.** (2010). MTLD, vocd-D, and HD-D: A validation study of sophisticated approaches to lexical diversity assessment. *Behavior Research Methods*, 42(2), 381–392.
21. **Nation, P.** (2003). The role of the first language in foreign language learning. *Asian EFL Journal*, 5(2), 1–8.
22. **Pearson Education** (2019–2024). *Global Scale of English (GSE) Learning Objectives for Adult Learners* (10–90 CEFR-aligned scale).
23. **Pellegrino, F., Coupé, C., & Marsico, E.** (2011). A cross-language perspective on speech information rate. *Language*, 87(3), 539–558.
24. **Settles, B., LaFlair, G. T., & Hagiwara, M.** (2020). Machine learning–driven language assessment. *Transactions of the Association for Computational Linguistics (TACL)*, 8, 247–263.
25. **Shute, V. J.** (2011). Stealth assessment in computer-based games to support learning. In S. Tobias & J. D. Fletcher (Eds.), *Computer Games and Instruction* (pp. 503–524). Information Age Publishing.
26. **Swain, M., & Lapkin, S.** (2000). Task-based second language learning: The uses of the first language. *Language Teaching Research*, 4(3), 251–274.
27. **Tavakoli, P., Nakatsuhara, F., & Hunter, A.-M.** (2020). Aspects of fluency across assessed levels of speaking proficiency. *The Modern Language Journal*, 104(1), 169–191.
