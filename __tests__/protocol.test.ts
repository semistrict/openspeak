import {
  OpenSpeakController,
  resolveActiveBriefingSegmentIndex,
  type VoiceTransportAdapter,
} from '@openspeak/core';
import { normalizePhraseMapping } from '../src/agents/phraseMapper';
import {
  buildSceneDesignerPrompts,
  normalizeDesignedScene,
} from '../src/agents/sceneDesigner';
import {
  ENV,
  normalizeLanguageKey,
  resolveTtsVoiceForLanguage,
  resolveVoiceForLanguage,
} from '../src/config/env';
import {
  appendAmbientUtterance,
  ensureFreshAmbientContext,
  isAmbientStale,
} from '../src/harness/ambientHarness';
import {
  detectSessionGap,
  findCurrentSessionStartIndex,
  formatMemoryForInstructions,
  formatPedagogyForInstructions,
  getRecentMessagesForHydration,
  getSupersededItemIds,
  shouldCompress,
} from '../src/harness/contextHarness';
import {
  applyProficiencyObservation,
  cefrToMidpoint,
  createEmptyProficiency,
  getActiveProficiency,
  getCefrTtsSpeed,
  getCefrVadSilenceMs,
  scoreToCefr,
} from '../src/pedagogy/proficiency';
import {
  computeNextIntervalDays,
  computeRetrievability,
  createLexicalItem,
  detectExactLexicalProduction,
  extractCapturablePhrase,
  normalizePhraseKey,
  recordLexicalReview,
  recordPhraseLookupLapse,
  selectDueLexicalItems,
} from '../src/pedagogy/srs';
import {
  applyRealtimeEventToMessages,
  buildHydrationEvents,
  buildInstructions,
  buildSessionUpdateEvent,
  parseToolCallEvent,
} from '../src/realtime/protocol';
import {
  createEmptyAmbientContext,
  EMPTY_CHAT_STATE,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  type CefrLevel,
  type ChatMessage,
  type ChatState,
  type LearnerProfile,
  type ListeningBriefing,
} from '../src/types';

describe('OpenAI Realtime GA protocol & native voice helpers', () => {
  it('loads latest model defaults from .env config and builds GA session.update with noise reduction + VAD', () => {
    expect(ENV.realtimeModel).toBe('gpt-realtime-2.1');
    expect(ENV.transcriptionModel).toBe('gpt-transcribe');
    expect(ENV.ttsModel).toBe('gpt-realtime-2.1-mini');
    expect(ENV.sceneDesignerModel).toBe('gpt-6.2-sol');
    expect(ENV.phraseMapperModel).toBe('gpt-6.2-sol');
    expect(ENV.realtimeVoice).toBe('marin');

    const event = buildSessionUpdateEvent(ENV, null);

    expect(event.type).toBe('session.update');
    expect(event.session.type).toBe('realtime');
    expect(event.session.model).toBe('gpt-realtime-2.1');
    expect(event.session.audio.input.format).toEqual({ type: 'audio/pcm', rate: 24000 });
    expect(event.session.audio.input.noise_reduction).toEqual({ type: 'near_field' });
    expect(event.session.audio.input.turn_detection).toEqual({
      type: 'server_vad',
      threshold: 0.8,
      prefix_padding_ms: 300,
      silence_duration_ms: 750,
    });
    expect(event.session.tools.map(t => t.name)).toEqual([
      'set_learning_language',
      'create_learning_scene',
      'interact_scene_item',
      'ask_ambient_context',
      'update_learner_profile',
      'generate_listening_briefing',
    ]);
  });

  it('resolves native non-English OpenAI voices and enforces ONLY-speak-X instructions', () => {
    expect(resolveVoiceForLanguage('Japanese', ENV)).toBe('harema');
    expect(resolveVoiceForLanguage('French', ENV)).toBe('brise');
    expect(resolveVoiceForLanguage('German', ENV)).toBe('nuri');
    expect(resolveVoiceForLanguage('Hindi', ENV)).toBe('nira');
    expect(resolveVoiceForLanguage('Korean', ENV)).toBe('noeul');
    expect(resolveVoiceForLanguage('Spanish', ENV)).toBe('marin');

    const instructions = buildInstructions('Spanish');
    expect(instructions).toContain('ONLY speak Spanish.');
  });

  it('streams transcripts into ordered history and ignores hydrated hist_ items', () => {
    let messages: ChatMessage[] = [];

    // Hydrated items replayed on reconnect must not duplicate into local chat UI
    messages = applyRealtimeEventToMessages(messages, {
      type: 'conversation.item.created',
      item: {
        id: 'hist_0_old1',
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Previous session turn' }],
      },
    });
    expect(messages).toHaveLength(0);

    messages = applyRealtimeEventToMessages(
      messages,
      {
        type: 'conversation.item.added',
        item: { id: 'u1', type: 'message', role: 'user', content: [] },
      },
      1000,
    );
    messages = applyRealtimeEventToMessages(
      messages,
      {
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: 'Hey, I want to learn Spanish.',
      },
      1200,
    );
    messages = applyRealtimeEventToMessages(
      messages,
      {
        type: 'response.output_audio_transcript.done',
        item_id: 'a1',
        transcript: '¡Hola! Vamos a practicar español juntos.',
      },
      1300,
    );

    expect(messages.map(m => [m.role, m.text, m.status])).toEqual([
      ['user', 'Hey, I want to learn Spanish.', 'final'],
      ['assistant', '¡Hola! Vamos a practicar español juntos.', 'final'],
    ]);

    const hydration = buildHydrationEvents(messages);
    expect(hydration).toHaveLength(2);
  });

  it('parses all four Realtime tool calls', () => {
    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c1',
        name: 'set_learning_language',
        arguments: JSON.stringify({ language: 'Japanese' }),
      }),
    ).toEqual({
      callId: 'c1',
      name: 'set_learning_language',
      args: { language: 'Japanese' },
    });

    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c2',
        name: 'ask_ambient_context',
        arguments: JSON.stringify({ question: 'Why did the chef get angry?' }),
      }),
    ).toEqual({
      callId: 'c2',
      name: 'ask_ambient_context',
      args: { question: 'Why did the chef get angry?' },
    });
  });
});

describe('Durable context compression & ambient 1-hour reset harness', () => {
  it('detects compression thresholds and collects superseded item IDs', () => {
    const msgs: ChatMessage[] = Array.from({ length: 14 }, (_, i) => ({
      id: `m${i}`,
      itemId: `item_${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Turn ${i}`,
      createdAt: i * 1000,
      status: 'final',
    }));

    const chat: ChatState = {
      ...EMPTY_CHAT_STATE,
      learningLanguage: 'Japanese',
      messages: msgs,
    };

    expect(shouldCompress(chat, ENV)).toBe(true);
    expect(getRecentMessagesForHydration(chat, ENV)).toHaveLength(ENV.recentTurnsWindow);
    expect(getSupersededItemIds(msgs, 0, 8)).toHaveLength(8);

    const block = formatMemoryForInstructions(
      {
        ...EMPTY_MEMORY,
        summary: 'Practiced ordering ramen in Tokyo.',
        vocabularyLearned: ['ラーメン (ramen)'],
      },
      null,
    );
    expect(block).toContain('Practiced ordering ramen in Tokyo.');
    expect(block).toContain('ラーメン (ramen)');
  });

  it('keeps ambient context within 1 hour and resets after >1 hour pause', () => {
    const t0 = 1_000_000;
    const base = createEmptyAmbientContext(t0);
    const { ambient: afterFirst } = appendAmbientUtterance(base, 'それはすごいね', 3_600_000, t0);

    // 30 minutes later -> still fresh
    expect(isAmbientStale(afterFirst, 3_600_000, t0 + 30 * 60_000)).toBe(false);
    const withinHour = ensureFreshAmbientContext(afterFirst, 3_600_000, t0 + 30 * 60_000);
    expect(withinHour.wasReset).toBe(false);
    expect(withinHour.ambient.utterances).toHaveLength(1);

    // 61 minutes later -> auto-resets!
    expect(isAmbientStale(afterFirst, 3_600_000, t0 + 61 * 60_000)).toBe(true);
    const afterHour = ensureFreshAmbientContext(afterFirst, 3_600_000, t0 + 61 * 60_000);
    expect(afterHour.wasReset).toBe(true);
    expect(afterHour.ambient.utterances).toHaveLength(0);
  });

  it('normalizes multi-word phrase mappings preserving whitespace and punctuation', () => {
    const res = normalizePhraseMapping('Me gustaría un café con leche.', {
      fullTranslation: 'I would like a coffee with milk.',
      phrases: [
        { text: 'Me gustaría', translation: 'I would like', literal: 'it would please me' },
        { text: 'un café con leche', translation: 'a coffee with milk', literal: '' },
      ],
    });

    expect(res.phrases.map(p => p.text).join('')).toBe('Me gustaría un café con leche.');
    expect(res.phrases[0]?.translation).toBe('I would like');
    expect(res.phrases[1]?.translation).toBe('a coffee with milk');
  });

  it('builds scene designer prompts and clamps normalized output', () => {
    const prompts = buildSceneDesignerPrompts({
      topic: 'Tokyo ramen bar',
      language: 'Japanese',
    });
    expect(prompts.userPrompt).toContain('Japanese');

    const scene = normalizeDesignedScene(
      {
        title: 'Midnight Ramen Counter',
        settingDescription: 'Warm lantern-lit ramen shop',
        palette: {
          skyTop: '#BCE7FD',
          skyBottom: 'bad',
          groundColor: '#A7E8BD',
          accentColor: '#FF5E3A',
        },
        ambientProps: [],
        items: [
          {
            id: 'ramen',
            emoji: '🍜',
            targetWord: 'ラーメン',
            translation: 'ramen',
            phonetic: 'ra-men',
            examplePhrase: 'ラーメンを一つください。',
            x: 0.01,
            y: 0.99,
            accentColor: '#FF5E3A',
            animation: 'float',
            speed: 'normal',
          },
        ],
      },
      'Japanese',
      'gpt-6.2-sol',
      42,
    );
    expect(scene.designedByModel).toBe('gpt-6.2-sol');
    expect(scene.items[0]?.x).toBeGreaterThanOrEqual(0.12);
  });
});

describe('CEFR proficiency hysteresis & calibration', () => {
  const uniformSkills = (score: number) => ({
    speakingFluency: score,
    lexicalRange: score,
    grammarAccuracy: score,
    listeningComprehension: score,
    pragmatics: score,
  });

  it('prevents oscillation on short low-evidence turns', () => {
    const base = {
      ...createEmptyProficiency('Japanese', 'Japanese', { initialCefr: 'B1', now: 1000 }),
      confidence: 0.82,
      assessedUserTurns: 12,
      totalUserTurns: 12,
    };

    // Short "はい" turn with low evidence weight must not drop B1 learner
    const next = applyProficiencyObservation(
      base,
      {
        observedSubSkills: uniformSkills(0.5),
        batchEvidenceWeight: 0.1,
        turnsEvaluated: 1,
        confidenceHint: 0.4,
      },
      2000,
    );

    expect(next.cefr).toBe('B1');
    expect(next.numericLevel).toBeGreaterThan(2.7);
  });

  it('enforces dead-band hysteresis and max +/-1 step for promotions and demotions', () => {
    // At A2 (midpoint 2.0), B1 lower boundary is 2.5 -> promotion requires >= 2.70, conf >= 0.60, turns >= 6
    const nearBoundary = {
      ...createEmptyProficiency('Spanish', 'Spanish', { initialCefr: 'A2', now: 1000 }),
      numericLevel: 2.6,
      subSkills: uniformSkills(2.6),
      confidence: 0.78,
      assessedUserTurns: 8,
      totalUserTurns: 8,
    };

    // Still inside dead-band (2.60 -> 2.65 < 2.70): must stay A2
    const heldInDeadBand = applyProficiencyObservation(
      nearBoundary,
      {
        observedSubSkills: uniformSkills(2.85),
        batchEvidenceWeight: 0.6,
        turnsEvaluated: 3,
        confidenceHint: 0.85,
      },
      2000,
    );
    expect(heldInDeadBand.numericLevel).toBeLessThan(2.7);
    expect(heldInDeadBand.cefr).toBe('A2');

    // Strong B2/C1 batch pushes past 2.70 -> promotes by at most +1 step (A2 -> B1, never A2 -> C1)
    const promoted = applyProficiencyObservation(
      {
        ...nearBoundary,
        numericLevel: 2.65,
        subSkills: uniformSkills(2.65),
      },
      {
        observedSubSkills: uniformSkills(5.8),
        batchEvidenceWeight: 1.0,
        turnsEvaluated: 4,
        confidenceHint: 0.9,
      },
      3000,
    );
    expect(promoted.numericLevel).toBeGreaterThanOrEqual(2.7);
    expect(promoted.cefr).toBe('B1');
    expect(promoted.lastPromotedAt).toBe(3000);

    // Demotion dead-band: B1 lower boundary is 2.5 -> demotion requires <= 2.25 & confidence >= 0.65
    const b1Steady = {
      ...createEmptyProficiency('Spanish', 'Spanish', { initialCefr: 'B1', now: 1000 }),
      numericLevel: 2.4,
      subSkills: uniformSkills(2.4),
      confidence: 0.85,
      assessedUserTurns: 12,
      totalUserTurns: 12,
    };

    // Slight dip above 2.25 stays B1
    const stillB1 = applyProficiencyObservation(
      b1Steady,
      {
        observedSubSkills: uniformSkills(2.1),
        batchEvidenceWeight: 0.5,
        turnsEvaluated: 3,
        confidenceHint: 0.85,
      },
      4000,
    );
    expect(stillB1.numericLevel).toBeGreaterThan(2.25);
    expect(stillB1.cefr).toBe('B1');

    // Deep drop below 2.25 demotes by at most -1 step (B1 -> A2, never B1 -> A0)
    const demoted = applyProficiencyObservation(
      {
        ...b1Steady,
        numericLevel: 2.3,
        subSkills: uniformSkills(2.3),
      },
      {
        observedSubSkills: uniformSkills(0.2),
        batchEvidenceWeight: 1.0,
        turnsEvaluated: 6,
        confidenceHint: 0.9,
      },
      5000,
    );
    expect(demoted.numericLevel).toBeLessThanOrEqual(2.25);
    expect(demoted.cefr).toBe('A2');
  });

  it('supports cold-start direct calibration and self-reported CEFR seeding', () => {
    // Cold-start without self-report & strong evidence jumps directly from A0 to observed B2
    const coldStart = createEmptyProficiency('Japanese', 'Japanese', {
      initialCefr: 'A0',
      now: 1000,
    });
    const calibrated = applyProficiencyObservation(
      coldStart,
      {
        observedSubSkills: uniformSkills(4.1),
        batchEvidenceWeight: 0.8,
        turnsEvaluated: 4,
        confidenceHint: 0.8,
        newMilestones: [
          {
            id: 'b2-discuss-work',
            level: 'B2',
            domain: 'work',
            statement: 'Can explain system architecture trade-offs fluently',
          },
        ],
        errorObservations: [
          {
            id: 'ja-wa-ga',
            pattern: 'Topic vs subject particle (は vs が)',
            category: 'grammar',
          },
        ],
        tutorNote: 'Strong technical vocabulary; keep nudging natural casual register.',
      },
      2000,
    );
    expect(calibrated.cefr).toBe('B2');
    expect(calibrated.numericLevel).toBeCloseTo(4.1, 2);
    expect(calibrated.milestones).toHaveLength(1);
    expect(calibrated.recurringErrors[0]?.count).toBe(1);

    // Resolving an error marks resolvedAt
    const resolved = applyProficiencyObservation(
      calibrated,
      {
        observedSubSkills: uniformSkills(4.2),
        batchEvidenceWeight: 0.7,
        turnsEvaluated: 6,
        errorObservations: [
          {
            id: 'ja-wa-ga',
            pattern: 'Topic vs subject particle (は vs が)',
            category: 'grammar',
            resolved: true,
          },
        ],
      },
      3000,
    );
    expect(resolved.recurringErrors[0]?.resolvedAt).toBe(3000);

    // Self-reported seed starts at band midpoint with low confidence 0.25 and refines smoothly
    const seeded = createEmptyProficiency('French', 'French', {
      selfReportedCefr: 'B1',
      now: 1000,
    });
    expect(seeded.cefr).toBe('B1');
    expect(seeded.numericLevel).toBe(cefrToMidpoint('B1'));
    expect(seeded.confidence).toBe(0.25);
    expect(scoreToCefr(seeded.numericLevel)).toBe('B1');

    const refined = applyProficiencyObservation(
      seeded,
      {
        observedSubSkills: uniformSkills(2.0),
        batchEvidenceWeight: 0.8,
        turnsEvaluated: 3,
      },
      2000,
    );
    expect(refined.numericLevel).toBeLessThan(3.0);
    expect(refined.numericLevel).toBeGreaterThan(2.0);
    expect(refined.cefr).toBe('B1');

    // getActiveProficiency resolves normalized language key
    const chat: ChatState = {
      ...EMPTY_CHAT_STATE,
      learningLanguage: '日本語',
      proficiencyByLanguage: {
        japanese: calibrated,
      },
    };
    expect(getActiveProficiency(chat)?.cefr).toBe('B2');
  });
});

describe('FSRS-5 stealth SRS lexical recycling engine', () => {
  const DAY = 86_400_000;

  it('creates items, advances FSRS-5 stability on review, and handles lookup lapses with debounce', () => {
    const t0 = 1_700_000_000_000;
    const item = createLexicalItem({
      id: 'lex-1',
      languageKey: 'Japanese',
      phrase: '気をつけて。',
      translation: 'be careful / take care',
      literal: 'ki o tsukete',
      source: 'phrase_hold',
      now: t0,
    });

    expect(item.languageKey).toBe('japanese');
    expect(item.normalizedPhrase).toBe('気をつけて');
    expect(item.state).toBe('new');
    expect(item.dueAt).toBe(t0);
    expect(computeRetrievability(0, item.stabilityDays)).toBe(1);
    expect(computeNextIntervalDays(item.stabilityDays)).toBeGreaterThan(0);

    // Within 2-min debounce -> no lapse penalty
    const debounced = recordPhraseLookupLapse(item, t0 + 60_000);
    expect(debounced.lapses).toBe(0);

    // After >2 min -> stealth lapse
    const lapsed = recordPhraseLookupLapse(debounced, t0 + 5 * 60_000);
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.state).toBe('learning');
    expect(lapsed.difficulty).toBeGreaterThan(item.difficulty);

    // Receptive-only reviews never exceed 7-day stability cap and never graduate to mastered
    let receptive = item;
    for (let i = 1; i <= 5; i++) {
      receptive = recordLexicalReview(receptive, 'easy', {
        wasProducedByUser: false,
        now: t0 + i * 5 * DAY,
      });
    }
    expect(receptive.stabilityDays).toBeLessThanOrEqual(7);
    expect(receptive.state).not.toBe('mastered');

    // Productive reviews grow stability across days and eventually master
    let productive = item;
    let clock = t0;
    for (let i = 0; i < 5; i++) {
      clock += Math.max(2, Math.ceil(productive.stabilityDays)) * DAY;
      productive = recordLexicalReview(productive, 'easy', {
        wasProducedByUser: true,
        now: clock,
      });
    }
    expect(productive.reps).toBe(5);
    expect(productive.lastProducedAt).toBe(clock);
    expect(productive.stabilityDays).toBeGreaterThanOrEqual(30);
    expect(productive.state).toBe('mastered');
  });

  it('selects due items respecting cooldown, language scoping, and category interleaving', () => {
    const now = 1_700_100_000_000;
    const dueA1 = {
      ...createLexicalItem({
        id: 'a1',
        languageKey: 'spanish',
        phrase: 'me gustaría',
        translation: 'I would like',
        category: 'verb_phrase',
        source: 'phrase_hold',
        now: now - 3 * DAY,
      }),
      dueAt: now - 2 * DAY,
    };
    const dueA2 = {
      ...createLexicalItem({
        id: 'a2',
        languageKey: 'spanish',
        phrase: 'tengo ganas de',
        translation: 'I feel like',
        category: 'verb_phrase',
        source: 'phrase_hold',
        now: now - 2 * DAY,
      }),
      dueAt: now - DAY,
    };
    const dueB1 = {
      ...createLexicalItem({
        id: 'b1',
        languageKey: 'spanish',
        phrase: 'sin embargo',
        translation: 'however',
        category: 'connector',
        source: 'ambient_qa',
        now: now - DAY,
      }),
      dueAt: now - 1000,
    };
    const coolingDown = {
      ...createLexicalItem({
        id: 'cool',
        languageKey: 'spanish',
        phrase: 'por supuesto',
        translation: 'of course',
        category: 'idiom',
        source: 'phrase_hold',
        now: now - 4 * DAY,
      }),
      dueAt: now - 3 * DAY,
      lastInjectedAt: now - 2 * 60_000, // 2 min ago < 10 min cooldown
    };
    const otherLang = createLexicalItem({
      id: 'ja1',
      languageKey: 'japanese',
      phrase: 'ちょうどいい',
      translation: 'just right',
      source: 'phrase_hold',
      now: now - DAY,
    });

    const selected = selectDueLexicalItems(
      [dueA1, dueA2, dueB1, coolingDown, otherLang],
      'Spanish',
      now,
      2,
    );

    // Must exclude coolingDown and Japanese item, and interleave verb_phrase + connector before doubling up!
    expect(selected.map(i => i.id)).toEqual(['a1', 'b1']);
  });

  it('detects exact lexical production for CJK and Latin word boundaries without false positives', () => {
    const now = 1_700_000_000_000;
    const items = [
      createLexicalItem({
        id: 'ja-ki',
        languageKey: 'japanese',
        phrase: '気をつけて',
        translation: 'be careful',
        source: 'phrase_hold',
        now,
      }),
      createLexicalItem({
        id: 'es-te',
        languageKey: 'spanish',
        phrase: 'te',
        translation: 'you (object)',
        source: 'phrase_hold',
        now,
      }),
      createLexicalItem({
        id: 'es-gustaria',
        languageKey: 'spanish',
        phrase: 'Me gustaría',
        translation: 'I would like',
        source: 'phrase_hold',
        now,
      }),
    ];

    expect(
      detectExactLexicalProduction('じゃあ、気をつけて帰ってね！', items, 'Japanese').map(i => i.id),
    ).toEqual(['ja-ki']);

    // "te" must NOT match inside "restaurante", while "me gustaría" DOES match
    expect(
      detectExactLexicalProduction('Hoy me gustaría ir al restaurante.', items, 'Spanish').map(
        i => i.id,
      ),
    ).toEqual(['es-gustaria']);
    expect(normalizePhraseKey('  ¿Me   GUSTARÍA? ')).toBe('me gustaría');
  });

  it('extracts capturable phrases bidirectionally for foreign and English messages', () => {
    // Forward Japanese -> English
    expect(
      extractCapturablePhrase(
        { text: '気をつけて', translation: 'be careful', literal: 'ki o tsukete' },
        '気をつけて帰ってね',
        'Japanese',
      ),
    ).toEqual({
      phrase: '気をつけて',
      translation: 'be careful',
      literal: 'ki o tsukete',
      contextSentence: '気をつけて帰ってね',
    });

    // Reversed English user -> Japanese target
    expect(
      extractCapturablePhrase(
        { text: 'Can I have', translation: 'ください', literal: 'kudasai' },
        'Can I have a coffee please?',
        'Japanese',
      ),
    ).toEqual({
      phrase: 'ください',
      translation: 'Can I have',
      literal: 'kudasai',
      contextSentence: 'Can I have a coffee please?',
    });

    // Reversed English user -> Spanish target
    expect(
      extractCapturablePhrase(
        { text: 'I would like', translation: 'Me gustaría' },
        'I would like a coffee with milk please.',
        'Spanish',
      ),
    ).toEqual({
      phrase: 'Me gustaría',
      translation: 'I would like',
      literal: undefined,
      contextSentence: 'I would like a coffee with milk please.',
    });

    // Forward Spanish -> English
    expect(
      extractCapturablePhrase(
        { text: 'un café con leche', translation: 'a coffee with milk' },
        'Me gustaría un café con leche.',
        'Spanish',
      ),
    ).toEqual({
      phrase: 'un café con leche',
      translation: 'a coffee with milk',
      literal: undefined,
      contextSentence: 'Me gustaría un café con leche.',
    });

    // Pure English noise / identical string skipped
    expect(
      extractCapturablePhrase(
        { text: 'hello', translation: 'hello' },
        'hello',
        'Japanese',
      ),
    ).toBeNull();
  });
});

describe('Dynamic pedagogical instructions, new Realtime tools & CEFR-scaled VAD', () => {
  it('builds Split-Channel Immersion instructions preserving ONLY speak <language> within token budget', () => {
    const proficiency = {
      ...createEmptyProficiency('Japanese', 'Japanese', { initialCefr: 'A1', now: 1000 }),
      recurringErrors: [
        {
          id: 'ja-particle-wo',
          pattern: 'Omitting direct-object particle を',
          category: 'grammar' as const,
          count: 3,
          lastSeenAt: 1000,
          resolvedAt: null,
        },
      ],
      notes: 'Enjoys coffee shops; benefits from slow clear phrasing.',
    };

    const profile: LearnerProfile = {
      ...EMPTY_LEARNER_PROFILE,
      displayName: 'Ramon',
      occupation: 'Systems engineer',
      interests: ['pour-over coffee', 'cycling', 'sci-fi'],
      hobbies: ['espresso'],
      goalsByLanguage: { japanese: 'Chat with baristas in Kyoto' },
      islands: [
        {
          id: 'island-coffee',
          languageKey: 'japanese',
          title: 'Kyoto Cafes',
          topic: 'Ordering pour-over coffee',
          keyPhrases: ['浅煎り', 'おすすめはどれですか'],
          readiness: 'building',
          createdAt: 1000,
          lastPracticedAt: null,
        },
      ],
      correctionStyle: 'explicit_brief',
    };

    const dueItems = [
      createLexicalItem({
        id: 'd1',
        languageKey: 'japanese',
        phrase: '気をつけて',
        translation: 'be careful',
        source: 'phrase_hold',
        now: 1000,
      }),
      createLexicalItem({
        id: 'd2',
        languageKey: 'japanese',
        phrase: 'ちょうどいい',
        translation: 'just right',
        source: 'phrase_hold',
        now: 1000,
      }),
    ];

    const briefing: ListeningBriefing = {
      id: 'br-1',
      languageKey: 'japanese',
      language: 'Japanese',
      title: 'Morning in Shimokitazawa',
      topic: 'Choosing a single-origin roast',
      targetCefr: 'A2',
      voice: 'shimmer',
      audioDurationMs: 55_000,
      hasAudio: true,
      segments: [],
      comprehensionPrompt: 'Which roast did the barista recommend?',
      recycledLexicalIds: ['d2'],
      createdAt: 1000,
      listenedAt: null,
    };

    const pedagogyBlock = formatPedagogyForInstructions(profile, proficiency, dueItems, briefing);
    expect(pedagogyBlock.length).toBeLessThanOrEqual(1250);
    expect(pedagogyBlock).toContain('LEARNER LEVEL (Japanese A1)');
    expect(pedagogyBlock).toContain('Split-Channel Immersion');
    expect(pedagogyBlock).toContain('pour-over coffee');
    expect(pedagogyBlock).toContain('Kyoto Cafes');
    expect(pedagogyBlock).toContain('CORRECTION STYLE (explicit_brief)');
    expect(pedagogyBlock).toContain('気をつけて');
    expect(pedagogyBlock).toContain('ちょうどいい');
    expect(pedagogyBlock).toContain('Morning in Shimokitazawa');

    const fullInstructions = buildInstructions('Japanese', EMPTY_MEMORY, null, {
      profile,
      proficiency,
      dueLexicalItems: dueItems,
      activeBriefing: briefing,
    });
    expect(fullInstructions).toContain('ONLY speak Japanese.');
    expect(fullInstructions).toContain('Split-Channel Immersion');
    expect(fullInstructions).toContain('update_learner_profile');
    expect(fullInstructions).toContain('generate_listening_briefing');
  });

  it('parses update_learner_profile and generate_listening_briefing tool calls and ignores [Briefing ...] cues', () => {
    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c-prof',
        name: 'update_learner_profile',
        arguments: JSON.stringify({
          occupation: 'Product designer',
          addInterests: ['specialty coffee', 'hiking'],
          correctionStyle: 'flow_first',
          addIsland: {
            title: 'Tokyo Ramen',
            topic: 'Ordering ramen with custom toppings',
            keyPhrases: ['かたさ普通で'],
          },
        }),
      }),
    ).toEqual({
      callId: 'c-prof',
      name: 'update_learner_profile',
      args: {
        occupation: 'Product designer',
        addInterests: ['specialty coffee', 'hiking'],
        correctionStyle: 'flow_first',
        addIsland: {
          title: 'Tokyo Ramen',
          topic: 'Ordering ramen with custom toppings',
          keyPhrases: ['かたさ普通で'],
        },
      },
    });

    // Empty update_learner_profile is ignored
    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c-empty',
        name: 'update_learner_profile',
        arguments: JSON.stringify({}),
      }),
    ).toBeNull();

    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c-br',
        name: 'generate_listening_briefing',
        arguments: JSON.stringify({ topic: 'Kyoto coffee roasters', seriesTag: 'kyoto-coffee' }),
      }),
    ).toEqual({
      callId: 'c-br',
      name: 'generate_listening_briefing',
      args: { topic: 'Kyoto coffee roasters', seriesTag: 'kyoto-coffee' },
    });

    // Empty {} is valid for generate_listening_briefing (defaults to learner's top interest)
    expect(
      parseToolCallEvent({
        type: 'response.function_call_arguments.done',
        call_id: 'c-br-default',
        name: 'generate_listening_briefing',
        arguments: JSON.stringify({}),
      }),
    ).toEqual({
      callId: 'c-br-default',
      name: 'generate_listening_briefing',
      args: {},
    });

    // Synthetic [Briefing ...] user cue is filtered from chat UI messages
    const filtered = applyRealtimeEventToMessages([], {
      type: 'conversation.item.added',
      item: {
        id: 'u-br-cue',
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '[Briefing Finished] Ask me about the story.' }],
      },
    });
    expect(filtered).toHaveLength(0);
  });

  it('scales VAD silence duration by CEFR level and resolves normalized keys & TTS voices', () => {
    const expectedSilence: Array<[CefrLevel, number]> = [
      ['A0', 1400],
      ['A1', 1400],
      ['A2', 1150],
      ['B1', 900],
      ['B2', 750],
      ['C1', 650],
      ['C2', 650],
    ];

    for (const [level, ms] of expectedSilence) {
      expect(getCefrVadSilenceMs(level)).toBe(ms);
      const evt = buildSessionUpdateEvent(ENV, 'Japanese', EMPTY_MEMORY, null, null, {
        proficiency: createEmptyProficiency('Japanese', 'Japanese', { initialCefr: level }),
      });
      expect(evt.session.audio.input.turn_detection).toEqual({
        type: 'server_vad',
        threshold: ENV.vadThreshold,
        prefix_padding_ms: 300,
        silence_duration_ms: ms,
      });
    }

    // Without proficiency, falls back to config.vadSilenceMs
    const fallbackEvt = buildSessionUpdateEvent(ENV, 'Japanese');
    expect(fallbackEvt.session.audio.input.turn_detection).toEqual({
      type: 'server_vad',
      threshold: ENV.vadThreshold,
      prefix_padding_ms: 300,
      silence_duration_ms: ENV.vadSilenceMs,
    });

    // TTS speed calibration & voice compatibility
    expect(getCefrTtsSpeed('A1')).toBe(0.85);
    expect(getCefrTtsSpeed('B1')).toBe(0.97);
    expect(getCefrTtsSpeed('C1')).toBe(1.0);

    expect(normalizeLanguageKey('日本語')).toBe('japanese');
    expect(normalizeLanguageKey('Español')).toBe('spanish');
    expect(normalizeLanguageKey('Français')).toBe('french');
    expect(normalizeLanguageKey('  ')).toBeNull();

    // Realtime-only 'harema' maps cleanly to a supported /audio/speech voice
    expect(resolveTtsVoiceForLanguage('Japanese', ENV)).toBe('shimmer');
    expect(resolveTtsVoiceForLanguage('Spanish', ENV)).toBe('marin');
  });

  it('starts a fresh session page after >=2h away, injects fresh-session context, and supports PTT mode', () => {
    const t0 = 1_760_000_000_000;
    const oldMsgs: ChatMessage[] = [
      { id: 'm1', role: 'user', text: 'Hola', createdAt: t0, status: 'final' },
      { id: 'm2', role: 'assistant', text: '¡Hola! ¿Cómo estás?', createdAt: t0 + 10_000, status: 'final' },
    ];

    // 30 minutes later -> still same session
    const withinGap = t0 + 30 * 60_000;
    expect(detectSessionGap(oldMsgs, withinGap).isFreshSession).toBe(false);
    expect(findCurrentSessionStartIndex(oldMsgs, withinGap)).toBe(0);
    expect(
      getRecentMessagesForHydration({ ...EMPTY_CHAT_STATE, messages: oldMsgs }, ENV, withinGap),
    ).toHaveLength(2);

    // 3 hours later -> fresh empty page (startIndex === length), 0 stale turns hydrated, fresh context injected
    const threeHoursLater = t0 + 3 * 60 * 60_000;
    const gap = detectSessionGap(oldMsgs, threeHoursLater);
    expect(gap.isFreshSession).toBe(true);
    expect(gap.contextNote).toContain('fresh session');
    expect(findCurrentSessionStartIndex(oldMsgs, threeHoursLater)).toBe(2);
    expect(
      getRecentMessagesForHydration({ ...EMPTY_CHAT_STATE, messages: oldMsgs }, ENV, threeHoursLater),
    ).toHaveLength(0);

    const instructions = buildInstructions(
      'Spanish',
      { ...EMPTY_MEMORY, summary: 'Loves pour-over coffee.' },
      null,
      { sessionGap: gap },
    );
    expect(instructions).toContain('FRESH SESSION CONTEXT:');
    expect(instructions).toContain('Loves pour-over coffee.');

    // Once user sends a new turn in the new session, only the new session is hydrated
    const withNewTurn: ChatMessage[] = [
      ...oldMsgs,
      { id: 'm3', role: 'user', text: 'Buenos días', createdAt: threeHoursLater, status: 'final' },
    ];
    expect(findCurrentSessionStartIndex(withNewTurn, threeHoursLater + 5_000)).toBe(2);
    expect(
      getRecentMessagesForHydration(
        { ...EMPTY_CHAT_STATE, messages: withNewTurn },
        ENV,
        threeHoursLater + 5_000,
      ).map(m => m.id),
    ).toEqual(['m3']);

    // PTT mode disables server/semantic VAD (turn_detection: null)
    const pttEvt = buildSessionUpdateEvent(ENV, 'Spanish', EMPTY_MEMORY, null, null, null, 'ptt');
    expect(pttEvt.session.audio.input.turn_detection).toBeNull();
  });

  it('keeps briefing segment highlight monotonic across inter-segment pauses without jumping back to segment 0', () => {
    const segments = [
      { id: 'seg-1', text: 'One', translation: 'One', phrases: [], startMs: 0, endMs: 5000 },
      { id: 'seg-2', text: 'Two', translation: 'Two', phrases: [], startMs: 5350, endMs: 11000 },
      { id: 'seg-3', text: 'Three', translation: 'Three', phrases: [], startMs: 11350, endMs: 18000 },
    ];

    // Idle at 0:00 -> no segment highlighted
    expect(resolveActiveBriefingSegmentIndex(segments, 0, 18000, 18000, false)).toBe(-1);
    // Playing at 0:00 -> first segment
    expect(resolveActiveBriefingSegmentIndex(segments, 0, 18000, 18000, true)).toBe(0);
    // Inside 350ms gap between seg-1 and seg-2 -> stays on seg-1 (index 0)
    expect(resolveActiveBriefingSegmentIndex(segments, 5150, 18000, 18000, true)).toBe(0);
    // Entering seg-2 -> index 1
    expect(resolveActiveBriefingSegmentIndex(segments, 5350, 18000, 18000, true)).toBe(1);
    // Inside 350ms gap between seg-2 and seg-3 -> stays on seg-2 (index 1), NOT index 0 or 2!
    expect(resolveActiveBriefingSegmentIndex(segments, 11100, 18000, 18000, true)).toBe(1);
    // Entering seg-3 -> index 2
    expect(resolveActiveBriefingSegmentIndex(segments, 11350, 18000, 18000, true)).toBe(2);
    // At/past end -> stays on last segment
    expect(resolveActiveBriefingSegmentIndex(segments, 18500, 18000, 18000, true)).toBe(2);
  });

  it('prevents duplicate tutor responses when silent tools fire during a spoken turn', () => {
    const toolOutputs: Array<{ callId: string; trigger?: boolean }> = [];
    let responseRequests = 0;

    const controller = new OpenSpeakController({
      getEnv: async () => ({}),
      getSecret: async () => '',
      setSecret: async () => {},
      log: () => {},
    });

    const mockTransport: VoiceTransportAdapter = {
      connect: async () => null,
      disconnect: () => {},
      setMuted: () => {},
      updateInstructions: () => {},
      sendToolOutput: (callId, _output, triggerResponse) => {
        toolOutputs.push({ callId, trigger: triggerResponse });
      },
      requestResponse: () => {
        responseRequests += 1;
      },
      sendSceneItemTapCue: () => {},
      sendBriefingDiscussionCue: () => {},
    };

    controller.attachAdapters(mockTransport);

    // Case 1: Model speaks AND emits update_learner_profile in the same turn -> 0 extra response.create
    controller.handleServerEvent({ type: 'response.created' });
    controller.handleServerEvent({
      type: 'response.output_audio_transcript.delta',
      item_id: 'a-1',
      delta: 'Super !',
    });
    controller.handleToolCall({
      callId: 'call_spoken_1',
      name: 'update_learner_profile',
      args: { addInterests: ['New York food'] },
    });
    controller.handleServerEvent({ type: 'response.done' });

    expect(toolOutputs).toEqual([{ callId: 'call_spoken_1', trigger: false }]);
    expect(responseRequests).toBe(0);

    // Case 2: Tool-only turn with NO speech -> exactly 1 response.create after response.done
    controller.handleServerEvent({ type: 'response.created' });
    controller.handleToolCall({
      callId: 'call_silent_2',
      name: 'update_learner_profile',
      args: { occupation: 'Engineer' },
    });
    expect(responseRequests).toBe(0);
    controller.handleServerEvent({ type: 'response.done' });
    expect(responseRequests).toBe(1);
  });
});
