import { normalizeLanguageKey } from '../config/env';
import type {
  FsrsGrade,
  LexicalItem,
  LexicalReviewOutcome,
  LexicalSource,
  LexicalState,
  PhraseSegment,
} from '../types';

/**
 * FSRS-5 default 19 weights matching open-spaced-repetition/fsrs4anki.
 */
export const FSRS5_DEFAULT_WEIGHTS: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, // w0..w3: initial stability (Again..Easy)
  7.1949, 0.5345, // w4..w5: initial difficulty
  1.4604, 0.0046, // w6..w7: difficulty delta & mean reversion
  1.54575, 0.1192, 1.01925, // w8..w10: recall stability growth
  1.9395, 0.11, 0.29605, 2.2698, // w11..w14: forget (lapse) stability
  0.2315, 2.9898, // w15..w16: hard penalty & easy bonus
  0.51655, 0.6621, // w17..w18: same-day short-term stability
] as const;

const MS_PER_DAY = 86_400_000;
const FSRS_FACTOR = 19 / 81;
const FSRS_DECAY = -0.5;
const DEFAULT_DESIRED_RETENTION = 0.88;
const DEFAULT_INJECTION_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_LAPSE_DEBOUNCE_MS = 2 * 60_000;

export interface CreateLexicalItemParams {
  id?: string;
  languageKey: string;
  phrase: string;
  translation: string;
  literal?: string;
  contextSentence?: string;
  category?: string;
  source: LexicalSource;
  initialGrade?: FsrsGrade;
  now?: number;
}

export interface RecordLexicalReviewOptions {
  wasProducedByUser?: boolean;
  now?: number;
  desiredRetention?: number;
}

export interface SelectDueLexicalOptions {
  cooldownMs?: number;
  activeTopicText?: string;
}

export interface CapturablePhrase {
  phrase: string;
  translation: string;
  literal?: string;
  contextSentence?: string;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) {
    return min;
  }
  return Math.min(max, Math.max(min, v));
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function wAt(index: number, weights: readonly number[] = FSRS5_DEFAULT_WEIGHTS): number {
  return weights[index] ?? 1;
}

function toFsrsGrade(outcome: LexicalReviewOutcome | FsrsGrade): FsrsGrade {
  if (typeof outcome === 'number') {
    return outcome;
  }
  switch (outcome) {
    case 'again':
      return 1;
    case 'hard':
      return 2;
    case 'good':
      return 3;
    case 'easy':
      return 4;
  }
}

export function computeRetrievability(elapsedDays: number, stabilityDays: number): number {
  if (stabilityDays <= 0) {
    return 0;
  }
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + FSRS_FACTOR * (t / stabilityDays), FSRS_DECAY);
}

export function computeNextIntervalDays(
  stabilityDays: number,
  desiredRetention = DEFAULT_DESIRED_RETENTION,
): number {
  const r = clamp(desiredRetention, 0.7, 0.97);
  const safeStability = Math.max(0.01, stabilityDays);
  return Math.max(
    0.04,
    (safeStability / FSRS_FACTOR) * (Math.pow(r, 1 / FSRS_DECAY) - 1),
  );
}

function initDifficulty(grade: FsrsGrade, w = FSRS5_DEFAULT_WEIGHTS): number {
  return clamp(wAt(4, w) - Math.exp(wAt(5, w) * (grade - 1)) + 1, 1, 10);
}

function nextDifficulty(d: number, grade: FsrsGrade, w = FSRS5_DEFAULT_WEIGHTS): number {
  const deltaD = -wAt(6, w) * (grade - 3);
  const damped = d + (deltaD * (10 - d)) / 9;
  const meanReverted = wAt(7, w) * initDifficulty(4, w) + (1 - wAt(7, w)) * damped;
  return clamp(meanReverted, 1, 10);
}

function nextShortTermStability(
  s: number,
  grade: FsrsGrade,
  w = FSRS5_DEFAULT_WEIGHTS,
): number {
  const raw = s * Math.exp(wAt(17, w) * (grade - 3 + wAt(18, w)));
  return grade >= 3 ? Math.max(s, raw) : Math.max(0.01, raw);
}

function nextRecallStability(
  d: number,
  s: number,
  r: number,
  grade: FsrsGrade,
  w = FSRS5_DEFAULT_WEIGHTS,
): number {
  const hardPenalty = grade === 2 ? wAt(15, w) : 1;
  const easyBonus = grade === 4 ? wAt(16, w) : 1;
  const growth =
    Math.exp(wAt(8, w)) *
    (11 - d) *
    Math.pow(Math.max(0.01, s), -wAt(9, w)) *
    (Math.exp(wAt(10, w) * (1 - r)) - 1) *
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
    wAt(11, w) *
    Math.pow(Math.max(1, d), -wAt(12, w)) *
    (Math.pow(Math.max(0.01, s) + 1, wAt(13, w)) - 1) *
    Math.exp(wAt(14, w) * (1 - r));
  return clamp(raw, 0.01, Math.max(0.01, s));
}

export function normalizePhraseKey(phrase: string): string {
  return phrase
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .replace(/\s+/g, ' ');
}

function buildDeterministicLexicalId(languageKey: string, normalizedPhrase: string, now: number): string {
  let hash = 2166136261;
  const input = `${languageKey}:${normalizedPhrase}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(36);
  return `lex-${languageKey.slice(0, 4)}-${hex}-${now.toString(36).slice(-4)}`;
}

export function createLexicalItem(params: CreateLexicalItemParams): LexicalItem {
  const now = params.now ?? Date.now();
  const languageKey =
    normalizeLanguageKey(params.languageKey) ?? params.languageKey.trim().toLowerCase();
  const phrase = params.phrase.trim();
  const normalizedPhrase = normalizePhraseKey(phrase);
  const defaultGrade: FsrsGrade =
    params.initialGrade ??
    (params.source === 'scene_item' || params.source === 'ambient_qa' ? 2 : 1);

  const stabilityDays = round4(wAt(defaultGrade - 1));
  const difficulty = round4(initDifficulty(defaultGrade));

  const isImmediateDue =
    params.source === 'phrase_hold' ||
    params.source === 'briefing_hold' ||
    params.source === 'assessor_gap' ||
    defaultGrade === 1;

  const dueAt = isImmediateDue
    ? now
    : now + Math.round(computeNextIntervalDays(stabilityDays) * MS_PER_DAY);

  const state: LexicalState = params.source === 'scene_item' ? 'learning' : 'new';

  return {
    id: params.id?.trim() || buildDeterministicLexicalId(languageKey, normalizedPhrase, now),
    languageKey,
    phrase,
    normalizedPhrase,
    translation: params.translation.trim(),
    literal: params.literal?.trim() || undefined,
    contextSentence: params.contextSentence?.trim() || undefined,
    category: params.category?.trim() || undefined,
    source: params.source,
    state,
    stabilityDays,
    difficulty,
    reps: 0,
    lapses: 0,
    dueAt,
    lastSeenAt: now,
    lastInjectedAt: null,
    lastProducedAt: null,
    createdAt: now,
  };
}

export function recordLexicalReview(
  item: LexicalItem,
  outcome: LexicalReviewOutcome | FsrsGrade,
  opts: RecordLexicalReviewOptions = {},
): LexicalItem {
  const grade = toFsrsGrade(outcome);
  const now = opts.now ?? Date.now();
  const wasProduced = opts.wasProducedByUser ?? grade >= 3;
  const referenceTs = item.lastProducedAt ?? item.lastSeenAt ?? item.createdAt;
  const elapsedDays = Math.max(0, (now - referenceTs) / MS_PER_DAY);
  const r = computeRetrievability(elapsedDays, item.stabilityDays);

  const nextD = round4(nextDifficulty(item.difficulty, grade));
  let nextS: number;

  if (elapsedDays < 1) {
    nextS = nextShortTermStability(item.stabilityDays, grade);
  } else if (grade === 1) {
    nextS = nextForgetStability(item.difficulty, item.stabilityDays, r);
  } else {
    nextS = nextRecallStability(item.difficulty, item.stabilityDays, r, grade);
  }

  const hasBeenProduced = wasProduced || item.lastProducedAt !== null;
  if (!hasBeenProduced) {
    // Cap receptive-only stability until the learner produces the phrase aloud
    nextS = Math.min(nextS, 7);
  }
  nextS = round4(Math.max(0.25, nextS));

  const nextReps = grade === 1 ? item.reps : item.reps + 1;
  const nextLapses = grade === 1 ? item.lapses + 1 : item.lapses;

  let nextState: LexicalState;
  if (grade === 1) {
    nextState = 'learning';
  } else if (hasBeenProduced && nextS >= 30 && nextReps >= 4) {
    nextState = 'mastered';
  } else if (nextReps >= 2 && nextS >= 1.5) {
    nextState = 'review';
  } else {
    nextState = 'learning';
  }

  const dueAt =
    grade === 1
      ? now
      : now + Math.round(computeNextIntervalDays(nextS, opts.desiredRetention) * MS_PER_DAY);

  return {
    ...item,
    state: nextState,
    stabilityDays: nextS,
    difficulty: nextD,
    reps: nextReps,
    lapses: nextLapses,
    dueAt,
    lastSeenAt: now,
    lastProducedAt: wasProduced ? now : item.lastProducedAt,
  };
}

export function recordPhraseLookupLapse(
  item: LexicalItem,
  now = Date.now(),
  minDebounceMs = DEFAULT_LAPSE_DEBOUNCE_MS,
): LexicalItem {
  if (now - item.lastSeenAt <= minDebounceMs) {
    return {
      ...item,
      lastSeenAt: now,
    };
  }

  const elapsedDays = Math.max(0, (now - item.lastSeenAt) / MS_PER_DAY);
  const r = computeRetrievability(elapsedDays, item.stabilityDays);
  const nextD = round4(nextDifficulty(item.difficulty, 1));
  const rawNextS =
    elapsedDays < 1
      ? nextShortTermStability(item.stabilityDays, 1)
      : nextForgetStability(item.difficulty, item.stabilityDays, r);
  const nextS = round4(Math.max(0.25, Math.min(item.stabilityDays, rawNextS)));

  return {
    ...item,
    state: 'learning',
    stabilityDays: nextS,
    difficulty: nextD,
    lapses: item.lapses + 1,
    dueAt: now,
    lastSeenAt: now,
  };
}

function extractTopicKeywords(text: string | undefined): Set<string> {
  if (!text) {
    return new Set();
  }
  const tokens = text
    .toLowerCase()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(token => token.length >= 4);
  return new Set(tokens);
}

export function selectDueLexicalItems(
  items: LexicalItem[],
  languageKey: string | null | undefined,
  now = Date.now(),
  limit = 3,
  opts: SelectDueLexicalOptions = {},
): LexicalItem[] {
  const targetKey = normalizeLanguageKey(languageKey);
  if (!targetKey || limit <= 0 || items.length === 0) {
    return [];
  }

  const cooldownMs = opts.cooldownMs ?? DEFAULT_INJECTION_COOLDOWN_MS;
  const topicKeywords = extractTopicKeywords(opts.activeTopicText);

  const scored = items
    .filter(item => {
      if (normalizeLanguageKey(item.languageKey) !== targetKey) {
        return false;
      }
      if (item.state === 'mastered') {
        return false;
      }
      if (item.dueAt > now) {
        return false;
      }
      if (item.lastInjectedAt !== null && now - item.lastInjectedAt < cooldownMs) {
        return false;
      }
      return true;
    })
    .map(item => {
      const elapsedDays = Math.max(0, (now - item.lastSeenAt) / MS_PER_DAY);
      const r = computeRetrievability(elapsedDays, item.stabilityDays);
      const urgency = 1 - r;
      const stateBoost =
        item.state === 'learning' ? 0.25 : item.state === 'new' ? 0.15 : 0;
      const intentBoost =
        item.source === 'phrase_hold' ||
        item.source === 'briefing_hold' ||
        item.source === 'ambient_qa'
          ? 0.12
          : 0;
      const leechPenalty = item.lapses > 5 ? -0.25 : 0;

      let topicBoost = 0;
      if (topicKeywords.size > 0) {
        const hay = `${item.translation} ${item.contextSentence ?? ''}`.toLowerCase();
        for (const kw of topicKeywords) {
          if (hay.includes(kw)) {
            topicBoost = 0.2;
            break;
          }
        }
      }

      return {
        item,
        score: urgency + stateBoost + intentBoost + leechPenalty + topicBoost,
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (a.item.dueAt !== b.item.dueAt) {
        return a.item.dueAt - b.item.dueAt;
      }
      return a.item.createdAt - b.item.createdAt;
    });

  // Interleaving pass: prefer distinct categories/sources before doubling up
  const selected: LexicalItem[] = [];
  const usedGroups = new Set<string>();

  for (const entry of scored) {
    if (selected.length >= limit) {
      break;
    }
    const group = entry.item.category || entry.item.source;
    if (!usedGroups.has(group)) {
      selected.push(entry.item);
      usedGroups.add(group);
    }
  }

  for (const entry of scored) {
    if (selected.length >= limit) {
      break;
    }
    if (!selected.includes(entry.item)) {
      selected.push(entry.item);
    }
  }

  return selected;
}

const NON_SPACE_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function detectExactLexicalProduction(
  userText: string,
  items: LexicalItem[],
  languageKey: string | null | undefined,
): LexicalItem[] {
  const targetKey = normalizeLanguageKey(languageKey);
  const normText = normalizePhraseKey(userText);
  if (!targetKey || !normText || items.length === 0) {
    return [];
  }

  const matched: LexicalItem[] = [];

  for (const item of items) {
    if (item.state === 'mastered') {
      continue;
    }
    if (normalizeLanguageKey(item.languageKey) !== targetKey) {
      continue;
    }
    const needle = item.normalizedPhrase || normalizePhraseKey(item.phrase);
    if (needle.length < 2) {
      continue;
    }

    if (NON_SPACE_SCRIPT_RE.test(needle)) {
      if (normText.includes(needle)) {
        matched.push(item);
      }
    } else {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`,
        'u',
      );
      if (pattern.test(normText)) {
        matched.push(item);
      }
    }
  }

  return matched;
}

const NON_LATIN_SCRIPTS: Record<string, RegExp> = {
  japanese: /[\u3040-\u30ff\u3400-\u9fff]/,
  korean: /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/,
  chinese: /[\u3400-\u9fff]/,
  hindi: /[\u0900-\u097f]/,
  arabic: /[\u0600-\u06ff]/,
  russian: /[\u0400-\u04ff]/,
};

const ENGLISH_STOPWORDS = new Set([
  'the', 'a', 'an', 'i', 'you', 'we', 'they', 'he', 'she', 'it',
  'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being',
  'would', 'could', 'should', 'can', 'will', 'may', 'might',
  'have', 'has', 'had', 'do', 'does', 'did', 'want', 'like', 'need',
  'please', 'thanks', 'thank', 'hello', 'hi', 'hey',
  'to', 'of', 'for', 'with', 'in', 'on', 'at', 'from', 'about', 'that', 'this',
  'my', 'your', 'our', 'their', 'what', 'how', 'where', 'when', 'why', 'who',
  'not', "don't", "can't", "i'd", "i'm", "it's", "that's",
]);

const TARGET_LATIN_STOPWORDS: Record<string, Set<string>> = {
  spanish: new Set([
    'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'en', 'con', 'por', 'para',
    'me', 'te', 'se', 'nos', 'quiero', 'gustaría', 'gustaria', 'estoy', 'está', 'esta', 'tengo',
    'hola', 'gracias', 'café', 'cafe', 'leche', 'agua', 'qué', 'que', 'cómo', 'como', 'dónde', 'donde',
    'sí', 'si', 'pero', 'porque', 'muy', 'bien', 'buenos', 'buenas', 'días', 'dias', 'también', 'tambien',
  ]),
  french: new Set([
    'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'avec', 'pour', 'dans', 'sur',
    'je', 'tu', 'il', 'elle', 'nous', 'vous', 'ils', 'elles', 'suis', 'est', 'sont',
    'voudrais', 'merci', 'bonjour', 'salut', 'oui', 'non', 'mais', 'très', 'tres', 'bien',
    "c'est", "j'ai", "qu'est", 'est-ce', 'ça', 'ca', 'café', 'eau', 'comment', 'où',
  ]),
  german: new Set([
    'der', 'die', 'das', 'ein', 'eine', 'einen', 'einem', 'einer', 'und', 'oder', 'mit', 'für', 'fur',
    'ich', 'du', 'er', 'sie', 'wir', 'ihr', 'bin', 'ist', 'sind', 'habe', 'haben', 'möchte', 'mochte',
    'bitte', 'danke', 'hallo', 'guten', 'nicht', 'auch', 'sehr', 'gut', 'wie', 'was', 'wo', 'kaffee',
  ]),
  italian: new Set([
    'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'di', 'del', 'della', 'con', 'per', 'in',
    'vorrei', 'sono', 'sei', 'è', 'ciao', 'grazie', 'prego', 'buongiorno', 'molto', 'bene', 'che', 'come', 'dove',
  ]),
  portuguese: new Set([
    'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'em', 'com', 'para', 'por',
    'eu', 'você', 'voce', 'estou', 'está', 'esta', 'quero', 'gostaria', 'obrigado', 'obrigada',
    'olá', 'ola', 'não', 'nao', 'sim', 'muito', 'bem', 'café', 'que', 'como', 'onde',
  ]),
};

const NON_ENGLISH_LATIN_DIACRITIC_RE = /[\u00c0-\u024f¡¿ßœæ]/i;

function tokenizeLatin(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z\u00c0-\u024f'-]+/i)
    .filter(Boolean);
}

function scoreLanguageSignals(
  text: string,
  langKey: string,
): { englishScore: number; targetScore: number } {
  const tokens = tokenizeLatin(text);
  const targetStopwords = TARGET_LATIN_STOPWORDS[langKey];
  let englishScore = 0;
  let targetScore = 0;

  if (NON_ENGLISH_LATIN_DIACRITIC_RE.test(text)) {
    targetScore += 2;
  }

  for (const token of tokens) {
    if (ENGLISH_STOPWORDS.has(token)) {
      englishScore += 1;
    }
    if (targetStopwords?.has(token)) {
      targetScore += 1.25;
    }
  }

  return { englishScore, targetScore };
}

function cleanPhraseEdge(raw: string): string {
  return raw.trim().replace(/^[\s,.;:、。]+|[\s,.;:、。]+$/g, '').trim();
}

export function extractCapturablePhrase(
  segment: PhraseSegment,
  messageText: string,
  learningLanguage: string | null,
): CapturablePhrase | null {
  const langKey = normalizeLanguageKey(learningLanguage);
  if (!langKey) {
    return null;
  }

  const cleanText = cleanPhraseEdge(segment.text);
  const cleanTranslation = cleanPhraseEdge(segment.translation);
  if (!cleanText || !cleanTranslation) {
    return null;
  }

  const normText = normalizePhraseKey(cleanText);
  const normTranslation = normalizePhraseKey(cleanTranslation);
  if (!normText || !normTranslation || normText === normTranslation) {
    return null;
  }

  // Skip pure digits/punctuation
  if (/^\d+$/.test(normText) && /^\d+$/.test(normTranslation)) {
    return null;
  }

  const literal = segment.literal?.trim() || undefined;
  const contextSentence = messageText.trim() || undefined;

  if (langKey === 'english') {
    return {
      phrase: cleanText,
      translation: cleanTranslation,
      literal,
      contextSentence,
    };
  }

  // Non-Latin script languages: deterministic script detection
  const scriptRe = NON_LATIN_SCRIPTS[langKey];
  if (scriptRe) {
    const textHasTarget = scriptRe.test(cleanText);
    const translationHasTarget = scriptRe.test(cleanTranslation);

    if (textHasTarget && !translationHasTarget) {
      return {
        phrase: cleanText,
        translation: cleanTranslation,
        literal,
        contextSentence,
      };
    }
    if (!textHasTarget && translationHasTarget) {
      // Reversed capture: user held an English phrase to learn how to say it in target language
      return {
        phrase: cleanTranslation,
        translation: cleanText,
        literal,
        contextSentence,
      };
    }
    if (textHasTarget && translationHasTarget) {
      return {
        phrase: cleanText,
        translation: cleanTranslation,
        literal,
        contextSentence,
      };
    }
    // Neither side contains the target script (e.g. English-only noise)
    return null;
  }

  // Latin-script target languages: score phrase + surrounding message context
  const textSig = scoreLanguageSignals(cleanText, langKey);
  const msgSig = scoreLanguageSignals(messageText, langKey);
  const transSig = scoreLanguageSignals(cleanTranslation, langKey);

  const combinedTextEnglish = textSig.englishScore + msgSig.englishScore * 0.5;
  const combinedTextTarget = textSig.targetScore + msgSig.targetScore * 0.5;

  const textLooksEnglish = combinedTextEnglish > combinedTextTarget && combinedTextEnglish >= 1;
  const translationLooksTarget = transSig.targetScore > transSig.englishScore;
  const translationLooksEnglish = transSig.englishScore > transSig.targetScore && transSig.englishScore >= 1;

  if (textLooksEnglish && translationLooksTarget) {
    return {
      phrase: cleanTranslation,
      translation: cleanText,
      literal,
      contextSentence,
    };
  }

  if (textLooksEnglish && !translationLooksEnglish) {
    // Message/segment is English and translation is not English -> reversed capture
    return {
      phrase: cleanTranslation,
      translation: cleanText,
      literal,
      contextSentence,
    };
  }

  if (textLooksEnglish && translationLooksEnglish && combinedTextTarget === 0 && transSig.targetScore === 0) {
    // Both sides appear to be English -> skip
    return null;
  }

  return {
    phrase: cleanText,
    translation: cleanTranslation,
    literal,
    contextSentence,
  };
}
