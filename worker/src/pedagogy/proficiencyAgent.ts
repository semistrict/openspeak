import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	defineExtension,
	defineTool,
	section,
	type Conversation,
	type ConversationId,
	type Extension,
	type Harness,
	type Wake,
} from "@earendil-works/pi-durable";
import type {
	CanDoMilestone,
	CefrLevel,
	ErrorCategory,
	LanguageProficiency,
	RecurringError,
	SubSkillScores,
} from "../types.ts";
import {
	bumpPedagogyVersion,
	defaultLanguageDisplayName,
	getLearnerProfile,
	getMetaValue,
	getPedagogyVersion,
	getProficiency,
	getProficiencyRow,
	normalizeLanguageKey,
	recordProficiencyHistory,
	setMetaValue,
	upsertProficiency,
} from "./schema.ts";
import {
	captureLexicalItem,
	listLexicalItems,
	recordLexicalReviewInDb,
} from "./srsStore.ts";

export const PROFICIENCY_EXTENSION_NAME = "openspeak.proficiency";
export const COMMIT_PROFICIENCY_TOOL_NAME = "commit_proficiency_assessment";
export const ASSESSOR_RESET_EVERY_N_RUNS = 5;
export const MIN_ASSESSMENT_SIGNAL_CHARS = 20;
export const COLD_START_ASSESS_TURNS = 3;
export const DEFAULT_ASSESS_EVERY_N_TURNS = 6;

export const CEFR_LEVELS: readonly CefrLevel[] = [
	"A0",
	"A1",
	"A2",
	"B1",
	"B2",
	"C1",
	"C2",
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

const VALID_CEFR_SET = new Set<CefrLevel>(CEFR_LEVELS);
const VALID_ERROR_CATEGORIES = new Set<ErrorCategory>([
	"grammar",
	"vocab",
	"pronunciation",
	"pragmatics",
	"register",
]);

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

export interface ProficiencyCommitEvent {
	languageKey: string;
	proficiency: LanguageProficiency;
	pedagogyVersion: number;
	assessmentCount: number;
	producedLexicalIds: string[];
}

export interface ProficiencyExtensionDeps {
	sql: SqlStorage;
	onCommitted?: (event: ProficiencyCommitEvent) => void;
	now?: () => number;
}

export interface RecordUserTurnParams {
	sql: SqlStorage;
	harness: Harness;
	assessorConv: Conversation;
	languageKey: string | null | undefined;
	displayName?: string;
	assessEveryNTurns?: number;
	hasApiKey: boolean;
	armAlarm?: (wake: Wake) => Promise<void>;
	now?: number;
}

export interface RecordUserTurnResult {
	recorded: boolean;
	enqueued: boolean;
	reason:
		| "no_language"
		| "below_threshold"
		| "no_api_key"
		| "insufficient_signal"
		| "enqueued";
	totalUserTurns?: number;
	turnsSinceAssessment?: number;
	threshold?: number;
}

export interface RunAssessmentNowParams {
	sql: SqlStorage;
	harness: Harness;
	assessorConv: Conversation;
	languageKey: string | null | undefined;
	displayName?: string;
	hasApiKey: boolean;
	armAlarm?: (wake: Wake) => Promise<void>;
	waitForCompletion?: boolean;
	minChars?: number;
	now?: number;
}

export interface RunAssessmentNowResult {
	queued: boolean;
	completed: boolean;
	reason: "no_language" | "no_api_key" | "insufficient_signal" | "queued" | "completed";
	proficiency: LanguageProficiency | null;
	pedagogyVersion: number;
}

interface MessageRow extends Record<string, SqlStorageValue> {
	id: string;
	role: string;
	text: string;
	timestamp: number;
}

interface LexicalGapInput {
	phrase: string;
	translation: string;
	literal?: string;
	contextSentence?: string;
}

interface CommitAssessmentArgs {
	languageKey: string;
	turnsEvaluated?: number;
	observedSubSkills: SubSkillScores;
	batchEvidenceWeight: number;
	confidenceHint?: number;
	newMilestones: MilestoneObservation[];
	errorObservations: ErrorObservation[];
	producedLexicalIds: string[];
	newLexicalGaps?: LexicalGapInput[];
	tutorNote: string;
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

function truncateWords(text: string, maxWords: number): string {
	const words = text.trim().split(/\s+/).filter(Boolean);
	if (words.length <= maxWords) {
		return words.join(" ");
	}
	return `${words.slice(0, maxWords).join(" ")}…`;
}

export function cefrToIndex(cefr: CefrLevel): number {
	const idx = CEFR_LEVELS.indexOf(cefr);
	return idx >= 0 ? idx : 1;
}

export function indexToCefr(index: number): CefrLevel {
	const clamped = Math.round(clamp(index, 0, CEFR_LEVELS.length - 1));
	return CEFR_LEVELS[clamped] ?? "A1";
}

export function cefrLowerBoundary(cefr: CefrLevel): number {
	return CEFR_LOWER_BOUNDARIES[cefr];
}

export function cefrToMidpoint(cefr: CefrLevel): number {
	return CEFR_MIDPOINTS[cefr];
}

export function scoreToCefr(numericLevel: number): CefrLevel {
	const score = clamp(numericLevel, 0, 6);
	if (score < 0.5) return "A0";
	if (score < 1.5) return "A1";
	if (score < 2.5) return "A2";
	if (score < 3.5) return "B1";
	if (score < 4.5) return "B2";
	if (score < 5.5) return "C1";
	return "C2";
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
	const resolvedDisplay = displayName?.trim() || defaultLanguageDisplayName(normalizedKey);
	const seededCefr = opts.selfReportedCefr ?? opts.initialCefr ?? "A1";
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
		notes: "",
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
			level: VALID_CEFR_SET.has(item.level) ? item.level : "A1",
			domain: item.domain.trim() || "general",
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
		const pattern = obs.pattern.trim() || prev?.pattern || "";
		if (!pattern) {
			continue;
		}
		byId.set(id, {
			id,
			pattern,
			category: VALID_ERROR_CATEGORIES.has(obs.category) ? obs.category : "grammar",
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

	const sampleConfidence = clamp(obs.confidenceHint ?? 0.35 + 0.55 * weight, 0.1, 0.98);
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
	const nextNotes = obs.tutorNote?.trim() ? truncateWords(obs.tutorNote, 60) : prev.notes;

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

export const COMMIT_PROFICIENCY_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	required: [
		"languageKey",
		"observedSubSkills",
		"batchEvidenceWeight",
		"newMilestones",
		"errorObservations",
		"producedLexicalIds",
		"tutorNote",
	],
	properties: {
		languageKey: {
			type: "string",
			description: "Canonical lowercase target language key (e.g. 'japanese', 'spanish').",
		},
		turnsEvaluated: {
			type: "integer",
			minimum: 1,
			description: "Count of learner turns evaluated in this batch.",
		},
		observedSubSkills: {
			type: "object",
			additionalProperties: false,
			required: [
				"speakingFluency",
				"lexicalRange",
				"grammarAccuracy",
				"listeningComprehension",
				"pragmatics",
			],
			properties: {
				speakingFluency: { type: "number", minimum: 0, maximum: 6 },
				lexicalRange: { type: "number", minimum: 0, maximum: 6 },
				grammarAccuracy: { type: "number", minimum: 0, maximum: 6 },
				listeningComprehension: { type: "number", minimum: 0, maximum: 6 },
				pragmatics: { type: "number", minimum: 0, maximum: 6 },
			},
		},
		batchEvidenceWeight: {
			type: "number",
			minimum: 0.1,
			maximum: 1.0,
			description: "Signal strength 0.1..1.0 based on learner target-language output richness.",
		},
		confidenceHint: {
			type: "number",
			minimum: 0.1,
			maximum: 0.98,
			description: "Optional confidence estimate for this batch.",
		},
		newMilestones: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "level", "domain", "statement"],
				properties: {
					id: { type: "string" },
					level: { type: "string", enum: ["A0", "A1", "A2", "B1", "B2", "C1", "C2"] },
					domain: { type: "string" },
					statement: { type: "string" },
					evidenceQuote: { type: "string" },
				},
			},
		},
		errorObservations: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "pattern", "category"],
				properties: {
					id: { type: "string" },
					pattern: { type: "string" },
					category: {
						type: "string",
						enum: ["grammar", "vocab", "pronunciation", "pragmatics", "register"],
					},
					exampleWrong: { type: "string" },
					exampleRight: { type: "string" },
					resolved: { type: "boolean" },
				},
			},
		},
		producedLexicalIds: {
			type: "array",
			items: { type: "string" },
			description:
				"IDs from activeLexicalItems that the learner produced spontaneously (including inflected/conjugated forms).",
		},
		newLexicalGaps: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["phrase", "translation"],
				properties: {
					phrase: { type: "string" },
					translation: { type: "string" },
					literal: { type: "string" },
					contextSentence: { type: "string" },
				},
			},
		},
		tutorNote: {
			type: "string",
			description: "Concise <=60-word calibration note for the realtime voice tutor.",
		},
	},
} as const;

function parseCommitArgs(raw: unknown): CommitAssessmentArgs | null {
	if (!raw || typeof raw !== "object") {
		return null;
	}
	const obj = raw as Record<string, unknown>;
	if (typeof obj.languageKey !== "string" || !obj.observedSubSkills || typeof obj.observedSubSkills !== "object") {
		return null;
	}
	const sub = obj.observedSubSkills as Record<string, unknown>;
	const observedSubSkills: SubSkillScores = {
		speakingFluency: Number(sub.speakingFluency),
		lexicalRange: Number(sub.lexicalRange),
		grammarAccuracy: Number(sub.grammarAccuracy),
		listeningComprehension: Number(sub.listeningComprehension),
		pragmatics: Number(sub.pragmatics),
	};
	if (
		!Number.isFinite(observedSubSkills.speakingFluency) ||
		!Number.isFinite(observedSubSkills.lexicalRange) ||
		!Number.isFinite(observedSubSkills.grammarAccuracy) ||
		!Number.isFinite(observedSubSkills.listeningComprehension) ||
		!Number.isFinite(observedSubSkills.pragmatics)
	) {
		return null;
	}

	const batchEvidenceWeight = Number(obj.batchEvidenceWeight);
	if (!Number.isFinite(batchEvidenceWeight)) {
		return null;
	}

	const asString = (value: unknown, fallback = ""): string =>
		typeof value === "string" ? value : fallback;

	const newMilestones: MilestoneObservation[] = Array.isArray(obj.newMilestones)
		? obj.newMilestones
				.filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
				.map((m) => ({
					id: asString(m.id),
					level: VALID_CEFR_SET.has(m.level as CefrLevel) ? (m.level as CefrLevel) : "A1",
					domain: asString(m.domain, "general"),
					statement: asString(m.statement),
					evidenceQuote: typeof m.evidenceQuote === "string" ? m.evidenceQuote : undefined,
				}))
		: [];

	const errorObservations: ErrorObservation[] = Array.isArray(obj.errorObservations)
		? obj.errorObservations
				.filter((e): e is Record<string, unknown> => Boolean(e && typeof e === "object"))
				.map((e) => ({
					id: asString(e.id),
					pattern: asString(e.pattern),
					category: VALID_ERROR_CATEGORIES.has(e.category as ErrorCategory)
						? (e.category as ErrorCategory)
						: "grammar",
					exampleWrong: typeof e.exampleWrong === "string" ? e.exampleWrong : undefined,
					exampleRight: typeof e.exampleRight === "string" ? e.exampleRight : undefined,
					resolved: typeof e.resolved === "boolean" ? e.resolved : undefined,
				}))
		: [];

	const producedLexicalIds = Array.isArray(obj.producedLexicalIds)
		? obj.producedLexicalIds.filter(
				(id): id is string => typeof id === "string" && id.trim().length > 0,
			)
		: [];

	const newLexicalGaps = Array.isArray(obj.newLexicalGaps)
		? obj.newLexicalGaps
				.filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
				.map((g) => ({
					phrase: asString(g.phrase).trim(),
					translation: asString(g.translation).trim(),
					literal: typeof g.literal === "string" ? g.literal.trim() : undefined,
					contextSentence:
						typeof g.contextSentence === "string" ? g.contextSentence.trim() : undefined,
				}))
				.filter((g) => g.phrase.length > 0 && g.translation.length > 0)
				.slice(0, 3)
		: undefined;

	return {
		languageKey: obj.languageKey,
		turnsEvaluated:
			typeof obj.turnsEvaluated === "number" && Number.isFinite(obj.turnsEvaluated)
				? Math.max(1, Math.round(obj.turnsEvaluated))
				: undefined,
		observedSubSkills,
		batchEvidenceWeight,
		confidenceHint:
			typeof obj.confidenceHint === "number" && Number.isFinite(obj.confidenceHint)
				? obj.confidenceHint
				: undefined,
		newMilestones,
		errorObservations,
		producedLexicalIds,
		newLexicalGaps,
		tutorNote: typeof obj.tutorNote === "string" ? obj.tutorNote : "",
	};
}

export function buildAssessorSystemInstructions(): string {
	return [
		"You are OpenSpeak's CEFR Proficiency Assessor.",
		"Evaluate ONLY the learner's target-language production in the provided conversation batch against CEFR bands (0.0-6.0: A0<0.5, A1:0.5-1.5, A2:1.5-2.5, B1:2.5-3.5, B2:3.5-4.5, C1:4.5-5.5, C2:5.5-6.0).",
		"Score speakingFluency, lexicalRange, grammarAccuracy, listeningComprehension, and pragmatics conservatively based on demonstrated evidence.",
		"Also inspect activeLexicalItems in <current_proficiency> and include the exact IDs of any items the learner spontaneously produced (including conjugated or inflected forms) in producedLexicalIds.",
		"Record concrete Can-Do milestones achieved, recurring error patterns (or mark previously tracked errors resolved if consistently absent), and a <=60-word tutorNote.",
		"You MUST finish every assessment in one step by calling commit_proficiency_assessment.",
	].join(" ");
}

function renderCurrentProficiencySection(sql: SqlStorage): string | undefined {
	const langKey =
		normalizeLanguageKey(getMetaValue(sql, "pending_assess_language_key")) ??
		normalizeLanguageKey(getMetaValue(sql, "learning_language"));
	if (!langKey) {
		return undefined;
	}

	const prof = getProficiency(sql, langKey);
	const profile = getLearnerProfile(sql);
	const activeLexical = listLexicalItems(sql, langKey, 20)
		.filter((item) => item.state !== "mastered")
		.slice(0, 8)
		.map((item) => ({
			id: item.id,
			phrase: item.phrase,
			translation: item.translation,
			state: item.state,
		}));

	const snapshot = {
		languageKey: langKey,
		nativeLanguage: profile.nativeLanguage,
		learnerGoal: profile.goalsByLanguage[langKey] ?? null,
		currentProficiency: prof
			? {
					cefr: prof.cefr,
					numericLevel: prof.numericLevel,
					confidence: prof.confidence,
					subSkills: prof.subSkills,
					assessedUserTurns: prof.assessedUserTurns,
					selfReportedCefr: prof.selfReportedCefr ?? null,
					milestones: prof.milestones.slice(0, 10),
					recurringErrors: prof.recurringErrors.slice(0, 8),
					notes: prof.notes,
				}
			: null,
		activeLexicalItems: activeLexical,
	};

	return JSON.stringify(snapshot);
}

export function createProficiencyExtension(deps: ProficiencyExtensionDeps): Extension {
	const nowFn = deps.now ?? (() => Date.now());

	const currentProficiencySection = section("current_proficiency", (input) => {
		const hasCommitTool = input.agent.tools.some(
			(tool) => tool.name === COMMIT_PROFICIENCY_TOOL_NAME,
		);
		if (!hasCommitTool) {
			return undefined;
		}
		return renderCurrentProficiencySection(deps.sql);
	});

	const commitProficiencyTool = defineTool({
		name: COMMIT_PROFICIENCY_TOOL_NAME,
		description:
			"Commit a calibrated CEFR proficiency assessment, milestone updates, recurring error tracking, and stealth SRS lexical production credits.",
		replay: "safe",
		parameters: COMMIT_PROFICIENCY_PARAMETERS,
		async execute(rawArgs) {
			const args = parseCommitArgs(rawArgs);
			if (!args) {
				return {
					output: [{ type: "text", text: "Invalid assessment arguments." }],
					isError: true,
					control: { terminate: true },
				};
			}

			const langKey =
				normalizeLanguageKey(args.languageKey) ??
				normalizeLanguageKey(getMetaValue(deps.sql, "pending_assess_language_key")) ??
				normalizeLanguageKey(getMetaValue(deps.sql, "learning_language"));

			if (!langKey) {
				return {
					output: [{ type: "text", text: "Missing valid languageKey." }],
					isError: true,
					control: { terminate: true },
				};
			}

			const now = nowFn();
			const existingRow = getProficiencyRow(deps.sql, langKey);
			const pendingDisplay = getMetaValue(deps.sql, "pending_assess_display_name") ?? undefined;
			const prev =
				existingRow ??
				createEmptyProficiency(langKey, pendingDisplay, {
					now,
				});

			const pendingTurnsRaw = Number.parseInt(
				getMetaValue(deps.sql, "pending_assess_turns") ?? "",
				10,
			);
			const turnsEvaluated =
				args.turnsEvaluated ??
				(Number.isFinite(pendingTurnsRaw) && pendingTurnsRaw > 0 ? pendingTurnsRaw : 1);

			const next = applyProficiencyObservation(
				prev,
				{
					observedSubSkills: args.observedSubSkills,
					batchEvidenceWeight: args.batchEvidenceWeight,
					turnsEvaluated,
					confidenceHint: args.confidenceHint,
					newMilestones: args.newMilestones,
					errorObservations: args.errorObservations,
					tutorNote: args.tutorNote,
				},
				now,
			);

			const pendingLatestTs = Number(getMetaValue(deps.sql, "pending_assess_latest_ts") ?? "0");
			const lastAssessedMessageTs = Math.max(
				existingRow?.lastAssessedMessageTs ?? 0,
				Number.isFinite(pendingLatestTs) ? pendingLatestTs : 0,
			);

			const saved = upsertProficiency(deps.sql, next, {
				turnsSinceAssessment: 0,
				lastAssessedMessageTs,
			});
			recordProficiencyHistory(deps.sql, saved, turnsEvaluated, now);

			const creditedIds: string[] = [];
			for (const lexId of args.producedLexicalIds) {
				const updated = recordLexicalReviewInDb(deps.sql, lexId, "good", {
					wasProducedByUser: true,
					now,
					bumpVersion: false,
				});
				if (updated) {
					creditedIds.push(updated.id);
				}
			}

			if (args.newLexicalGaps && args.newLexicalGaps.length > 0) {
				for (const gap of args.newLexicalGaps) {
					try {
						captureLexicalItem(deps.sql, {
							languageKey: langKey,
							phrase: gap.phrase,
							translation: gap.translation,
							literal: gap.literal,
							contextSentence: gap.contextSentence,
							source: "assessor_gap",
							now,
						});
					} catch {
						// Ignore malformed gap entries
					}
				}
			}

			const prevCount = Number.parseInt(getMetaValue(deps.sql, "assessor_run_count") ?? "0", 10);
			const assessmentCount = (Number.isFinite(prevCount) ? prevCount : 0) + 1;
			setMetaValue(deps.sql, "assessor_run_count", String(assessmentCount));

			const pedagogyVersion = bumpPedagogyVersion(deps.sql);

			deps.onCommitted?.({
				languageKey: langKey,
				proficiency: saved,
				pedagogyVersion,
				assessmentCount,
				producedLexicalIds: creditedIds,
			});

			return {
				output: [{ type: "text", text: "Assessment committed." }],
				details: {
					languageKey: langKey,
					cefr: saved.cefr,
					numericLevel: saved.numericLevel,
					confidence: saved.confidence,
					pedagogyVersion,
					assessmentCount,
					producedLexicalIds: creditedIds,
				},
				control: { terminate: true },
			};
		},
	});

	return defineExtension({
		name: PROFICIENCY_EXTENSION_NAME,
		tools: [commitProficiencyTool],
		sections: [currentProficiencySection],
	});
}

export async function ensureAssessorConversation(
	harness: Harness,
	sql: SqlStorage,
	modelId: string,
	options?: { provider?: string; extension?: Extension },
): Promise<Conversation> {
	const savedIdRaw = getMetaValue(sql, "assessor_conversation_id");
	if (savedIdRaw) {
		const parsedId = Number(savedIdRaw);
		if (Number.isFinite(parsedId)) {
			const existing = await harness.conversation(
				parsedId as ConversationId,
				BACKGROUND_CONTEXT,
			);
			if (existing) {
				return existing;
			}
		}
	}

	const created = await harness.createConversation(
		{
			ownership: { kind: "ownerless" },
			agent: {
				model: { provider: options?.provider ?? "openai", modelId },
				extensions: options?.extension ? [options.extension] : undefined,
				instructions: buildAssessorSystemInstructions(),
				maxTurns: 2,
			},
		},
		BACKGROUND_CONTEXT,
	);
	setMetaValue(sql, "assessor_conversation_id", String(created.id));
	return created;
}

export async function maybeResetAssessorConversation(
	sql: SqlStorage,
	assessorConv: Conversation,
): Promise<boolean> {
	const runCount = Number.parseInt(getMetaValue(sql, "assessor_run_count") ?? "0", 10);
	const lastResetCount = Number.parseInt(
		getMetaValue(sql, "assessor_last_reset_count") ?? "0",
		10,
	);
	if (
		!Number.isFinite(runCount) ||
		runCount < ASSESSOR_RESET_EVERY_N_RUNS ||
		runCount < (Number.isFinite(lastResetCount) ? lastResetCount : 0) + ASSESSOR_RESET_EVERY_N_RUNS
	) {
		return false;
	}
	await assessorConv.reset(undefined, BACKGROUND_CONTEXT);
	setMetaValue(sql, "assessor_last_reset_count", String(runCount));
	return true;
}

function queryRecentTurnsForAssessment(
	sql: SqlStorage,
	languageKey: string,
	sinceTs: number,
	limit = 14,
): MessageRow[] {
	const rows = sql
		.exec<MessageRow>(
			`SELECT id, role, text, timestamp
			 FROM openspeak_messages
			 WHERE language_key = ?
			   AND role IN ('user', 'assistant')
			   AND timestamp > ?
			 ORDER BY timestamp DESC
			 LIMIT ?`,
			languageKey,
			sinceTs,
			limit,
		)
		.toArray();
	return rows.reverse();
}

function countNonWhitespaceUserChars(turns: MessageRow[]): {
	userTurnCount: number;
	nonWhitespaceChars: number;
	latestTimestamp: number;
} {
	let userTurnCount = 0;
	let nonWhitespaceChars = 0;
	let latestTimestamp = 0;
	for (const row of turns) {
		if (row.timestamp > latestTimestamp) {
			latestTimestamp = row.timestamp;
		}
		if (row.role === "user") {
			userTurnCount += 1;
			nonWhitespaceChars += row.text.replace(/\s+/g, "").length;
		}
	}
	return { userTurnCount, nonWhitespaceChars, latestTimestamp };
}

function formatAssessmentBatchPrompt(
	languageKey: string,
	displayName: string,
	turns: MessageRow[],
	userTurnCount: number,
): string {
	const lines = turns.map((turn) => {
		const speaker = turn.role === "user" ? "Learner" : "Tutor";
		return `[${speaker}] ${turn.text.trim()}`;
	});
	return [
		`Assess the learner's ${displayName} (languageKey: "${languageKey}") proficiency from the following ${userTurnCount} learner turn(s) in context.`,
		"Call commit_proficiency_assessment once with your calibrated scores, milestones, recurring error observations, any producedLexicalIds, and concise tutorNote.",
		"",
		...lines,
	].join("\n");
}

export async function recordUserTurnAndMaybeAssess(
	params: RecordUserTurnParams,
): Promise<RecordUserTurnResult> {
	const { sql, harness, assessorConv, hasApiKey, armAlarm } = params;
	const now = params.now ?? Date.now();
	const langKey = normalizeLanguageKey(params.languageKey);
	if (!langKey) {
		return { recorded: false, enqueued: false, reason: "no_language" };
	}

	const displayName = params.displayName?.trim() || defaultLanguageDisplayName(langKey);
	const existing = getProficiencyRow(sql, langKey);

	let assessedUserTurns = 0;
	let totalUserTurns = 1;
	let turnsSinceAssessment = 1;
	let lastAssessedMessageTs = 0;

	if (!existing) {
		const empty = createEmptyProficiency(langKey, displayName, { now });
		empty.totalUserTurns = 1;
		upsertProficiency(sql, empty, {
			turnsSinceAssessment: 1,
			lastAssessedMessageTs: 0,
		});
	} else {
		assessedUserTurns = existing.assessedUserTurns;
		totalUserTurns = existing.totalUserTurns + 1;
		turnsSinceAssessment = existing.turnsSinceAssessment + 1;
		lastAssessedMessageTs = existing.lastAssessedMessageTs;
		sql.exec(
			`UPDATE openspeak_proficiency
			 SET total_user_turns = ?,
				 turns_since_assessment = ?,
				 updated_at = ?
			 WHERE language_key = ?`,
			totalUserTurns,
			turnsSinceAssessment,
			now,
			langKey,
		);
	}

	const steadyState = Math.max(
		1,
		Math.round(params.assessEveryNTurns ?? DEFAULT_ASSESS_EVERY_N_TURNS),
	);
	const threshold = assessedUserTurns === 0 ? COLD_START_ASSESS_TURNS : steadyState;

	if (turnsSinceAssessment < threshold) {
		return {
			recorded: true,
			enqueued: false,
			reason: "below_threshold",
			totalUserTurns,
			turnsSinceAssessment,
			threshold,
		};
	}

	if (!hasApiKey) {
		return {
			recorded: true,
			enqueued: false,
			reason: "no_api_key",
			totalUserTurns,
			turnsSinceAssessment,
			threshold,
		};
	}

	const turns = queryRecentTurnsForAssessment(sql, langKey, lastAssessedMessageTs, 14);
	const { userTurnCount, nonWhitespaceChars, latestTimestamp } =
		countNonWhitespaceUserChars(turns);

	if (userTurnCount === 0 || nonWhitespaceChars < MIN_ASSESSMENT_SIGNAL_CHARS) {
		return {
			recorded: true,
			enqueued: false,
			reason: "insufficient_signal",
			totalUserTurns,
			turnsSinceAssessment,
			threshold,
		};
	}

	// Optimistically reset turns_since_assessment to avoid duplicate enqueues while running
	sql.exec(
		"UPDATE openspeak_proficiency SET turns_since_assessment = 0, updated_at = ? WHERE language_key = ?",
		now,
		langKey,
	);
	setMetaValue(sql, "pending_assess_language_key", langKey);
	setMetaValue(sql, "pending_assess_display_name", displayName);
	setMetaValue(sql, "pending_assess_turns", String(userTurnCount));
	setMetaValue(sql, "pending_assess_latest_ts", String(latestTimestamp));

	await maybeResetAssessorConversation(sql, assessorConv);

	if (armAlarm) {
		await armAlarm({ ...harness.wake(), active: true });
	}

	const content = formatAssessmentBatchPrompt(langKey, displayName, turns, userTurnCount);
	// Admit durably without awaiting submission.wait() on the HTTP hot path
	await assessorConv.submit(
		{
			type: "input",
			whenBusy: "followUp",
			content,
		},
		BACKGROUND_CONTEXT,
	);

	return {
		recorded: true,
		enqueued: true,
		reason: "enqueued",
		totalUserTurns,
		turnsSinceAssessment: 0,
		threshold,
	};
}

export async function runAssessmentNow(
	params: RunAssessmentNowParams,
): Promise<RunAssessmentNowResult> {
	const { sql, harness, assessorConv, hasApiKey, armAlarm } = params;
	const now = params.now ?? Date.now();
	const langKey =
		normalizeLanguageKey(params.languageKey) ??
		normalizeLanguageKey(getMetaValue(sql, "learning_language"));

	if (!langKey) {
		return {
			queued: false,
			completed: false,
			reason: "no_language",
			proficiency: null,
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	if (!hasApiKey) {
		return {
			queued: false,
			completed: false,
			reason: "no_api_key",
			proficiency: getProficiency(sql, langKey),
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	const existing = getProficiencyRow(sql, langKey);
	const displayName =
		params.displayName?.trim() || existing?.displayName || defaultLanguageDisplayName(langKey);

	let turns = queryRecentTurnsForAssessment(
		sql,
		langKey,
		existing?.lastAssessedMessageTs ?? 0,
		14,
	);
	let signal = countNonWhitespaceUserChars(turns);

	// Fallback for manual re-assessment: look at the last 14 turns even if previously assessed
	if (signal.userTurnCount === 0) {
		turns = queryRecentTurnsForAssessment(sql, langKey, 0, 14);
		signal = countNonWhitespaceUserChars(turns);
	}

	const minChars = params.minChars ?? MIN_ASSESSMENT_SIGNAL_CHARS;
	if (signal.userTurnCount === 0 || signal.nonWhitespaceChars < minChars) {
		return {
			queued: false,
			completed: false,
			reason: "insufficient_signal",
			proficiency: getProficiency(sql, langKey),
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	if (!existing) {
		const empty = createEmptyProficiency(langKey, displayName, { now });
		empty.totalUserTurns = signal.userTurnCount;
		upsertProficiency(sql, empty, { turnsSinceAssessment: 0, lastAssessedMessageTs: 0 });
	} else {
		sql.exec(
			"UPDATE openspeak_proficiency SET turns_since_assessment = 0, updated_at = ? WHERE language_key = ?",
			now,
			langKey,
		);
	}

	setMetaValue(sql, "pending_assess_language_key", langKey);
	setMetaValue(sql, "pending_assess_display_name", displayName);
	setMetaValue(sql, "pending_assess_turns", String(signal.userTurnCount));
	setMetaValue(sql, "pending_assess_latest_ts", String(signal.latestTimestamp));

	await maybeResetAssessorConversation(sql, assessorConv);

	if (armAlarm) {
		await armAlarm({ ...harness.wake(), active: true });
	}

	const content = formatAssessmentBatchPrompt(
		langKey,
		displayName,
		turns,
		signal.userTurnCount,
	);
	const submission = await assessorConv.submit(
		{
			type: "input",
			whenBusy: "followUp",
			content,
		},
		BACKGROUND_CONTEXT,
	);

	if (params.waitForCompletion) {
		await submission.wait(BACKGROUND_CONTEXT);
		await maybeResetAssessorConversation(sql, assessorConv);
		return {
			queued: true,
			completed: true,
			reason: "completed",
			proficiency: getProficiency(sql, langKey),
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	return {
		queued: true,
		completed: false,
		reason: "queued",
		proficiency: getProficiency(sql, langKey),
		pedagogyVersion: getPedagogyVersion(sql),
	};
}
