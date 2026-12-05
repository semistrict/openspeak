import { normalizeLanguageKey } from '../config/env';
import type {
  CanDoMilestone,
  CefrLevel,
  ChatState,
  CorrectionStyle,
  ErrorCategory,
  LanguageProficiency,
  RecurringError,
  SubSkillScores,
} from '../types';

export const CEFR_LEVELS: readonly CefrLevel[] = [
  'A0',
  'A1',
  'A2',
  'B1',
  'B2',
  'C1',
  'C2',
] as const;

const CEFR_LOWER_BOUNDARIES: Record<CefrLevel, number> = {
  A0: 0.0,
  A1: 0.5,
  A2: 1.5,
  B1: 2.5,
  B2: 3.5,
  C1: 4.5,
  C2: 5.5,
};

const CEFR_MIDPOINTS: Record<CefrLevel, number> = {
  A0: 0.25,
  A1: 1.0,
  A2: 2.0,
  B1: 3.0,
  B2: 4.0,
  C1: 5.0,
  C2: 5.75,
};

const PROMOTE_DEADBAND = 0.2;
const DEMOTE_DEADBAND = 0.25;
const PROMOTE_MIN_CONFIDENCE = 0.6;
const DEMOTE_MIN_CONFIDENCE = 0.65;
const PROMOTE_MIN_ASSESSED_TURNS = 6;
const MAX_MILESTONES = 30;
const MAX_RECURRING_ERRORS = 12;

export interface MilestoneObservation {
  id: string;
  level: CefrLevel;
  domain: string;
  statement: string;
  evidenceQuote?: string;
}

export interface ErrorObservation {
  id: string;
  pattern: string;
  category: ErrorCategory;
  exampleWrong?: string;
  exampleRight?: string;
  resolved?: boolean;
}

export interface ProficiencyObservation {
  observedSubSkills: SubSkillScores;
  batchEvidenceWeight: number;
  turnsEvaluated: number;
  confidenceHint?: number;
  newMilestones?: MilestoneObservation[];
  errorObservations?: ErrorObservation[];
  tutorNote?: string;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function defaultDisplayName(languageKey: string): string {
  if (!languageKey) {
    return '';
  }
  return languageKey.charAt(0).toUpperCase() + languageKey.slice(1);
}

function truncateWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return words.join(' ');
  }
  return `${words.slice(0, maxWords).join(' ')}…`;
}

export function cefrToIndex(cefr: CefrLevel): number {
  const idx = CEFR_LEVELS.indexOf(cefr);
  return idx >= 0 ? idx : 1;
}

export function indexToCefr(index: number): CefrLevel {
  const clamped = Math.round(clamp(index, 0, CEFR_LEVELS.length - 1));
  return CEFR_LEVELS[clamped] ?? 'A1';
}

export function cefrLowerBoundary(cefr: CefrLevel): number {
  return CEFR_LOWER_BOUNDARIES[cefr];
}

export function cefrToMidpoint(cefr: CefrLevel): number {
  return CEFR_MIDPOINTS[cefr];
}

export function scoreToCefr(numericLevel: number): CefrLevel {
  const score = clamp(numericLevel, 0, 6);
  if (score < 0.5) return 'A0';
  if (score < 1.5) return 'A1';
  if (score < 2.5) return 'A2';
  if (score < 3.5) return 'B1';
  if (score < 4.5) return 'B2';
  if (score < 5.5) return 'C1';
  return 'C2';
}

export function computeCompositeLevel(subSkills: SubSkillScores): number {
  const weighted =
    0.25 * clamp(subSkills.speakingFluency, 0, 6) +
    0.25 * clamp(subSkills.lexicalRange, 0, 6) +
    0.2 * clamp(subSkills.grammarAccuracy, 0, 6) +
    0.15 * clamp(subSkills.listeningComprehension, 0, 6) +
    0.15 * clamp(subSkills.pragmatics, 0, 6);
  return round3(clamp(weighted, 0, 6));
}

export function createEmptyProficiency(
  languageKey: string,
  displayName?: string,
  opts: {
    selfReportedCefr?: CefrLevel | null;
    initialCefr?: CefrLevel;
    now?: number;
  } = {},
): LanguageProficiency {
  const now = opts.now ?? Date.now();
  const normalizedKey = normalizeLanguageKey(languageKey) ?? languageKey.trim().toLowerCase();
  const resolvedDisplay = displayName?.trim() || defaultDisplayName(normalizedKey);
  const seededCefr = opts.selfReportedCefr ?? opts.initialCefr ?? 'A1';
  const numericLevel = cefrToMidpoint(seededCefr);
  const confidence = opts.selfReportedCefr ? 0.25 : 0.1;

  return {
    languageKey: normalizedKey,
    displayName: resolvedDisplay,
    cefr: seededCefr,
    numericLevel,
    confidence,
    subSkills: {
      speakingFluency: numericLevel,
      lexicalRange: numericLevel,
      grammarAccuracy: numericLevel,
      listeningComprehension: numericLevel,
      pragmatics: numericLevel,
    },
    assessedUserTurns: 0,
    totalUserTurns: 0,
    milestones: [],
    recurringErrors: [],
    notes: '',
    selfReportedCefr: opts.selfReportedCefr ?? null,
    lastAssessedAt: null,
    lastPromotedAt: null,
    updatedAt: now,
  };
}

function mergeMilestones(
  existing: CanDoMilestone[],
  incoming: MilestoneObservation[] | undefined,
  now: number,
): CanDoMilestone[] {
  if (!incoming || incoming.length === 0) {
    return existing.slice(0, MAX_MILESTONES);
  }
  const byId = new Map<string, CanDoMilestone>();
  for (const m of existing) {
    byId.set(m.id, m);
  }
  for (const item of incoming) {
    const id = item.id.trim();
    const statement = item.statement.trim();
    if (!id || !statement) {
      continue;
    }
    const prev = byId.get(id);
    byId.set(id, {
      id,
      level: item.level,
      domain: item.domain.trim() || 'general',
      statement,
      achievedAt: prev?.achievedAt ?? now,
      evidenceQuote: item.evidenceQuote?.trim() || prev?.evidenceQuote,
    });
  }
  return Array.from(byId.values())
    .sort((a, b) => {
      const levelDiff = cefrToIndex(b.level) - cefrToIndex(a.level);
      if (levelDiff !== 0) {
        return levelDiff;
      }
      return b.achievedAt - a.achievedAt;
    })
    .slice(0, MAX_MILESTONES);
}

function mergeRecurringErrors(
  existing: RecurringError[],
  incoming: ErrorObservation[] | undefined,
  now: number,
): RecurringError[] {
  if (!incoming || incoming.length === 0) {
    return existing.slice(0, MAX_RECURRING_ERRORS);
  }
  const byId = new Map<string, RecurringError>();
  for (const err of existing) {
    byId.set(err.id, err);
  }
  for (const obs of incoming) {
    const id = obs.id.trim();
    if (!id) {
      continue;
    }
    const prev = byId.get(id);
    if (obs.resolved) {
      if (prev) {
        byId.set(id, {
          ...prev,
          resolvedAt: prev.resolvedAt ?? now,
        });
      }
      continue;
    }
    const pattern = obs.pattern.trim() || prev?.pattern || '';
    if (!pattern) {
      continue;
    }
    byId.set(id, {
      id,
      pattern,
      category: obs.category,
      exampleWrong: obs.exampleWrong?.trim() || prev?.exampleWrong,
      exampleRight: obs.exampleRight?.trim() || prev?.exampleRight,
      count: (prev?.count ?? 0) + 1,
      lastSeenAt: now,
      resolvedAt: null,
    });
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      const aResolved = a.resolvedAt != null ? 1 : 0;
      const bResolved = b.resolvedAt != null ? 1 : 0;
      if (aResolved !== bResolved) {
        return aResolved - bResolved;
      }
      if (aResolved === 0 && b.count !== a.count) {
        return b.count - a.count;
      }
      return b.lastSeenAt - a.lastSeenAt;
    })
    .slice(0, MAX_RECURRING_ERRORS);
}

export function applyProficiencyObservation(
  prev: LanguageProficiency,
  obs: ProficiencyObservation,
  now = Date.now(),
): LanguageProficiency {
  const weight = clamp(obs.batchEvidenceWeight, 0.1, 1.0);
  const turnsDelta = Math.max(0, Math.round(obs.turnsEvaluated));
  const nextAssessedTurns = prev.assessedUserTurns + turnsDelta;

  const clampedObserved: SubSkillScores = {
    speakingFluency: clamp(obs.observedSubSkills.speakingFluency, 0, 6),
    lexicalRange: clamp(obs.observedSubSkills.lexicalRange, 0, 6),
    grammarAccuracy: clamp(obs.observedSubSkills.grammarAccuracy, 0, 6),
    listeningComprehension: clamp(obs.observedSubSkills.listeningComprehension, 0, 6),
    pragmatics: clamp(obs.observedSubSkills.pragmatics, 0, 6),
  };

  const isColdStartDirectCalibration =
    prev.assessedUserTurns === 0 && !prev.selfReportedCefr && weight >= 0.5;

  const alpha = isColdStartDirectCalibration
    ? 1.0
    : prev.assessedUserTurns < 8
      ? clamp(0.35 * weight, 0.1, 0.45)
      : clamp(0.18 * weight, 0.05, 0.25);

  const blend = (prior: number, observed: number): number =>
    round3(clamp(prior + alpha * (observed - prior), 0, 6));

  const nextSubSkills: SubSkillScores = {
    speakingFluency: blend(prev.subSkills.speakingFluency, clampedObserved.speakingFluency),
    lexicalRange: blend(prev.subSkills.lexicalRange, clampedObserved.lexicalRange),
    grammarAccuracy: blend(prev.subSkills.grammarAccuracy, clampedObserved.grammarAccuracy),
    listeningComprehension: blend(
      prev.subSkills.listeningComprehension,
      clampedObserved.listeningComprehension,
    ),
    pragmatics: blend(prev.subSkills.pragmatics, clampedObserved.pragmatics),
  };

  const nextNumericLevel = computeCompositeLevel(nextSubSkills);
  const observedComposite = computeCompositeLevel(clampedObserved);

  const sampleConfidence = clamp(
    obs.confidenceHint ?? 0.35 + 0.55 * weight,
    0.1,
    0.98,
  );
  const turnSaturation = Math.min(1, nextAssessedTurns / PROMOTE_MIN_ASSESSED_TURNS);
  const consistencyPenalty =
    prev.assessedUserTurns > 0 && Math.abs(observedComposite - prev.numericLevel) > 1.5
      ? 0.85
      : 1.0;
  const targetConfidence = clamp(
    sampleConfidence * (0.55 + 0.45 * turnSaturation) * consistencyPenalty,
    0.1,
    0.98,
  );
  const confAlpha =
    prev.assessedUserTurns === 0 ? 0.65 : clamp(0.35 * weight, 0.12, 0.45);
  const nextConfidence = round3(
    clamp(prev.confidence + confAlpha * (targetConfidence - prev.confidence), 0.1, 0.98),
  );

  const prevIdx = cefrToIndex(prev.cefr);
  let nextCefr: CefrLevel = prev.cefr;

  if (isColdStartDirectCalibration) {
    nextCefr = scoreToCefr(nextNumericLevel);
  } else {
    const canPromote =
      prevIdx < CEFR_LEVELS.length - 1 &&
      nextNumericLevel >= cefrLowerBoundary(indexToCefr(prevIdx + 1)) + PROMOTE_DEADBAND &&
      nextConfidence >= PROMOTE_MIN_CONFIDENCE &&
      nextAssessedTurns >= PROMOTE_MIN_ASSESSED_TURNS;

    const canDemote =
      !canPromote &&
      prevIdx > 0 &&
      nextNumericLevel <= cefrLowerBoundary(prev.cefr) - DEMOTE_DEADBAND &&
      nextConfidence >= DEMOTE_MIN_CONFIDENCE;

    if (canPromote) {
      nextCefr = indexToCefr(prevIdx + 1);
    } else if (canDemote) {
      nextCefr = indexToCefr(prevIdx - 1);
    }
  }

  const promoted = cefrToIndex(nextCefr) > prevIdx;
  const nextNotes = obs.tutorNote?.trim()
    ? truncateWords(obs.tutorNote, 60)
    : prev.notes;

  return {
    ...prev,
    cefr: nextCefr,
    numericLevel: nextNumericLevel,
    confidence: nextConfidence,
    subSkills: nextSubSkills,
    assessedUserTurns: nextAssessedTurns,
    totalUserTurns: Math.max(prev.totalUserTurns, nextAssessedTurns),
    milestones: mergeMilestones(prev.milestones, obs.newMilestones, now),
    recurringErrors: mergeRecurringErrors(prev.recurringErrors, obs.errorObservations, now),
    notes: nextNotes,
    lastAssessedAt: now,
    lastPromotedAt: promoted ? now : prev.lastPromotedAt,
    updatedAt: now,
  };
}

export function getCefrVadSilenceMs(cefr: CefrLevel): number {
  switch (cefr) {
    case 'A0':
    case 'A1':
      return 1400;
    case 'A2':
      return 1150;
    case 'B1':
      return 900;
    case 'B2':
      return 750;
    case 'C1':
    case 'C2':
      return 650;
  }
}

export function getCefrVadEagerness(cefr: CefrLevel): 'low' | 'medium' | 'high' {
  switch (cefr) {
    case 'A0':
    case 'A1':
    case 'A2':
      return 'low';
    case 'B1':
    case 'B2':
      return 'medium';
    case 'C1':
    case 'C2':
      return 'high';
  }
}

export function getCefrTtsSpeed(cefr: CefrLevel): number {
  switch (cefr) {
    case 'A0':
    case 'A1':
      return 0.85;
    case 'A2':
      return 0.92;
    case 'B1':
      return 0.97;
    case 'B2':
    case 'C1':
    case 'C2':
      return 1.0;
  }
}

export function nextTargetCefr(cefr: CefrLevel): CefrLevel {
  const idx = cefrToIndex(cefr);
  return idx < CEFR_LEVELS.length - 1 ? indexToCefr(idx + 1) : 'C2';
}

export function getCefrPedagogyDirective(cefr: CefrLevel): string {
  switch (cefr) {
    case 'A0':
      return 'MAX 1-2 ultra-short concrete sentences (<=12 words), slow/clear native accent with pauses; use cognates and SceneStage items (interact_scene_item); end with an easy "A or B?" choice. Split-Channel Immersion: stay 100% in target-language audio while on-screen visuals & press-and-hold translations scaffold meaning.';
    case 'A1':
      return 'MAX 1-2 short concrete sentences (<=15 words), slow/clear native accent with pauses; stick to basic present-tense chunks and end with a forced-choice ("A or B?") or 1-5 word prompt. Split-Channel Immersion: keep audio 100% target-language — rely on SceneStage & press-and-hold translations on screen.';
    case 'A2':
      return 'MAX 2 short sentences (<=25 words), slightly slower than native pace with clear word boundaries; everyday vocab, simple past/future, and a simple open question (who/what/where) instead of yes/no.';
    case 'B1':
      return 'MAX 2-3 natural sentences (<=40 words) at everyday speed; push output with open why/how questions and comparisons (avoid yes/no); occasionally call back to earlier phrases for delayed retrieval.';
    case 'B2':
      return 'MAX 2-3 rich sentences (<=50 words) at full native speed with authentic collocations and discourse markers; challenge with hypotheticals, gentle counterpoints, and idiomatic upgrades.';
    case 'C1':
      return 'MAX 2-4 concise sentences (<=65 words) as an articulate native peer at full speed with idioms and register awareness; focus on precision, collocations, and pragmatic nuance.';
    case 'C2':
      return 'MAX 2-4 crisp sentences at effortless native peer speed across abstract and cultural topics; engage as an equal and only refine subtle register, rhetoric, or idiomatic nuance.';
  }
}

export function getCorrectionStyleDirective(
  style: CorrectionStyle,
  cefr?: CefrLevel,
): string {
  switch (style) {
    case 'gentle_recast': {
      const promptHint =
        cefr && cefrToIndex(cefr) >= cefrToIndex('B1')
          ? ' Occasionally use a warm prompt for known recurring patterns.'
          : '';
      return `Meaning first with warmth; correct <=1 error per 2-3 turns via a short partial recast woven naturally into your reply — never lecture.${promptHint}`;
    }
    case 'explicit_brief':
      return 'Meaning first, then target <=1 high-value error per turn with a quick self-repair prompt or 1 concise (<12-word) target-language contrast, then hand the floor back.';
    case 'flow_first':
      return 'Prioritize flow and confidence; ignore minor slips and only recast when an error blocks comprehension.';
  }
}

export function getActiveProficiency(chat: ChatState): LanguageProficiency | null {
  const key = normalizeLanguageKey(chat.learningLanguage);
  if (!key || !chat.proficiencyByLanguage) {
    return null;
  }
  return chat.proficiencyByLanguage[key] ?? null;
}
