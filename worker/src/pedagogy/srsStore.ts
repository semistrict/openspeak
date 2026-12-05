import type {
	FsrsGrade,
	LexicalItem,
	LexicalReviewOutcome,
	LexicalSource,
	LexicalState,
} from "../types.ts";
import {
	bumpPedagogyVersion,
	getPedagogyVersion,
	mapLexicalRow,
	normalizeLanguageKey,
	type LexicalItemRow,
} from "./schema.ts";

/**
 * FSRS-5 default 19 weights matching `@openspeak/core/pedagogy/srs`
 * and open-spaced-repetition/fsrs4anki.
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

export interface CaptureLexicalResult {
	item: LexicalItem;
	isNew: boolean;
	isLapse: boolean;
	pedagogyVersion: number;
}

export interface ProductionMatchResult {
	matchedIds: string[];
	updatedItems: LexicalItem[];
	pedagogyVersion: number;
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
	if (typeof outcome === "number") {
		return outcome;
	}
	switch (outcome) {
		case "again":
			return 1;
		case "hard":
			return 2;
		case "good":
			return 3;
		case "easy":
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
		.normalize("NFKC")
		.trim()
		.toLowerCase()
		.replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "")
		.replace(/\s+/g, " ");
}

function buildDeterministicLexicalId(
	languageKey: string,
	normalizedPhrase: string,
	now: number,
): string {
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
		(params.source === "scene_item" || params.source === "ambient_qa" ? 2 : 1);

	const stabilityDays = round4(wAt(defaultGrade - 1));
	const difficulty = round4(initDifficulty(defaultGrade));

	const isImmediateDue =
		params.source === "phrase_hold" ||
		params.source === "briefing_hold" ||
		params.source === "assessor_gap" ||
		defaultGrade === 1;

	const dueAt = isImmediateDue
		? now
		: now + Math.round(computeNextIntervalDays(stabilityDays) * MS_PER_DAY);

	const state: LexicalState = params.source === "scene_item" ? "learning" : "new";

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
		nextState = "learning";
	} else if (hasBeenProduced && nextS >= 30 && nextReps >= 4) {
		nextState = "mastered";
	} else if (nextReps >= 2 && nextS >= 1.5) {
		nextState = "review";
	} else {
		nextState = "learning";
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
		state: "learning",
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
		.filter((token) => token.length >= 4);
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
		.filter((item) => {
			if (normalizeLanguageKey(item.languageKey) !== targetKey) {
				return false;
			}
			if (item.state === "mastered") {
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
		.map((item) => {
			const elapsedDays = Math.max(0, (now - item.lastSeenAt) / MS_PER_DAY);
			const r = computeRetrievability(elapsedDays, item.stabilityDays);
			const urgency = 1 - r;
			const stateBoost =
				item.state === "learning" ? 0.25 : item.state === "new" ? 0.15 : 0;
			const intentBoost =
				item.source === "phrase_hold" ||
				item.source === "briefing_hold" ||
				item.source === "ambient_qa"
					? 0.12
					: 0;
			const leechPenalty = item.lapses > 5 ? -0.25 : 0;

			let topicBoost = 0;
			if (topicKeywords.size > 0) {
				const hay = `${item.translation} ${item.contextSentence ?? ""}`.toLowerCase();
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
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
		if (item.state === "mastered") {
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
				"u",
			);
			if (pattern.test(normText)) {
				matched.push(item);
			}
		}
	}

	return matched;
}

const LEXICAL_SELECT_COLUMNS = `id, language_key, phrase, normalized_phrase, translation, literal, context_sentence,
	category, source, state, stability_days, difficulty, reps, lapses, due_at,
	last_seen_at, last_injected_at, last_produced_at, created_at`;

export function captureLexicalItem(
	sql: SqlStorage,
	params: CreateLexicalItemParams,
): CaptureLexicalResult {
	const now = params.now ?? Date.now();
	const languageKey = normalizeLanguageKey(params.languageKey);
	if (!languageKey) {
		throw new Error("Invalid languageKey for lexical capture.");
	}
	const trimmedPhrase = params.phrase.trim();
	const normalizedPhrase = normalizePhraseKey(trimmedPhrase);
	if (!normalizedPhrase) {
		throw new Error("Phrase cannot be empty.");
	}

	const existingRows = sql
		.exec<LexicalItemRow>(
			`SELECT ${LEXICAL_SELECT_COLUMNS}
			 FROM openspeak_lexical_items
			 WHERE language_key = ? AND normalized_phrase = ?`,
			languageKey,
			normalizedPhrase,
		)
		.toArray();

	if (existingRows.length === 0) {
		const item = createLexicalItem({
			...params,
			languageKey,
			phrase: trimmedPhrase,
			now,
		});
		sql.exec(
			`INSERT INTO openspeak_lexical_items (
				id, language_key, phrase, normalized_phrase, translation, literal, context_sentence,
				category, source, state, stability_days, difficulty, reps, lapses, due_at,
				last_seen_at, last_injected_at, last_produced_at, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			item.id,
			item.languageKey,
			item.phrase,
			item.normalizedPhrase,
			item.translation,
			item.literal ?? null,
			item.contextSentence ?? null,
			item.category ?? null,
			item.source,
			item.state,
			item.stabilityDays,
			item.difficulty,
			item.reps,
			item.lapses,
			item.dueAt,
			item.lastSeenAt,
			item.lastInjectedAt,
			item.lastProducedAt,
			item.createdAt,
		);
		const pedagogyVersion = bumpPedagogyVersion(sql);
		return { item, isNew: true, isLapse: false, pedagogyVersion };
	}

	const existing = mapLexicalRow(existingRows[0]);
	const lapsed = recordPhraseLookupLapse(existing, now);
	const isLapse = lapsed.lapses > existing.lapses;

	const updated: LexicalItem = {
		...lapsed,
		translation: existing.translation || params.translation.trim(),
		literal: existing.literal || params.literal?.trim() || undefined,
		contextSentence: existing.contextSentence || params.contextSentence?.trim() || undefined,
		category: existing.category || params.category?.trim() || undefined,
	};

	sql.exec(
		`UPDATE openspeak_lexical_items
		 SET translation = ?,
			 literal = ?,
			 context_sentence = ?,
			 category = ?,
			 state = ?,
			 stability_days = ?,
			 difficulty = ?,
			 lapses = ?,
			 due_at = ?,
			 last_seen_at = ?
		 WHERE id = ?`,
		updated.translation,
		updated.literal ?? null,
		updated.contextSentence ?? null,
		updated.category ?? null,
		updated.state,
		updated.stabilityDays,
		updated.difficulty,
		updated.lapses,
		updated.dueAt,
		updated.lastSeenAt,
		updated.id,
	);

	const pedagogyVersion = isLapse ? bumpPedagogyVersion(sql) : getPedagogyVersion(sql);
	return { item: updated, isNew: false, isLapse, pedagogyVersion };
}

export function recordLexicalReviewInDb(
	sql: SqlStorage,
	itemId: string,
	grade: LexicalReviewOutcome | FsrsGrade,
	options?: RecordLexicalReviewOptions & { bumpVersion?: boolean },
): LexicalItem | null {
	const rows = sql
		.exec<LexicalItemRow>(
			`SELECT ${LEXICAL_SELECT_COLUMNS}
			 FROM openspeak_lexical_items
			 WHERE id = ?`,
			itemId,
		)
		.toArray();
	if (rows.length === 0) {
		return null;
	}

	const existing = mapLexicalRow(rows[0]);
	const updated = recordLexicalReview(existing, grade, options);

	sql.exec(
		`UPDATE openspeak_lexical_items
		 SET state = ?,
			 stability_days = ?,
			 difficulty = ?,
			 reps = ?,
			 lapses = ?,
			 due_at = ?,
			 last_seen_at = ?,
			 last_produced_at = ?
		 WHERE id = ?`,
		updated.state,
		updated.stabilityDays,
		updated.difficulty,
		updated.reps,
		updated.lapses,
		updated.dueAt,
		updated.lastSeenAt,
		updated.lastProducedAt,
		updated.id,
	);

	if (options?.bumpVersion !== false) {
		bumpPedagogyVersion(sql);
	}
	return updated;
}

export function detectAndRecordProductionMatches(
	sql: SqlStorage,
	languageKey: string | null | undefined,
	userText: string,
	now = Date.now(),
): ProductionMatchResult {
	const langKey = normalizeLanguageKey(languageKey);
	if (!langKey || !userText.trim()) {
		return {
			matchedIds: [],
			updatedItems: [],
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	const rows = sql
		.exec<LexicalItemRow>(
			`SELECT ${LEXICAL_SELECT_COLUMNS}
			 FROM openspeak_lexical_items
			 WHERE language_key = ? AND state != 'mastered'`,
			langKey,
		)
		.toArray();
	if (rows.length === 0) {
		return {
			matchedIds: [],
			updatedItems: [],
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	const activeItems = rows.map(mapLexicalRow);
	const matched = detectExactLexicalProduction(userText, activeItems, langKey);
	if (matched.length === 0) {
		return {
			matchedIds: [],
			updatedItems: [],
			pedagogyVersion: getPedagogyVersion(sql),
		};
	}

	const matchedIds: string[] = [];
	const updatedItems: LexicalItem[] = [];
	for (const item of matched) {
		const updated = recordLexicalReviewInDb(sql, item.id, "good", {
			wasProducedByUser: true,
			now,
			bumpVersion: false,
		});
		if (updated) {
			matchedIds.push(updated.id);
			updatedItems.push(updated);
		}
	}

	const pedagogyVersion =
		matchedIds.length > 0 ? bumpPedagogyVersion(sql) : getPedagogyVersion(sql);
	return { matchedIds, updatedItems, pedagogyVersion };
}

export function listLexicalItems(
	sql: SqlStorage,
	languageKey?: string | null,
	limit = 200,
): LexicalItem[] {
	const safeLimit = Math.max(1, limit);
	const normalized = normalizeLanguageKey(languageKey);
	const rows = normalized
		? sql
				.exec<LexicalItemRow>(
					`SELECT ${LEXICAL_SELECT_COLUMNS}
					 FROM openspeak_lexical_items
					 WHERE language_key = ?
					 ORDER BY
						CASE state WHEN 'learning' THEN 0 WHEN 'new' THEN 1 WHEN 'review' THEN 2 ELSE 3 END ASC,
						due_at ASC,
						created_at DESC
					 LIMIT ?`,
					normalized,
					safeLimit,
				)
				.toArray()
		: sql
				.exec<LexicalItemRow>(
					`SELECT ${LEXICAL_SELECT_COLUMNS}
					 FROM openspeak_lexical_items
					 ORDER BY
						CASE state WHEN 'learning' THEN 0 WHEN 'new' THEN 1 WHEN 'review' THEN 2 ELSE 3 END ASC,
						due_at ASC,
						created_at DESC
					 LIMIT ?`,
					safeLimit,
				)
				.toArray();

	return rows.map(mapLexicalRow);
}

export function getDueLexicalItems(
	sql: SqlStorage,
	languageKey: string | null | undefined,
	now = Date.now(),
	limit = 3,
	opts: SelectDueLexicalOptions = {},
): LexicalItem[] {
	const normalized = normalizeLanguageKey(languageKey);
	if (!normalized || limit <= 0) {
		return [];
	}

	const rows = sql
		.exec<LexicalItemRow>(
			`SELECT ${LEXICAL_SELECT_COLUMNS}
			 FROM openspeak_lexical_items
			 WHERE language_key = ? AND state != 'mastered' AND due_at <= ?
			 ORDER BY due_at ASC, created_at ASC
			 LIMIT 100`,
			normalized,
			now,
		)
		.toArray();

	if (rows.length === 0) {
		return [];
	}

	return selectDueLexicalItems(rows.map(mapLexicalRow), normalized, now, limit, opts);
}

export function markLexicalItemsInjected(
	sql: SqlStorage,
	ids: readonly string[],
	now = Date.now(),
): void {
	for (const id of ids) {
		if (!id) {
			continue;
		}
		sql.exec(
			"UPDATE openspeak_lexical_items SET last_injected_at = ? WHERE id = ?",
			now,
			id,
		);
	}
}
