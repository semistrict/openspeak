# Interest-Driven Language Learning, Comprehensible Input, and Personalized Micro-Podcasts for OpenSpeak

> **Document ID:** `docs/research/02-interest-driven-comprehensible-input.md`  
> **Target Stack:** OpenAI GPT Realtime (`gpt-realtime-2.1`), `gpt-6.2-sol` sub-agents, Cloudflare Workers + Durable Objects SQLite (`OpenSpeakDO`, `@earendil-works/pi-durable`), React Native / Electron / Expo clients.  
> **Research Focus:** Second Language Acquisition (SLA) evidence and concrete product/system architecture for interest-driven instruction, Conversational Islands, personal domain lexicons, and level-calibrated ($i+1$) narrow-listening micro-podcasts.

---

## Executive Thesis

Most language apps fail adult learners for two structural reasons: they teach **generic textbook topics** (airports, apples, weather) that trigger low intrinsic motivation and an adult "identity gap," and they jump across disconnected themes every lesson, preventing natural lexical recycling.

Second Language Acquisition (SLA) research points to a much faster, more durable path—one that a real-time voice + reasoning-LLM architecture like OpenSpeak is uniquely equipped to deliver:

1. **Make input *narrow* and *compelling*:** Focus listening and conversation on the learner's real work, hobbies, obsessions, and media so existing L1 conceptual schemas scaffold L2 comprehension (Krashen, 1996, 2011; Dupuy, 1999; Chang, 2019).
2. **Exploit the "Core + Personal 200" lexical shortcut:** Technical and domain-specific vocabulary accounts for **20%–30% of running words** in specialized discourse (Chung & Nation, 2003). Combining ~1,000 high-frequency spoken words with ~200 words from a learner's actual life pushes them into the **95%–98% lexical coverage zone** (Nation, 2006; van Zeeland & Schmitt, 2013) for their real conversations months ahead of generic curricula.
3. **Pair comprehensible input with rehearsed Conversational Islands and immediate voice output:** Use Boris Shekhtman's **Islands** method (Shekhtman, 2003/2020) so learners can speak smoothly about *who they actually are* from A1 onward, and close every 60–90s micro-podcast with an immediate live discussion in `gpt-realtime-2.1`—operationalizing **Nation's Four Strands** (2007), **Swain's Output Hypothesis** (1985, 1995), and **Long's Interaction Hypothesis** (1996).

---

## 1. SLA Evidence Summary & Primary Literature

### 1.1 Comprehensible Input ($i+1$), Compelling Input, and the Input–Output Loop

Stephen Krashen's **Input Hypothesis** (Krashen, 1982, 1985) posits that humans acquire language primarily by understanding messages containing linguistic elements slightly beyond their current competence ($i+1$), while anxiety and low motivation raise an **Affective Filter** that blocks acquisition. Krashen later sharpened this into the **Compelling Input Hypothesis** (Krashen, 2011): input should not merely be "interesting," it should be so personally engrossing that the learner temporarily forgets they are processing a second language.

However, four decades of post-Krashen SLA research demonstrate that **comprehensible input alone is necessary but insufficient** for accurate, fluent speaking:
- **Swain's Output Hypothesis (Swain, 1985, 1995):** Producing speech forces learners out of semantic guessing into syntactic processing. Output serves three distinct acquisitional functions: (1) *noticing* gaps between what they want to say and what they can say, (2) *hypothesis-testing* new forms against a responsive interlocutor, and (3) *metalinguistic reflection*.
- **Long's Interaction Hypothesis (Long, 1996):** Acquisition accelerates during live **negotiation for meaning**—clarification requests, comprehension checks, and natural recasts—because input is dynamically tailored to the learner's exact breakdown point.
- **Nation's Four Strands (Nation, 2007):** A balanced language curriculum allocates roughly 25% each to (1) *meaning-focused input* (listening/reading at 95–98% known words), (2) *meaning-focused output* (speaking/writing about real messages), (3) *language-focused learning* (deliberate noticing of phrases, glosses, recasts), and (4) *fluency development* (fast, smooth use of already-known language with zero new vocabulary).

**Implication for OpenSpeak:** A voice-only chat hits output and interaction well, but often lacks structured *meaning-focused input* and *fluency development*. Adding 60–90s interest-driven micro-podcasts (input) + press-and-hold phrase glosses (language-focused noticing) + Conversational Islands (fluency development) + live `gpt-realtime-2.1` discussion (pushed output & interaction) covers **all four of Nation's strands** in a single seamless loop.

---

### 1.2 Narrow Reading & Narrow Listening

Krashen introduced **Narrow Listening** (Krashen, 1996) as the aural counterpart to **Narrow Reading** (Krashen, 2004): instead of sampling unrelated textbook dialogues every day, learners listen repeatedly to short recordings centered on a **single self-selected topic, series, or speaker**, shifting topics gradually only after building comfort.

Why narrow listening dramatically outperforms topic-hopping:
1. **Top-Down Schema Scaffolding:** An adult software engineer, parent, baker, or climber already knows the concepts, causal relationships, and trade-offs of their domain in L1. That background knowledge drastically lowers working-memory load during real-time L2 auditory decoding, turning otherwise opaque speech into comprehensible $i+1$ input (Krashen, 1996; Dupuy, 1999).
2. **Organic Lexical Recycling:** Incidental vocabulary acquisition depends heavily on repeated contextual encounters. In a meta-analysis of 26 empirical studies (45 effect sizes), Uchihara, Webb, and Yanagisawa (2019) established a robust positive correlation ($r = .34$) between encounter frequency and incidental word learning, with meaningful retention gains typically requiring multiple spaced exposures. Corpus and intervention studies confirm that staying within one topic concentrates domain vocabulary and collocations naturally instead of diluting them across unrelated themes (Schmitt & Carter, 2000; Kang, 2015; Webb & Rodgers, 2009).
3. **Empirical Gains in Listening, Vocabulary, Pronunciation, and Confidence:**
   - **Dupuy (1999)** tested narrow listening with university French FL learners and documented improvements in listening comprehension, vocabulary retention, oral fluency, and markedly lower anxiety toward authentic native speech.
   - **Chang (2019)** (*Studies in Second Language Acquisition*) demonstrated significant L2 vocabulary acquisition gains from narrow reading and narrow listening sequences compared to unrelated text sets.
   - **Tsang (2022)** showed that an interest-aligned narrow listening ("MP3 flood") program significantly improved ESL learners' pronunciation and oral fluency while transforming homework into an intrinsically enjoyable habit.

---

### 1.3 Boris Shekhtman's "Conversational Islands" Method

Former Foreign Service Institute (FSI) instructor Boris Shekhtman (*How to Improve Your Foreign Language Immediately*, 2003; 4th ed. 2020) framed live L2 conversation as **swimming in open ocean**: improvising every sentence from scratch exhausts working memory and triggers cognitive panic. His signature remedy is building **Language Islands** (Conversational Islands):

- **Definition:** A short, personally true, idiomatic, well-rehearsed spoken chunk or mini-monologue (30–90 seconds at intermediate levels; 3–4 crisp sentences at A1) about a topic central to the learner's identity—their job, a core hobby, a favorite show, an opinion, or a memorable story.
- **Structural Anatomy:**
  1. **Bridge-In ("Shifting Gears"):** A natural pivot phrase to steer open conversation onto familiar ground (e.g., *"Speaking of weekends, I actually spend most Saturdays..."*).
  2. **The Island Core:** Polished, accurate, smoothly delivered language that lets the learner breathe, sound genuinely adult, and conserve cognitive energy.
  3. **Bridge-Out Question:** A prepared follow-up question that hands the turn back to the partner, preventing one-sided monologues and inviting predictable responses.
- **Complementary Strategic Tactics:** *Simplify, Simplify* (expressing sophisticated adult thoughts with high-control syntax rather than stalling while translating L1 complexity) and *Island Hopping* (linking adjacent islands—e.g., work -> side project -> coffee habit -> travel).
- **SLA Alignment:** Islands map directly onto Nation's (2007) **Fluency Development** strand (automatizing already-understood language under time pressure) and lower Krashen's **Affective Filter** by closing the painful gap between an adult's intelligence and their beginner L2 output.

---

### 1.4 Content-Based Instruction (CBI) & Self-Determination Theory (SDT)

- **Content-Based Instruction (Brinton, Snow, & Wesche, 1989):** CBI integrates language acquisition with authentic subject matter—treating the L2 as a *vehicle* to explore real ideas rather than a set of decontextualized grammar drills. Learners engage with richer discourse, authentic register, and purposeful communication.
- **Self-Determination Theory (Deci & Ryan, 2000; Noels, Pelletier, Clément, & Vallerand, 2000):** SDT identifies three basic psychological needs that convert fragile extrinsic compliance into durable **intrinsic** and **identified** motivation:
  1. **Autonomy:** Choosing *what* you talk and listen about (your job, hobbies, shows—not a forced linear unit tree).
  2. **Competence:** Experiencing genuine mastery at the $i+1$ boundary (understanding 95%+ of a tailored micro-podcast; speaking smoothly on a Conversational Island).
  3. **Relatedness:** Feeling genuinely known and understood by an interlocutor who remembers your projects, preferences, and ongoing stories.
- Noels et al. (2000) demonstrated in *Language Learning* that learners with higher autonomy-supported, self-determined motivation exhibit significantly lower L2 anxiety, stronger persistence, and higher communicative competence than learners driven by external pressure or gamified obligation.

---

### 1.5 Vocabulary Coverage & Personal Domain Lexicons

Lexical threshold research quantifies *exactly* what $i+1$ means in words:

| Modality | Minimal Coverage | Optimal / Comfortable Coverage | General Vocab Size Needed (Unassisted Native Media) | Primary Citation |
| :--- | :--- | :--- | :--- | :--- |
| **Reading** (novels, news) | **95%** (~1 unknown / 20 words) | **98%** (~1 unknown / 50 words) | 4,000–5,000 families (95%) / 8,000–9,000 families (98%) | Hu & Nation (2000); Nation (2006); Laufer & Ravenhorst-Kalovski (2010) |
| **Listening** (informal narrative, TV) | **90%–95%** | **95%–98%** | ~3,000 families (95% TV/movies) / 6,000–7,000 families (98% varied speech) | van Zeeland & Schmitt (2013); Webb & Rodgers (2009); Nation (2006) |

**The Personal Domain Lexicon Shortcut (Chung & Nation, 2003, 2004):**
Why does a learner with 1,500 general words still freeze when trying to discuss their actual job or hobby—yet suddenly sound fluent once they learn a targeted 200-word personal lexicon?

Chung and Nation (2003, 2004) analyzed specialized texts and discovered that **technical / domain-specific vocabulary accounts for 20% to 30% of all running tokens** (e.g., ~20% in applied linguistics texts, ~30% in anatomy texts). Crucially, many domain words are either absent from general top-3,000 frequency lists (e.g., *deployment, latency, roast profile, belay*) or are high-frequency words with specialized domain meanings (*ship, branch, body, pitch*).

- **General high-frequency spoken core** (~800–1,200 word families) already covers **~78%–85%** of everyday spoken running words.
- Adding **150–250 high-value words & collocations specific to the learner's own profession and top 2 hobbies** fills the exact 10%–18% gap that blocks adult conversation, rapidly elevating the learner to **95%–98% functional coverage inside their personal domains**—without waiting 3 years to reach 6,000 general word families.

---

### 1.6 Primary Literature Reference Table

- Brinton, D. M., Snow, M. A., & Wesche, M. B. (1989). *Content-Based Second Language Instruction*. New York: Newbury House.
- Chang, A. C.-S. (2019). Effects of narrow reading and listening on L2 vocabulary learning. *Studies in Second Language Acquisition*, 41(4), 769–794. https://doi.org/10.1017/S0272263119000032
- Chung, T., & Nation, P. (2003). Technical vocabulary in specialised texts. *Reading in a Foreign Language*, 15(2), 103–116.
- Chung, T. M., & Nation, P. (2004). Identifying technical vocabulary. *System*, 32(2), 251–263.
- Deci, E. L., & Ryan, R. M. (2000). The "what" and "why" of goal pursuits: Human needs and the self-determination of behavior. *Psychological Inquiry*, 11(4), 227–268. https://doi.org/10.1207/S15327965PLI1104_01
- Dupuy, B. C. (1999). Narrow listening: An alternative way to develop and enhance listening comprehension in students of French as a foreign language. *System*, 27(3), 351–361. https://doi.org/10.1016/S0346-251X(99)00030-5
- Hu, M., & Nation, P. (2000). Unknown vocabulary density and reading comprehension. *Reading in a Foreign Language*, 13(1), 403–430.
- Kang, E. Y. (2015). Promoting L2 vocabulary learning through narrow reading. *RELC Journal*, 46(2), 165–179. https://doi.org/10.1177/0099688215586236
- Krashen, S. D. (1982). *Principles and Practice in Second Language Acquisition*. Oxford: Pergamon Press.
- Krashen, S. D. (1985). *The Input Hypothesis: Issues and Implications*. New York: Longman.
- Krashen, S. D. (1996). The case for narrow listening. *System*, 24(1), 97–100.
- Krashen, S. (2004). The case for narrow reading. *Language Magazine*, 3(5), 17–19.
- Krashen, S. (2011). The compelling (not just interesting) input hypothesis. *The English Connection*, 15(3), 1.
- Laufer, B., & Ravenhorst-Kalovski, G. C. (2010). Lexical threshold revisited: Lexical text coverage, learners' vocabulary size and reading comprehension. *Reading in a Foreign Language*, 22(1), 15–30.
- Long, M. H. (1996). The role of the linguistic environment in second language acquisition. In W. C. Ritchie & T. K. Bhatia (Eds.), *Handbook of Second Language Acquisition* (pp. 413–468). Academic Press.
- Nation, I. S. P. (2006). How large a vocabulary is needed for reading and listening? *The Canadian Modern Language Review*, 63(1), 59–82.
- Nation, P. (2007). The four strands. *Innovation in Language Learning and Teaching*, 1(1), 2–13. https://doi.org/10.2167/illt039.0
- Noels, K. A., Pelletier, L. G., Clément, R., & Vallerand, R. J. (2000). Why are you learning a second language? Motivational orientations and self-determination theory. *Language Learning*, 50(1), 57–85. https://doi.org/10.1111/0023-8333.00111
- Schmitt, N., & Carter, R. (2000). The lexical advantages of narrow reading for second language learners. *TESOL Journal*, 9(1), 4–9.
- Shekhtman, B. (2003; 4th ed. 2020). *How to Improve Your Foreign Language Immediately*. MSI Press. (ISBN 978-1950328871).
- Swain, M. (1985). Communicative competence: Some roles of comprehensible input and comprehensible output in its development. In S. M. Gass & C. Madden (Eds.), *Input in Second Language Acquisition* (pp. 235–253). Newbury House.
- Swain, M. (1995). Three functions of output in second language learning. In G. Cook & B. Seidlhofer (Eds.), *Principle and Practice in Applied Linguistics* (pp. 125–144). Oxford University Press.
- Tsang, A. (2022). Effects of narrow listening on ESL learners' pronunciation and fluency: An 'MP3 flood' programme turning mundane homework into an engaging hobby. *Language Teaching Research*, 26(3), 434–454.
- Uchihara, T., Webb, S., & Yanagisawa, A. (2019). The effects of repetition on incidental vocabulary learning: A meta-analysis of correlational studies. *Language Learning*, 69(3), 559–599.
- van Zeeland, H., & Schmitt, N. (2013). Lexical coverage in L1 and L2 listening comprehension: The same or different from reading comprehension? *Applied Linguistics*, 34(4), 457–479.
- Webb, S., & Rodgers, M. P. H. (2009). The lexical coverage of movies. *Applied Linguistics*, 30(3), 407–427.
- Webb, S., & Rodgers, M. P. H. (2009). Vocabulary demands of television programs. *Language Learning*, 59(2), 335–366.

---

## 2. Discovering, Storing, and Evolving the Learner Interest & Personal Context Graph

Currently, OpenSpeak stores learner context in a flat 50-word `learnerProfile: string` inside `ConversationMemory` ([packages/core/src/types.ts](file:///Users/ramon/src/openspeak/packages/core/src/types.ts#L83-L91)) and `openspeak_meta` inside `OpenSpeakDO` ([worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts#L175-L200)). That works for lightweight chat continuity, but it cannot drive **narrow listening series**, **per-domain CEFR tracking**, **personal domain lexicons**, or **Conversational Islands**.

OpenSpeak should upgrade this into a structured, user-editable **Personal Context Graph** stored directly in `OpenSpeakDO` SQLite.

### 2.1 Data Model (TypeScript + `OpenSpeakDO` SQLite)

```ts
export type CEFRLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export type InterestCategory =
  | 'profession'     // e.g., "Distributed systems engineer", "Pediatric nurse"
  | 'hobby'          // e.g., "Pour-over specialty coffee", "Bouldering"
  | 'obsession'      // e.g., "1990s Japanese jazz", "Mechanical watches"
  | 'media_tv'       // e.g., "Shogun", "Terrace House", "Lex Fridman"
  | 'goal'           // e.g., "Speak with Tokyo engineering team", "Move to Lyon"
  | 'life_context';  // e.g., "Two young kids", "Lives in Seattle", "Dog named Mochi"

export type DiscoverySource =
  | 'voice_tool'
  | 'background_extraction'
  | 'ambient_tv'
  | 'ui_input';

export interface LearnerInterest {
  id: string;
  category: InterestCategory;
  label: string;              // Concise canonical title: "Specialty pour-over coffee"
  details: string;            // Specific nuances: "Uses V60, prefers light-roast Ethiopian beans"
  salience: number;           // 0.0 - 1.0 (decays gently over weeks; boosts on mention/play)
  pinned: boolean;            // User-pinned interests never decay
  source: DiscoverySource;
  domainCefr: CEFRLevel;      // Learners often hit B1 in their work domain before A2 elsewhere!
  status: 'active' | 'archived';
  createdAt: number;
  lastEngagedAt: number;
}

export interface PersonalLexiconItem {
  id: string;
  language: string;
  interestId: string | null;  // null = general core; non-null = personal domain lexicon
  phrase: string;             // Target language word or multi-word collocation
  reading?: string;           // Furigana/romaji/pinyin/IPA when relevant
  translation: string;
  tier: 1 | 2 | 3;            // 1 = Survival 20 (A1), 2 = Conversational 60 (A2-B1), 3 = Nuance 120 (B2-C1)
  receptiveCount: number;     // Times heard in micro-podcast or tutor turns
  productiveCount: number;    // Times spoken accurately by learner in transcript
  lookupCount: number;        // Times user pressed-and-held this phrase
  mastery: 'new' | 'recognizing' | 'producing' | 'fluent';
  nextReviewAt: number;
  lastSeenAt: number;
}

export interface ConversationalIsland {
  id: string;
  language: string;
  interestId: string;
  title: string;              // e.g., "Explaining what I build at work"
  cefrLevel: CEFRLevel;
  bridgeIn: string;           // Natural pivot phrase into the island
  coreScript: string;         // 30-120 words, personally true, level-calibrated
  bridgeOut: string;          // Question back to the conversation partner
  phrasesJson: string;        // Pre-mapped PhraseSegment[] for press-and-hold!
  rehearsalCount: number;
  lastRehearsedAt: number | null;
  updatedAt: number;
}
```

**SQLite Tables in `OpenSpeakDO.#initTables()`** ([worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts#L175-L200)):

```sql
CREATE TABLE IF NOT EXISTS openspeak_interests (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  salience REAL NOT NULL DEFAULT 0.8,
  pinned INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  domain_cefr TEXT NOT NULL DEFAULT 'A1',
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  last_engaged_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interests_active ON openspeak_interests (status, pinned DESC, salience DESC);

CREATE TABLE IF NOT EXISTS openspeak_personal_lexicon (
  id TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  interest_id TEXT,
  phrase TEXT NOT NULL,
  reading TEXT,
  translation TEXT NOT NULL,
  tier INTEGER NOT NULL DEFAULT 1,
  receptive_count INTEGER NOT NULL DEFAULT 0,
  productive_count INTEGER NOT NULL DEFAULT 0,
  lookup_count INTEGER NOT NULL DEFAULT 0,
  mastery TEXT NOT NULL DEFAULT 'new',
  next_review_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(language, phrase)
);
CREATE INDEX IF NOT EXISTS idx_lexicon_due ON openspeak_personal_lexicon (language, mastery, next_review_at);

CREATE TABLE IF NOT EXISTS openspeak_islands (
  id TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  interest_id TEXT NOT NULL,
  title TEXT NOT NULL,
  cefr_level TEXT NOT NULL,
  bridge_in TEXT NOT NULL,
  core_script TEXT NOT NULL,
  bridge_out TEXT NOT NULL,
  phrases_json TEXT NOT NULL,
  rehearsal_count INTEGER NOT NULL DEFAULT 0,
  last_rehearsed_at INTEGER,
  updated_at INTEGER NOT NULL
);
```

### 2.2 Three Low-Friction Discovery Channels

To satisfy SDT's **Autonomy** and **Relatedness** without turning onboarding into a 12-screen questionnaire, OpenSpeak should combine three complementary discovery channels:

#### Channel A: Organic Live Voice Capture (Silent Realtime Tool Call)
Add a non-intrusive tool `upsert_learner_interest` to `REALTIME_TOOLS` ([packages/core/src/realtime/protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts#L105-L194)):

```ts
{
  type: 'function',
  name: 'upsert_learner_interest',
  description:
    'Silently record or enrich a durable personal fact, profession, hobby, obsession, TV show, or language goal mentioned naturally by the learner. Never announce that you called this tool or interrogate the user.',
  parameters: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: ['profession', 'hobby', 'obsession', 'media_tv', 'goal', 'life_context'],
      },
      label: { type: 'string', description: 'Short 2-5 word canonical name.' },
      details: { type: 'string', description: 'Concrete personal nuance mentioned by the user.' },
    },
    required: ['category', 'label'],
  },
}
```
- **Tutor Behavior Rule:** During the first 2–3 sessions, the tutor naturally asks warm, human get-to-know-you questions (*"What kept you busy today?"*, *"Watch anything good lately?"*)—never a robotic intake checklist. When the user mentions *"I was debugging a nasty distributed storage bug all day"* or *"I've been obsessed with pour-over coffee lately,"* `gpt-realtime-2.1` silently calls `upsert_learner_interest`, which writes to `OpenSpeakDO` via `POST /interests/upsert` and triggers an async `gpt-6.2-sol` background job to seed the initial 15–20 Tier-1 personal lexicon phrases for that domain.

#### Channel B: Background Extraction via Context Compression + Ambient Listen Cross-Pollination
1. **Context Compression (`contextHarness.ts`):** OpenSpeak already runs `compressConversationContext()` via `gpt-6.2-sol` every `compressAfterTurns` (default 14 turns; [packages/core/src/harness/contextHarness.ts](file:///Users/ramon/src/openspeak/packages/core/src/harness/contextHarness.ts#L104-L230)). Extend `CONTEXT_COMPRESSION_JSON_SCHEMA` to also return:
   - `discoveredInterests`: catches subtle mentions Realtime missed (e.g., recurring complaints about commuting, mentions of a partner's family, niche hobbies).
   - `producedVocabulary`: phrases from `openspeak_personal_lexicon` that the learner *successfully spoke* in recent user turns -> increments `productiveCount` and promotes mastery from `recognizing` -> `producing`.
   - `estimatedCefr`: updated overall + per-domain CEFR estimate (`A1`–`C2`) with evidence notes.
2. **Ambient Listen Mode (`#ambientConv`):** OpenSpeak already captures overheard TV shows and podcasts in `openspeak_ambient` ([worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts#L666-L721)). When the user asks an ambient question (e.g., *"Wait, what did that chef just say about dashi?"*), `#ambientConv` can surface a lightweight one-tap suggestion chip in the UI: **"Add *Japanese cooking / dashi* to your Interests?"**—turning passive TV viewing directly into narrow-listening fuel (aligning with Webb & Rodgers, 2009 on narrow TV viewing).

#### Channel C: Lightweight "My World" UI Input (30-Second Setup + Editable Memory)
In Settings / Onboarding (extending [SettingsModal.tsx](file:///Users/ramon/src/openspeak/src/components/SettingsModal.tsx)), offer a single compact **"My World"** sheet—strictly optional and skippable:
- **1-line Work/Role input:** *"What do you do?"* (freeform: *"Rust systems engineer"*, *"Architecture student"*)
- **Tap-to-pick + custom Hobby/Obsession pills:** Coffee, Cooking, Running, Startups, Anime, Cinema, Climbing, Parenting, Finance, Music, Travel, + `+ Add anything`
- **Currently Watching / Reading / Listening:** optional single line
- **Transparency & Control:** Every organically discovered interest appears here as a removable/pinnable pill. Users can tap **Pin** (always prioritize for episodes), **Edit nuance**, or **Forget** (deletes from SQLite). Visible user control prevents the "creepy surveillance" failure mode and directly strengthens SDT autonomy.

### 2.3 Evolution, Decay, and Realtime Prompt Budget

Because `gpt-realtime-2.1` performs best with tight, high-signal system instructions, OpenSpeak should **never** dump the entire Personal Context Graph into `session.update`.

- **Salience Decay Formula (run weekly in `OpenSpeakDO.alarm()`):**
  - Unpinned interests decay smoothly: `salience = max(0.15, salience * 0.92)` per week without engagement; below `0.25` after 60 days -> `status = 'archived'` (still searchable if mentioned again, never deleted).
  - Mentioning an interest in voice chat, playing its micro-podcast, or rehearsing its Island boosts `salience = min(1.0, salience + 0.25)` and updates `lastEngagedAt`.
- **Token-Budgeted Injection in `formatMemoryForInstructions()` (~160–220 tokens max):**
  ```text
  Learner CEFR: B1 overall (Work/Software: B1+, Hobbies/Coffee: A2+).
  Top active interests:
  - [work] Distributed systems engineer (builds Cloudflare DO storage engines; enjoys performance debugging)
  - [hobby] Pour-over specialty coffee (V60, light-roast Ethiopian beans)
  - [media] Watching Midnight Diner (Shinya Shokudo)
  Due personal phrases to weave in naturally (max 2-3 this session):
  - 抽出する (ちゅうしゅつする — to extract/brew), 酸味 (さんみ — acidity), 再現性 (さいげんせい — reproducibility)
  Active Conversational Island: "Explaining my engineering work" (B1, rehearsed 2x).
  ```

---

## 3. Pedagogical Patterns: Teaching Learners to Talk About Their Own Interests Across CEFR Levels

A common mistake in AI tutoring is assuming a beginner (A1) cannot talk about an adult profession or niche hobby—forcing them back to *"I like apples. My cat is big."* In reality, **topic sophistication and linguistic complexity are independent dimensions** (Brinton et al., 1989; Shekhtman, 2003). An A1 learner *can* talk about distributed systems or specialty coffee if the syntax is simplified while the core domain nouns/verbs are personally authentic.

### 3.1 Side-by-Side CEFR Progression Matrix

Below are two concrete blueprints—**Work (Software Engineer)** and **Hobby (Pour-Over Specialty Coffee)**—showing how OpenSpeak scales Conversational Islands, vocabulary load, and tutor scaffolding from **A1 -> B1 -> C1** (illustrated in Spanish and Japanese, matching OpenSpeak's native voice map).

#### Example A: Work Domain — *"Software Engineer Building Cloud Systems"* (Target: Spanish)

| Dimension | **A1 (Beginner — Survival Island)** | **B1 (Intermediate — Narrative & Problem-Solving Island)** | **C1 (Advanced — Nuance, Trade-offs & Debate Island)** |
| :--- | :--- | :--- | :--- |
| **Conversational Island (Core Script)** | *"Soy ingeniero de software. Trabajo con servidores en la nube. Escribo código todos los días. Me gusta resolver problemas. ¿Y tú, en qué trabajas?"* *(25 words, present tense, high-frequency verbs + 3 personal nouns)* | *"Trabajo como ingeniero de software construyendo sistemas en la nube. Lo que más me gusta es optimizar la velocidad cuando hay muchos usuarios al mismo tiempo. Esta semana estuve buscando un error bastante difícil de reproducir, pero al final lo arreglamos. ¿Alguna vez has trabajado en tecnología?"* *(48 words, past/present contrast, relative clauses, personal anecdote + bridge-out)* | *"Me dedico a diseñar sistemas distribuidos, sobre todo motores de almacenamiento en el borde. El verdadero reto no suele ser escribir el código, sino equilibrar la latencia con la consistencia cuando falla la red; a veces una optimización prematura te acaba pasando factura meses después. Desde tu punto de vista, ¿cuándo merece la pena asumir complejidad técnica extra?"* *(58 words, abstract trade-offs, idiomatic expressions like "pasar factura", register control, nuanced bridge-out)* |
| **Personal Domain Lexicon Added** | **Tier 1 (Survival 20):** *ingeniero, código, servidor, la nube, error (bug), arreglar, rápido, equipo* | **Tier 2 (+60):** *optimizar, reproducir un error, desplegar, rendimiento, base de datos, falla, plazo, revisar código* | **Tier 3 (+120):** *consistencia eventual, cuello de botella, latencia de cola, deuda técnica, optimización prematura, tolerancia a fallos* |
| **Tutor Speaking & Turn Rules (`gpt-realtime-2.1`)** | 0.80x–0.85x clear pace; 1–2 short sentences per turn; binary or choice follow-ups (*"¿Trabajas solo o con un equipo?"*); gentle L1 gloss permitted if learner stalls >4s; recast silently without grammar lectures. | 0.92x–1.0x natural pace; 100% L2; open narrative prompts (*"¿Cómo encontraron ese error?"*); push for past/future shifts and causal connectors (*porque, aunque, sin embargo*). | 1.0x native tempo with natural contractions/fillers; plays curious peer or mild devil's advocate (*"¿No crees que la simplicidad siempre gana?"*); upgrades learner phrasing with natural collocations/idioms. |
| **Shekhtman Tactics Practiced** | **Island Anchor + Bridge-Out:** Deliver the 4-sentence intro cleanly and immediately bounce *"¿Y tú?"* back. | **Shifting Gears + Simplify, Simplify:** When asked an unfamiliar finance/business question, pivot back (*"No llevo la parte financiera, pero desde el lado técnico..."*). | **Island Hopping + Nuanced Hedging:** Fluidly connect engineering -> product design -> AI impact using discourse markers (*dicho esto, a fin de cuentas*). |

*(A2 bridges A1->B1 by adding simple past routines + "yesterday I fixed..."; B2 bridges B1->C1 by introducing hypotheticals "si tuviéramos más tiempo..." and defending architectural opinions.)*

#### Example B: Hobby Domain — *"Pour-Over Specialty Coffee"* (Target: Japanese)

| Dimension | **A1 (Beginner)** | **B1 (Intermediate)** | **C1 (Advanced)** |
| :--- | :--- | :--- | :--- |
| **Conversational Island** | 「毎朝、コーヒーを入れます。エチオピアの豆が好きです。少しフルーティーでおいしいです。コーヒーは好きですか？」 *(Every morning I make coffee. I like Ethiopian beans. It's a little fruity and delicious. Do you like coffee?)* | 「休日はハンドドリップでコーヒーを入れるのが趣味です。特にエチオピアの浅煎りの豆が好きで、お湯の温度や挽き方を少しずつ変えて味の違いを楽しんでいます。普段はどんなコーヒーを飲みますか？」 *(On weekends my hobby is brewing pour-over coffee. I especially like light-roast Ethiopian beans, and I enjoy tasting the difference by slightly changing water temp and grind size. What kind of coffee do you usually drink?)* | 「ここ数年、浅煎りのスペシャルティコーヒーにすっかりハマっていて、毎朝V60で抽出レシピを微調整しています。同じエチオピア産でもウォッシュドとナチュラルでは酸味の輪郭や後味の透明感がまるで違うんですよね。最近は嫌気性発酵の豆も増えていますが、ああいう個性的なフレーバーはお好きですか？」 *(For the past few years I've been hooked on light-roast specialty coffee, fine-tuning my V60 extraction recipe every morning. Even from Ethiopia, washed vs. natural have totally different acidity contours and clean finishes. Anaerobic-fermented beans are trending lately—do you like bold profiles like that?)* |
| **Personal Lexicon Tier** | 豆 (beans), 入れる (brew), 苦い (bitter), 甘い (sweet), 毎朝 (every morning) | 浅煎り (light roast), 挽き方 (grind size), 温度 (temperature), 酸味 (acidity), 香り (aroma) | 抽出 (extraction), 微調整 (fine-tune), 輪郭 (contour/clarity), 透明感 (cleanliness), 嫌気性発酵 (anaerobic fermentation) |

---

### 3.2 Four Concrete Pedagogical Patterns for OpenSpeak

#### Pattern 1: The 4-Step Conversational Island Builder (Shekhtman Workflow)
Triggered either by voice (*"Help me learn how to talk about my coffee hobby in Japanese"*) or from a "Build Island" button on any interest chip in "My World":
1. **Elicit Personal Truth (L1 or L2):** Tutor asks 2 quick questions so the island reflects the user's *real* life, not a generic stereotype (*"What's one thing people misunderstand about your job, or what do you enjoy most?"*).
2. **Generate Calibrated Island (`gpt-6.2-sol` sub-agent):** `POST /islands/generate` outputs `bridgeIn`, `coreScript`, `bridgeOut`, and pre-mapped `PhraseSegment[]` strictly constrained to the learner's CEFR level + 2–3 Tier-appropriate domain words.
3. **Chunked Fluency Rehearsal (Nation's Fluency Strand):** Displayed as an interactive card in `ChatView` with press-and-hold translations. The user practices speaking it with `gpt-realtime-2.1`—first sentence-by-sentence if A1/A2, then as one smooth, unhesitating delivery ("4/3/2" style speed-up: say it once carefully, then once smoothly at natural rhythm!).
4. **Live "Swim & Steer" Roleplay:** Tutor switches into a natural roleplay persona (e.g., *a friendly stranger at a Tokyo coffee bar* or *a colleague at a conference mixer*) and asks semi-predictable small-talk questions so the learner practices **steering into their island** and firing their **bridge-out question**.
5. **Level-Up Upgrades:** Whenever `domainCefr` advances (e.g., A1 -> A2 -> B1), OpenSpeak offers to *upgrade* the user's existing islands—preserving their personal facts while upgrading grammar and adding 2–3 Tier-2/3 phrases.

#### Pattern 2: The "Core + My 200" Personal Lexicon Engine
Instead of generic flashcard decks, every active interest automatically curates a **living 3-tier Personal Lexicon** in `openspeak_personal_lexicon`:
- **Tier 1 (Survival 20):** Unlocks A1–A2 conversations immediately (core nouns, 5 key verbs, 5 evaluative adjectives for that domain).
- **Tier 2 (Conversational 60):** Unlocks B1–B2 storytelling (processes, problems, feelings, common collocations).
- **Tier 3 (Nuance & Idioms 120):** Unlocks C1–C2 precision (trade-offs, insider idioms, discourse markers).
- **Receptive -> Productive Tracking:**
  - Hearing a word in a micro-podcast or tutor turn increments `receptiveCount`.
  - Pressing-and-holding a word in `ChatView` increments `lookupCount` (high-signal "noticing" event; prioritizes that phrase for recycling in the *next* micro-podcast and voice prompt!).
  - Speaking the word naturally in a user turn (detected by `gpt-6.2-sol` during compression or lightweight turn-end matching) increments `productiveCount` and shifts `mastery` to `producing` -> `fluent`.

#### Pattern 3: Interest-Driven Animated Scenes (`sceneDesigner.ts` Upgrade)
OpenSpeak's existing `create_learning_scene` tool ([packages/core/src/realtime/protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts#L124-L153)) builds animated sticker dioramas via `gpt-6.2-sol`. By passing the learner's active `LearnerInterest` and top 5 `new` Tier-1/Tier-2 `PersonalLexiconItem`s as `focusWords`, scenes shift from generic *"ordering at a bakery"* to hyper-relevant micro-worlds:
- *"Your V60 Pour-Over Setup"* (kettle, burr grinder, light-roast beans, blooming grounds, timer)
- *"Your Team's Sprint Board"* (deploy pipeline, bug ticket, latency graph, code review, server rack)
Tapping any sticker still triggers live voice interaction in `gpt-realtime-2.1`, and `interact_scene_item(action: 'mark_learned')` directly updates `openspeak_personal_lexicon`.

#### Pattern 4: CEFR-Calibrated Realtime Scaffolding Directives
Inject explicit behavioral guardrails into `buildInstructions()` ([packages/core/src/realtime/protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts#L196-L220)) keyed to the learner's `domainCefr`:
- **A1–A2 (High Support, Low Filter):** Keep tutor turns under 20 words; use concrete high-frequency frames; offer binary choices when learner hesitates; allow brief English rescue glosses *only* after a genuine breakdown (or press-and-hold); celebrate meaning over morphology; recast errors gently in the next sentence (*Learner: "Yo trabajar con nube" -> Tutor: "¡Qué genial! Trabajas en la nube. ¿Te gusta tu equipo?"*).
- **B1–B2 (Pushed Output & Expansion):** 100% L2; 25–45 words per turn; ask *"Why?"*, *"How did that happen?"*, and *"What would you do differently?"* to elicit tense shifts, connectors, and Swain's syntactic processing; weave 2–3 due `openspeak_personal_lexicon` items naturally into tutor questions so the learner hears them modeled before producing them.
- **C1–C2 (Precision, Register & Debate):** Native speed and idioms; challenge opinions playfully; offer subtle native reformulations at the end of a turn when a learner's phrasing is grammatically right but unnatural (*"Un nativo quizá diría 'me pasó factura'..."*).

---

## 4. Concrete Feature Design: Interest-Driven Narrow-Listening Micro-Podcasts ("Daily Briefings")

To operationalize **Krashen's Narrow Listening** (1996), **Nation / van Zeeland & Schmitt's 95%–98% coverage threshold** (2006, 2013), **Uchihara et al.'s repetition findings** (2019), and **Swain & Long's Output/Interaction bridge** (1985, 1996), OpenSpeak should add an **Interest-Driven Micro-Podcast** feature directly integrated into the chat + voice workflow.

### 4.1 Pedagogical Specification: The Calibrated $i+1$ Episode

Every episode is a **60–90 second** spoken monologue (or optional 2-speaker mini-dialogue) tailored to **one active learner interest**, organized into **3-to-5 episode Narrow Listening Mini-Series**:

| CEFR Band | Target Length | Word Count | Speech Rate | Target Coverage | New Target Phrases ($i+1$) | Repetition Rule |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **A1** | 45–60 sec | 85–115 words | `0.80x` (clear, warm, natural pauses) | **96–98% known** (top 400 + learner's known words) | **3 phrases** (Tier 1) | Each target appears **3x** in varied, clear contexts |
| **A2** | 60–75 sec | 115–150 words | `0.88x` (measured conversational) | **95–98% known** (top 800 + learner's known words) | **3–4 phrases** (Tier 1–2) | Each target appears **2–3x** |
| **B1** | 75–90 sec | 150–195 words | `0.94x` (natural clear storytelling) | **95–97% known** (top 1,800 + personal lexicon) | **4 phrases** (Tier 2) | Each target appears **2–3x** |
| **B2** | 75–90 sec | 185–225 words | `1.00x` (authentic podcast tempo) | **95–97% known** (top 3,000 + personal lexicon) | **4–5 phrases** (Tier 2–3) | Each target appears **2x** + 1 near-synonym |
| **C1** | 90 sec | 220–260 words | `1.00x–1.05x` (native editorial/commentary) | **96–98% known** (broad + domain idioms) | **4–5 idiomatic/nuance phrases** (Tier 3) | Each target appears **1–2x** in rich argumentation |

**Why Narrow Listening Mini-Series Matter (Cross-Episode Recycling):**
Instead of generating random unrelated episodes, OpenSpeak creates **4-episode thematic arcs** per interest:
- *Series Example ("Pour-Over Coffee in Japan", B1):*
  - **Ep 1:** *Why water temperature changes sweetness vs. bitterness* (Introduces: 浅煎り, 抽出, 酸味, 雑味)
  - **Ep 2:** *What to do when your V60 drains too slowly* (**Recycles** Ep 1's 4 phrases as known vocabulary! Introduces: 挽き方, 蒸らす, 詰まる, 微調整)
  - **Ep 3:** *Ordering a hand-drip at a tiny kissaten in Kiyosumi-Shirakawa* (**Recycles** Ep 1–2 phrases! Introduces: 好みを伝える, 後味, 香り高い, 常連)
  - **Ep 4:** *Debate: Are $15 experimental fermented pour-overs worth it?* (**Recycles** Ep 1–3 phrases in an opinionated format primed for heated discussion!)

By Episode 4, every target phrase has been encountered **6–10 times across listening, press-and-hold noticing, and live voice discussion**—hitting the exact repetition sweet spot identified by Uchihara et al. (2019) and Chang (2019).

---

### 4.2 End-to-End Architecture on OpenSpeak's Stack

```
┌──────────────────────────────────────────────────────────────────────────┐
│  1. TRIGGER (On-demand tool / UI button OR Overnight OpenSpeakDO.alarm) │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  2. SCRIPT + LEXICAL CALIBRATION (gpt-6.2-sol via /episodes/generate)    │
│     Inputs: Active Interest, Series History, domainCefr,                 │
│             known/mastered personal lexicon, 3-5 due/new target phrases, │
│             recent press-and-hold lookups                                │
│     Pass 1: Generate script + exact PhraseSegment[] + targetPhrases +    │
│             3 CEFR-tuned discussionHooks (strict JSON schema)            │
│     Pass 2: Lexical coverage & target-repetition verifier                │
│             (asserts >=95% coverage & >=2x target occurrences;           │
│              auto-rewrites once if out of bounds)                        │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  3. AUDIO SYNTHESIS + STORAGE (OpenAI TTS + R2 / DO SQLite)              │
│     - OpenAI /audio/speech (gpt-4o-mini-tts) using language voice &      │
│       CEFR-calibrated speed/prosody instructions (mp3/opus ~140-220 KB)  │
│     - Sentence-level timestamps (split/stitch or lightweight transcribe  │
│       alignment) so transcript highlights in sync with playback          │
│     - Store audio in Cloudflare R2 (EPISODES_R2) + metadata/phrases in   │
│       OpenSpeakDO SQLite (`openspeak_episodes`)                          │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  4. INTERACTIVE PLAYBACK CARD IN ChatView (Reuses PhraseSegment[])       │
│     - Play/Pause, -5s, 0.75x/0.9x/1.0x/1.15x speed                       │
│     - Progressive Transcript: Audio-Only -> New Phrases Only -> Full     │
│     - Press-and-Hold ANY phrase -> auto-pause + popover (translation,    │
│       literal/phonetic, "Save to My Lexicon", "Ask Tutor About This")    │
│     - Logs `pressedPhrases[]` to OpenSpeakDO (`POST /episodes/:id/event`)│
└───────────────────────────────────┬──────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  5. SEAMLESS "DISCUSS WITH TUTOR" HANDOFF -> gpt-realtime-2.1            │
│     - Injects episode summary + targetPhrases + user's pressedPhrases +  │
│       discussionHooks via `conversation.item.create` + `response.create` │
│     - Tutor immediately speaks an engaging CEFR-calibrated reaction Q    │
│     - Gently elicits the 3-5 target phrases during 2-4 min live chat     │
│     - Background extractor marks used phrases as `producing` in SQLite!  │
└──────────────────────────────────────────────────────────────────────────┘
```

### 4.3 Concrete Schemas, API Routes, and Prompts

#### A. `OpenSpeakDO` SQLite Table & Endpoints (`worker/src/index.ts`)

```sql
CREATE TABLE IF NOT EXISTS openspeak_episodes (
  id TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  interest_id TEXT NOT NULL,
  series_id TEXT NOT NULL,
  episode_number INTEGER NOT NULL,
  cefr_level TEXT NOT NULL,
  title TEXT NOT NULL,
  duration_sec REAL NOT NULL,
  transcript TEXT NOT NULL,
  full_translation TEXT NOT NULL,
  phrases_json TEXT NOT NULL,         -- PhraseSegment[] (exact same shape as phraseMapper.ts!)
  sentences_json TEXT NOT NULL,       -- [{ index, text, startSec, endSec }] for karaoke sync
  target_phrases_json TEXT NOT NULL,  -- [{ phrase, reading, translation, literalNote, isRecycled }]
  discussion_hooks_json TEXT NOT NULL,-- [string, string, string]
  audio_r2_key TEXT NOT NULL,         -- or inline blob fallback when self-hosted without R2
  pressed_phrases_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ready', -- 'generating' | 'ready' | 'listened' | 'discussed'
  created_at INTEGER NOT NULL,
  listened_at INTEGER
);
```

New Worker routes on `OpenSpeakDO`:
- `POST /episodes/generate`: Runs the 2-pass `gpt-6.2-sol` script + phrase-map generator, verifies lexical coverage, synthesizes audio via OpenAI `/v1/audio/speech`, stores audio in `EPISODES_R2` (adding `EPISODES_R2: bindings.r2Bucket(...)` in [worker/cloudflare.config.ts](file:///Users/ramon/src/openspeak/worker/cloudflare.config.ts)), and returns the `Episode` record.
- `GET /episodes`: Lists ready/recent episodes for the current `learningLanguage`.
- `GET /episodes/:id/audio`: Streams `audio/mpeg` or `audio/ogg` with `Range` support for instant `-5s` scrubbing.
- `POST /episodes/:id/events`: Records `listened`, `phrase_pressed` (also upserts into `openspeak_personal_lexicon` with `lookup_count += 1`), or `discussed`.

New Realtime Tool in `REALTIME_TOOLS` ([packages/core/src/realtime/protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts)):
- `generate_interest_episode({ interestLabel?: string, angleHint?: string, durationSec?: 60 | 90 })`: Lets the learner simply say *"Make me a quick story about pour-over coffee"* or *"Give me Episode 2 of my distributed systems series"* mid-conversation. While `gpt-6.2-sol` + TTS generate in the background (~4–7s), the tutor stays playful and conversational (*"Ooh, coming right up—I'll tell you a 90-second story about fixing a bitter V60 brew..."*), then the card pops directly into `ChatView`.

#### B. Proactive "Morning Briefing" Pre-Generation via `OpenSpeakDO.alarm()`
OpenSpeak already uses Cloudflare Durable Object alarms in `OpenSpeakDO.alarm()` ([worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts#L330-L334)). Extending the alarm scheduler to check once every 24 hours (only for active learners who spoke in the past 7 days) allows `OpenSpeakDO` to **pre-generate 1 fresh 60–90s micro-podcast overnight** on the user's highest-salience active interest. When the learner opens OpenSpeak with coffee in hand, their personalized episode plays **with 0ms generation wait**.

#### C. The $i+1$ Calibration Prompt & Verifier (`gpt-6.2-sol`)

LLMs routinely "drift upward" when asked to write A1/A2 texts (slipping B2 idioms or rare literary verbs into beginner stories). OpenSpeak must enforce $i+1$ calibration structurally, not just via polite prompt wording:

1. **Strict Structured Output Schema (`EPISODE_GENERATION_JSON_SCHEMA`):**
   - Explicitly lists the learner's `cefrLevel`, `wordCountRange`, `knownPersonalWords` (free to use), `recycledFromPreviousEpisode` (must include at least 2), and `newTargetPhrases` (3–5 specific phrases, each required to appear `minOccurrences` times).
   - Forces `gpt-6.2-sol` to return `phrases: PhraseSegment[]` **in the same single pass** (matching [packages/core/src/agents/phraseMapper.ts](file:///Users/ramon/src/openspeak/packages/core/src/agents/phraseMapper.ts#L5-L29)), guaranteeing that every word in the episode is immediately press-and-holdable without waiting for `/map-phrases`!
2. **Pass-2 Lexical Coverage Gate (Fast Deterministic + Optional Repair):**
   - Count total tokens and verify each `targetPhrase` actually appears $\ge 2$ times (for A1–B1).
   - Run a lightweight unknown-word density check (against a bundled compact top-N frequency list for the target language + `openspeak_personal_lexicon` + proper nouns/cognates, OR a fast `gpt-6.2-sol` self-audit returning `{ estimatedCoveragePct, outOfLevelWords[] }`).
   - If `estimatedCoveragePct < 94%` or `outOfLevelWords.length > 3` (excluding the intentional 3–5 `targetPhrases`), run one fast repair pass substituting only the out-of-level words with simpler high-frequency equivalents before calling TTS.
   - **Cost Reality:** A 180-word episode + repair check costs fractions of a cent in `gpt-6.2-sol` tokens and ~1–2 cents for 90s of `gpt-4o-mini-tts` audio—easily affordable even for daily pre-baked briefings.

#### D. Interactive Playback UX & Press-and-Hold Phrase Inspection

In [ChatView.tsx](file:///Users/ramon/src/openspeak/src/components/ChatView.tsx#L74-L111), OpenSpeak already renders `message.phrases` as tappable/long-pressable `<Text>` spans that reveal natural translation + literal/phonetic note. The **Micro-Podcast Card** builds directly on that familiar muscle memory:

1. **Header:** Interest tag pill (`☕ Specialty Coffee · Ep 2/4`), CEFR badge (`B1`), title, and duration (`1:18`).
2. **Audio Controls:** Big Play/Pause button, `-5s` rewind pill, speed cycle (`0.75x` / `0.9x` / `1.0x` / `1.15x`), scrubber bar.
3. **3-Mode Transcript Toggle (Scaffolded Listening):**
   - **Blind Listen (Default for B1+):** Waveform + current sentence hidden—trains pure auditory decoding first.
   - **Target Chips Only:** Shows only the 3–5 $i+1$ target phrases as subtle pills that light up as they are spoken (guides noticing without turning listening into reading).
   - **Full Interactive Transcript (Default for A1–A2):** Karaoke-highlighted sentences built from `PhraseSegment[]`, with the 3–5 target phrases softly underlined.
4. **Press-and-Hold Popover Behavior:**
   - Long-pressing *any* phrase immediately **pauses audio** (auto-resumes on dismiss), displays `translation` + `literal` / phonetic reading, and offers:
     - **`+ Save Phrase`** (persists to `openspeak_personal_lexicon`, plays subtle haptic confirmation).
     - **`Ask Tutor`** (drops straight into voice mode asking *"Can you explain how [phrase] is used here?"*).
5. **Post-Episode CTA Bar:**
   - Primary button: **`Discuss This Episode (Voice)`**
   - Secondary subtle pill: **`Too Easy` / `Just Right` / `Too Hard`** — a 1-tap calibration signal that directly adjusts `domainCefr` and TTS speed for the very next episode!

#### E. The "Listen -> Discuss" Handoff to `gpt-realtime-2.1`

When the user taps **`Discuss This Episode`**, OpenSpeak bridges input directly into Swain/Long output & interaction:

1. Client sends a hidden system-context `conversation.item.create` (filtered from visible chat bubbles just like `[Scene ...]` in [protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts#L405-L407)):
   ```text
   [Episode Discussed: "Fixing a Bitter V60 Brew" (B1, Series Ep 2/4)]
   Summary: Explains how grind size and water temperature cause over-extraction and bitterness in light-roast pour-over coffee.
   Target phrases taught: 挽き方 (grind size), 蒸らす (bloom), 抽出 (extraction), 雑味 (off-flavors).
   Phrases the learner pressed-and-held (likely new/uncertain — recycle gently!): 雑味, 蒸らす.
   Suggested opening hooks:
   1. Have you ever brewed a cup that turned out way too bitter? What did you change?
   2. Do you usually adjust grind size or water temperature first?
   Instruction: Open warmly in Japanese with 1 short, natural reaction question from the hooks. Keep turns short. Naturally reuse the phrases the learner pressed-and-held, and give them openings to use 2-3 target phrases themselves. Do not quiz them like a teacher—chat like a fellow coffee nerd!
   ```
2. Client triggers `response.create` so the voice tutor immediately greets the learner with a lively, relevant follow-up question.
3. Because the tutor knows *which exact phrases the learner pressed-and-held*, it can naturally weave those exact phrases into its conversational turns and recasts—turning private noticing moments into live communicative acquisition!

---

## 5. Phased Implementation Roadmap, Guardrails & Success Metrics

### 5.1 Recommended Implementation Phases

| Phase | Scope | Key Files Touched | Deliverable |
| :--- | :--- | :--- | :--- |
| **Phase 1: Interest Graph & Lexicon Foundation** | Add `openspeak_interests`, `openspeak_personal_lexicon`, `openspeak_islands` tables; add `upsert_learner_interest` Realtime tool; upgrade `contextHarness.ts` extraction & `formatMemoryForInstructions()`. | [worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts), [packages/core/src/types.ts](file:///Users/ramon/src/openspeak/packages/core/src/types.ts), [packages/core/src/realtime/protocol.ts](file:///Users/ramon/src/openspeak/packages/core/src/realtime/protocol.ts), [packages/core/src/harness/contextHarness.ts](file:///Users/ramon/src/openspeak/packages/core/src/harness/contextHarness.ts) | Tutor remembers work/hobbies/shows across sessions, tracks CEFR per domain, and injects due personal phrases within a 200-token budget. |
| **Phase 2: "My World" UI + Conversational Island Builder** | Add lightweight "My World" chip editor in Settings; add `POST /islands/generate` + Island Rehearsal card in `ChatView` + `sceneDesigner.ts` personal lexicon injection. | [src/components/SettingsModal.tsx](file:///Users/ramon/src/openspeak/src/components/SettingsModal.tsx), [src/components/ChatView.tsx](file:///Users/ramon/src/openspeak/src/components/ChatView.tsx), [packages/core/src/agents/sceneDesigner.ts](file:///Users/ramon/src/openspeak/packages/core/src/agents/sceneDesigner.ts) | Learners build, press-and-hold, rehearse, and roleplay CEFR-calibrated Conversational Islands about their real life. |
| **Phase 3: On-Demand Micro-Podcasts + Discuss Handoff** | Add R2 bucket binding (`EPISODES_R2`), `POST /episodes/generate` (2-pass `gpt-6.2-sol` + coverage gate + OpenAI TTS), Micro-Podcast Card with progressive transcript & press-and-hold, and 1-tap `Discuss with Tutor` Realtime handoff. | [worker/cloudflare.config.ts](file:///Users/ramon/src/openspeak/worker/cloudflare.config.ts), [worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts), `packages/core/src/agents/episodeGenerator.ts` (new), `src/components/EpisodeCard.tsx` (new) | Full 60–90s $i+1$ Narrow Listening -> Press-and-Hold -> Immediate Voice Discussion loop. |
| **Phase 4: Narrow Listening Series + Overnight Pre-Baking** | Multi-episode arc continuity (automatic recycling of Ep $N-1$ phrases into Ep $N$), `OpenSpeakDO.alarm()` overnight briefing generation, Ambient TV -> Interest suggestion bridge, and 1-tap `Too Easy / Just Right / Too Hard` auto-calibration. | [worker/src/index.ts](file:///Users/ramon/src/openspeak/worker/src/index.ts), [packages/core/src/harness/ambientHarness.ts](file:///Users/ramon/src/openspeak/packages/core/src/harness/ambientHarness.ts) | Zero-latency daily narrow-listening briefings that evolve alongside the learner's real life. |

### 5.2 Key Engineering & Pedagogical Guardrails

1. **Preventing $i+1$ Drift (The "LLM Over-Difficulty" Bug):** Always enforce the Pass-2 coverage/vocabulary gate plus the 1-tap `Too Easy / Just Right / Too Hard` feedback button. Two consecutive `Too Hard` taps drop target band complexity & TTS speed by 1 step automatically.
2. **Preventing Robotic Over-Personalization ("Creepy Memory"):** Instruct `gpt-realtime-2.1` to reference interests *organically* (e.g., as a friend would), never reciting the user's profile back to them (*"Since you are a distributed systems engineer who likes V60 coffee..."*). Keep every stored interest visible and deletable in "My World."
3. **Protecting Realtime Voice Latency:** `upsert_learner_interest` must return `{ ok: true }` immediately in <50ms (using `ctx.waitUntil(...)` in `OpenSpeakDO` for any background lexicon seeding) so tool calls never introduce audible pauses in `gpt-realtime-2.1`.
4. **Avoiding Monotone Narrow-Topic Fatigue:** Rotate across the learner's top 2–3 active interests (e.g., Mon/Wed: Work series, Tue/Thu: Hobby series, Fri: Media/Culture reaction) while keeping each *series* narrowly coherent across 3–5 episodes.

### 5.3 Measuring Pedagogical Effectiveness

Track four high-signal metrics directly in `OpenSpeakDO` SQLite:
- **Receptive-to-Productive Conversion Rate:** % of `targetPhrases` introduced in a micro-podcast that the learner subsequently *produces* in voice chat within 7 days (the gold-standard indicator that $i+1$ input became active competence).
- **Comprehension Calibration Rate:** % of episodes rated `Just Right` (target: $\ge 80\%$) and median press-and-hold lookups per 150 words (healthy $i+1$ target: **2–6 lookups per 90s episode**; $>10$ signals $<93\%$ coverage and triggers automatic simplification).
- **Listen-to-Discuss Conversion:** % of finished micro-podcasts that immediately transition into a $\ge 3$-turn voice discussion.
- **Island Fluency Progression:** Drop in learner hesitation / increase in uninterrupted turn length (words per turn in user transcripts) across rehearsals 1 -> 3 of a Conversational Island.
