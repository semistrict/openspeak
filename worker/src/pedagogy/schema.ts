import {
	EMPTY_LEARNER_PROFILE,
	type BriefingSegment,
	type CanDoMilestone,
	type CefrLevel,
	type ConversationalIsland,
	type CorrectionStyle,
	type LanguageProficiency,
	type LearnerProfile,
	type LearnerProfilePatch,
	type LexicalItem,
	type LexicalSource,
	type LexicalState,
	type ListeningBriefing,
	type PedagogySnapshot,
	type RecurringError,
	type SubSkillScores,
} from "../types.ts";

const VALID_CEFR = new Set<CefrLevel>(["A0", "A1", "A2", "B1", "B2", "C1", "C2"]);
const VALID_CORRECTION_STYLES = new Set<CorrectionStyle>([
	"gentle_recast",
	"explicit_brief",
	"flow_first",
]);
const VALID_ISLAND_READINESS = new Set<ConversationalIsland["readiness"]>([
	"seed",
	"building",
	"fluent",
]);

const CEFR_MIDPOINTS: Record<CefrLevel, number> = {
	A0: 0.25,
	A1: 1.0,
	A2: 2.0,
	B1: 3.0,
	B2: 4.0,
	C1: 5.0,
	C2: 5.75,
};

const MAX_INTERESTS = 20;
const MAX_HOBBIES = 15;
const MAX_ISLAND_PHRASES = 12;

export interface ProficiencyRecord extends LanguageProficiency {
	turnsSinceAssessment: number;
	lastAssessedMessageTs: number;
}

export interface ProficiencyHistoryEntry {
	id: number;
	languageKey: string;
	cefr: CefrLevel;
	numericLevel: number;
	confidence: number;
	subSkills: SubSkillScores;
	turnsEvaluated: number;
	createdAt: number;
}

export interface LexicalItemRow extends Record<string, SqlStorageValue> {
	id: string;
	language_key: string;
	phrase: string;
	normalized_phrase: string;
	translation: string;
	literal: string | null;
	context_sentence: string | null;
	category: string | null;
	source: string;
	state: string;
	stability_days: number;
	difficulty: number;
	reps: number;
	lapses: number;
	due_at: number;
	last_seen_at: number;
	last_injected_at: number | null;
	last_produced_at: number | null;
	created_at: number;
}

interface ProficiencySqlRow extends Record<string, SqlStorageValue> {
	language_key: string;
	display_name: string;
	cefr: string;
	numeric_level: number;
	confidence: number;
	sub_skills_json: string;
	assessed_user_turns: number;
	total_user_turns: number;
	turns_since_assessment: number;
	last_assessed_message_ts: number;
	milestones_json: string;
	recurring_errors_json: string;
	notes: string;
	self_reported_cefr: string | null;
	last_assessed_at: number | null;
	last_promoted_at: number | null;
	updated_at: number;
}

interface ProficiencyHistorySqlRow extends Record<string, SqlStorageValue> {
	id: number;
	language_key: string;
	cefr: string;
	numeric_level: number;
	confidence: number;
	sub_skills_json: string;
	turns_evaluated: number;
	created_at: number;
}

interface LearnerProfileSqlRow extends Record<string, SqlStorageValue> {
	display_name: string;
	native_language: string;
	occupation: string;
	interests_json: string;
	hobbies_json: string;
	goals_by_language_json: string;
	correction_style: string;
	updated_at: number;
}

interface IslandSqlRow extends Record<string, SqlStorageValue> {
	id: string;
	language_key: string;
	title: string;
	topic: string;
	key_phrases_json: string;
	readiness: string;
	created_at: number;
	last_practiced_at: number | null;
}

interface BriefingSqlRow extends Record<string, SqlStorageValue> {
	id: string;
	language_key: string;
	language: string;
	title: string;
	topic: string;
	series_tag: string | null;
	island_id: string | null;
	target_cefr: string;
	voice: string;
	audio_duration_ms: number;
	segments_json: string;
	comprehension_prompt: string;
	recycled_lexical_ids_json: string;
	created_at: number;
	listened_at: number | null;
	has_audio: number;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
	if (!raw) {
		return fallback;
	}
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function normalizeLanguageKey(language: string | null | undefined): string | null {
	if (!language) {
		return null;
	}
	const normalized = language.trim().toLowerCase().replace(/\s+/g, " ");
	if (!normalized) {
		return null;
	}
	if (
		normalized === "ja" ||
		normalized === "jp" ||
		normalized.includes("japan") ||
		normalized.includes("日本語")
	) {
		return "japanese";
	}
	if (
		normalized === "es" ||
		normalized.includes("spanish") ||
		normalized.includes("español") ||
		normalized.includes("espanol")
	) {
		return "spanish";
	}
	if (
		normalized === "fr" ||
		normalized.includes("french") ||
		normalized.includes("français") ||
		normalized.includes("francais")
	) {
		return "french";
	}
	if (normalized === "de" || normalized.includes("german") || normalized.includes("deutsch")) {
		return "german";
	}
	if (normalized === "hi" || normalized.includes("hindi") || normalized.includes("हिन्दी")) {
		return "hindi";
	}
	if (normalized === "ko" || normalized.includes("korean") || normalized.includes("한국어")) {
		return "korean";
	}
	if (
		normalized === "zh" ||
		normalized.includes("chinese") ||
		normalized.includes("mandarin") ||
		normalized.includes("中文") ||
		normalized.includes("普通话")
	) {
		return "chinese";
	}
	if (normalized === "it" || normalized.includes("italian") || normalized.includes("italiano")) {
		return "italian";
	}
	if (normalized === "pt" || normalized.includes("portug")) {
		return "portuguese";
	}
	if (normalized === "ar" || normalized.includes("arabic") || normalized.includes("العربية")) {
		return "arabic";
	}
	if (normalized === "ru" || normalized.includes("russian") || normalized.includes("русский")) {
		return "russian";
	}
	if (normalized === "en" || normalized === "english") {
		return "english";
	}
	return normalized.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "") || null;
}

export function defaultLanguageDisplayName(languageKey: string): string {
	const cleaned = languageKey.trim();
	if (!cleaned) {
		return "";
	}
	return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function isCefrLevel(value: unknown): value is CefrLevel {
	return typeof value === "string" && VALID_CEFR.has(value as CefrLevel);
}

function defaultSubSkills(level = 1.0): SubSkillScores {
	return {
		speakingFluency: level,
		lexicalRange: level,
		grammarAccuracy: level,
		listeningComprehension: level,
		pragmatics: level,
	};
}

function normalizeTagList(tags: string[], maxCount: number): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of tags) {
		const trimmed = raw.trim().replace(/\s+/g, " ");
		if (!trimmed) {
			continue;
		}
		const key = trimmed.toLowerCase();
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push(trimmed);
		if (out.length >= maxCount) {
			break;
		}
	}
	return out;
}

function slugifyIslandId(title: string, languageKey: string): string {
	const slug = title
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	if (slug) {
		return `island-${languageKey}-${slug}`;
	}
	let hash = 2166136261;
	const input = `${languageKey}:${title}`;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return `island-${languageKey}-${(hash >>> 0).toString(36)}`;
}

export function initPedagogyTables(sql: SqlStorage): void {
	sql.exec(`
		CREATE TABLE IF NOT EXISTS openspeak_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);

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

		CREATE TABLE IF NOT EXISTS openspeak_lexical_items (
			id TEXT PRIMARY KEY,
			language_key TEXT NOT NULL,
			phrase TEXT NOT NULL,
			normalized_phrase TEXT NOT NULL,
			translation TEXT NOT NULL,
			literal TEXT,
			context_sentence TEXT,
			category TEXT,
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
	`);

	// Safe additive migration on existing openspeak_messages table
	const messageCols = sql
		.exec<{ name: string }>("PRAGMA table_info(openspeak_messages)")
		.toArray();
	if (messageCols.length > 0) {
		const hasLanguageKey = messageCols.some((col) => col.name === "language_key");
		if (!hasLanguageKey) {
			sql.exec("ALTER TABLE openspeak_messages ADD COLUMN language_key TEXT");
		}
		sql.exec(
			"CREATE INDEX IF NOT EXISTS idx_openspeak_messages_lang_ts ON openspeak_messages (language_key, timestamp ASC)",
		);
	}

	// Safe additive check for category column on openspeak_lexical_items
	const lexicalCols = sql
		.exec<{ name: string }>("PRAGMA table_info(openspeak_lexical_items)")
		.toArray();
	if (lexicalCols.length > 0 && !lexicalCols.some((col) => col.name === "category")) {
		sql.exec("ALTER TABLE openspeak_lexical_items ADD COLUMN category TEXT");
	}
}

export function getMetaValue(sql: SqlStorage, key: string): string | null {
	const rows = sql
		.exec<{ value: string }>("SELECT value FROM openspeak_meta WHERE key = ?", key)
		.toArray();
	return rows[0]?.value ?? null;
}

export function setMetaValue(sql: SqlStorage, key: string, value: string): void {
	sql.exec(
		"INSERT INTO openspeak_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		key,
		value,
	);
}

export function deleteMetaValue(sql: SqlStorage, key: string): void {
	sql.exec("DELETE FROM openspeak_meta WHERE key = ?", key);
}

export function getPedagogyVersion(sql: SqlStorage): number {
	const raw = getMetaValue(sql, "pedagogy_version");
	if (!raw) {
		return 0;
	}
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function bumpPedagogyVersion(sql: SqlStorage): number {
	const next = getPedagogyVersion(sql) + 1;
	setMetaValue(sql, "pedagogy_version", String(next));
	return next;
}

function mapIslandRow(row: IslandSqlRow): ConversationalIsland {
	const readiness = VALID_ISLAND_READINESS.has(
		row.readiness as ConversationalIsland["readiness"],
	)
		? (row.readiness as ConversationalIsland["readiness"])
		: "seed";
	return {
		id: row.id,
		languageKey: row.language_key,
		title: row.title,
		topic: row.topic,
		keyPhrases: safeJsonParse<string[]>(row.key_phrases_json, []),
		readiness,
		createdAt: row.created_at,
		lastPracticedAt: row.last_practiced_at ?? null,
	};
}

export function listIslands(sql: SqlStorage, languageKey?: string | null): ConversationalIsland[] {
	const normalized = normalizeLanguageKey(languageKey);
	const rows = normalized
		? sql
				.exec<IslandSqlRow>(
					"SELECT id, language_key, title, topic, key_phrases_json, readiness, created_at, last_practiced_at FROM openspeak_islands WHERE language_key = ? ORDER BY created_at DESC",
					normalized,
				)
				.toArray()
		: sql
				.exec<IslandSqlRow>(
					"SELECT id, language_key, title, topic, key_phrases_json, readiness, created_at, last_practiced_at FROM openspeak_islands ORDER BY created_at DESC",
				)
				.toArray();
	return rows.map(mapIslandRow);
}

export function getLearnerProfile(sql: SqlStorage): LearnerProfile {
	const rows = sql
		.exec<LearnerProfileSqlRow>(
			"SELECT display_name, native_language, occupation, interests_json, hobbies_json, goals_by_language_json, correction_style, updated_at FROM openspeak_learner_profile WHERE id = 1",
		)
		.toArray();
	const islands = listIslands(sql);
	const row = rows[0];
	if (!row) {
		return {
			...EMPTY_LEARNER_PROFILE,
			interests: [],
			hobbies: [],
			goalsByLanguage: {},
			islands,
		};
	}

	const style = VALID_CORRECTION_STYLES.has(row.correction_style as CorrectionStyle)
		? (row.correction_style as CorrectionStyle)
		: "gentle_recast";

	return {
		displayName: row.display_name,
		nativeLanguage: row.native_language || "English",
		occupation: row.occupation,
		interests: safeJsonParse<string[]>(row.interests_json, []),
		hobbies: safeJsonParse<string[]>(row.hobbies_json, []),
		goalsByLanguage: safeJsonParse<Record<string, string>>(row.goals_by_language_json, {}),
		islands,
		correctionStyle: style,
		updatedAt: row.updated_at,
	};
}

export function patchLearnerProfile(
	sql: SqlStorage,
	patch: LearnerProfilePatch,
	now = Date.now(),
): LearnerProfile {
	const current = getLearnerProfile(sql);

	const displayName =
		patch.displayName !== undefined ? patch.displayName.trim() : current.displayName;
	const nativeLanguage =
		patch.nativeLanguage !== undefined && patch.nativeLanguage.trim().length > 0
			? patch.nativeLanguage.trim()
			: current.nativeLanguage || "English";
	const occupation =
		patch.occupation !== undefined ? patch.occupation.trim() : current.occupation;

	let interests = current.interests;
	if (Array.isArray(patch.replaceInterests)) {
		interests = normalizeTagList(patch.replaceInterests, MAX_INTERESTS);
	} else if (Array.isArray(patch.addInterests) && patch.addInterests.length > 0) {
		interests = normalizeTagList([...current.interests, ...patch.addInterests], MAX_INTERESTS);
	}

	let hobbies = current.hobbies;
	if (Array.isArray(patch.replaceHobbies)) {
		hobbies = normalizeTagList(patch.replaceHobbies, MAX_HOBBIES);
	} else if (Array.isArray(patch.addHobbies) && patch.addHobbies.length > 0) {
		hobbies = normalizeTagList([...current.hobbies, ...patch.addHobbies], MAX_HOBBIES);
	}

	const goalsByLanguage: Record<string, string> = { ...current.goalsByLanguage };
	if (patch.goalsByLanguage && typeof patch.goalsByLanguage === "object") {
		for (const [rawLang, rawGoal] of Object.entries(patch.goalsByLanguage)) {
			const langKey = normalizeLanguageKey(rawLang);
			if (!langKey) {
				continue;
			}
			const trimmedGoal = typeof rawGoal === "string" ? rawGoal.trim() : "";
			if (trimmedGoal) {
				goalsByLanguage[langKey] = trimmedGoal;
			} else {
				delete goalsByLanguage[langKey];
			}
		}
	}

	const activeLangKey = normalizeLanguageKey(
		patch.languageKey ?? getMetaValue(sql, "learning_language"),
	);
	if (patch.languageGoal !== undefined && activeLangKey) {
		const trimmedGoal = patch.languageGoal.trim();
		if (trimmedGoal) {
			goalsByLanguage[activeLangKey] = trimmedGoal;
		} else {
			delete goalsByLanguage[activeLangKey];
		}
	}

	const correctionStyle: CorrectionStyle =
		patch.correctionStyle && VALID_CORRECTION_STYLES.has(patch.correctionStyle)
			? patch.correctionStyle
			: current.correctionStyle;

	sql.exec(
		`INSERT INTO openspeak_learner_profile
			(id, display_name, native_language, occupation, interests_json, hobbies_json, goals_by_language_json, correction_style, updated_at)
		 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
			display_name = excluded.display_name,
			native_language = excluded.native_language,
			occupation = excluded.occupation,
			interests_json = excluded.interests_json,
			hobbies_json = excluded.hobbies_json,
			goals_by_language_json = excluded.goals_by_language_json,
			correction_style = excluded.correction_style,
			updated_at = excluded.updated_at`,
		displayName,
		nativeLanguage,
		occupation,
		JSON.stringify(interests),
		JSON.stringify(hobbies),
		JSON.stringify(goalsByLanguage),
		correctionStyle,
		now,
	);

	if (patch.addIsland) {
		const title = patch.addIsland.title?.trim();
		const topic = patch.addIsland.topic?.trim();
		if (title && topic) {
			const islandLang =
				normalizeLanguageKey(patch.addIsland.languageKey ?? activeLangKey) ?? "general";
			const islandId = patch.addIsland.id?.trim() || slugifyIslandId(title, islandLang);
			const keyPhrases = normalizeTagList(
				Array.isArray(patch.addIsland.keyPhrases) ? patch.addIsland.keyPhrases : [],
				MAX_ISLAND_PHRASES,
			);
			const readiness: ConversationalIsland["readiness"] =
				patch.addIsland.readiness && VALID_ISLAND_READINESS.has(patch.addIsland.readiness)
					? patch.addIsland.readiness
					: "seed";

			sql.exec(
				`INSERT INTO openspeak_islands
					(id, language_key, title, topic, key_phrases_json, readiness, created_at, last_practiced_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
				 ON CONFLICT(id) DO UPDATE SET
					language_key = excluded.language_key,
					title = excluded.title,
					topic = excluded.topic,
					key_phrases_json = excluded.key_phrases_json,
					readiness = excluded.readiness`,
				islandId,
				islandLang,
				title,
				topic,
				JSON.stringify(keyPhrases),
				readiness,
				now,
			);
		}
	}

	if (patch.removeIslandId?.trim()) {
		sql.exec("DELETE FROM openspeak_islands WHERE id = ?", patch.removeIslandId.trim());
	}

	if (patch.selfReportedCefr !== undefined && activeLangKey) {
		seedSelfReportedProficiency(sql, activeLangKey, undefined, patch.selfReportedCefr, now, {
			bumpVersion: false,
		});
	}

	bumpPedagogyVersion(sql);
	return getLearnerProfile(sql);
}

function mapProficiencyRow(row: ProficiencySqlRow): ProficiencyRecord {
	const cefr: CefrLevel = isCefrLevel(row.cefr) ? row.cefr : "A1";
	const selfReportedCefr: CefrLevel | null = isCefrLevel(row.self_reported_cefr)
		? row.self_reported_cefr
		: null;
	const subSkills = safeJsonParse<SubSkillScores>(
		row.sub_skills_json,
		defaultSubSkills(row.numeric_level),
	);
	return {
		languageKey: row.language_key,
		displayName: row.display_name || defaultLanguageDisplayName(row.language_key),
		cefr,
		numericLevel: row.numeric_level,
		confidence: row.confidence,
		subSkills,
		assessedUserTurns: row.assessed_user_turns,
		totalUserTurns: row.total_user_turns,
		turnsSinceAssessment: row.turns_since_assessment,
		lastAssessedMessageTs: row.last_assessed_message_ts,
		milestones: safeJsonParse<CanDoMilestone[]>(row.milestones_json, []),
		recurringErrors: safeJsonParse<RecurringError[]>(row.recurring_errors_json, []),
		notes: row.notes ?? "",
		selfReportedCefr,
		lastAssessedAt: row.last_assessed_at ?? null,
		lastPromotedAt: row.last_promoted_at ?? null,
		updatedAt: row.updated_at,
	};
}

function stripProficiencyMeta(record: ProficiencyRecord): LanguageProficiency {
	const { turnsSinceAssessment: _t, lastAssessedMessageTs: _ts, ...prof } = record;
	return prof;
}

export function getProficiencyRow(
	sql: SqlStorage,
	languageKey: string,
): ProficiencyRecord | null {
	const normalized = normalizeLanguageKey(languageKey);
	if (!normalized) {
		return null;
	}
	const rows = sql
		.exec<ProficiencySqlRow>(
			`SELECT language_key, display_name, cefr, numeric_level, confidence, sub_skills_json,
				assessed_user_turns, total_user_turns, turns_since_assessment, last_assessed_message_ts,
				milestones_json, recurring_errors_json, notes, self_reported_cefr,
				last_assessed_at, last_promoted_at, updated_at
			 FROM openspeak_proficiency
			 WHERE language_key = ?`,
			normalized,
		)
		.toArray();
	return rows[0] ? mapProficiencyRow(rows[0]) : null;
}

export function getProficiency(
	sql: SqlStorage,
	languageKey: string,
): LanguageProficiency | null {
	const row = getProficiencyRow(sql, languageKey);
	return row ? stripProficiencyMeta(row) : null;
}

export function listProficiencies(sql: SqlStorage): Record<string, LanguageProficiency> {
	const rows = sql
		.exec<ProficiencySqlRow>(
			`SELECT language_key, display_name, cefr, numeric_level, confidence, sub_skills_json,
				assessed_user_turns, total_user_turns, turns_since_assessment, last_assessed_message_ts,
				milestones_json, recurring_errors_json, notes, self_reported_cefr,
				last_assessed_at, last_promoted_at, updated_at
			 FROM openspeak_proficiency
			 ORDER BY updated_at DESC`,
		)
		.toArray();

	const out: Record<string, LanguageProficiency> = {};
	for (const row of rows) {
		const mapped = stripProficiencyMeta(mapProficiencyRow(row));
		out[mapped.languageKey] = mapped;
	}
	return out;
}

export function upsertProficiency(
	sql: SqlStorage,
	prof: LanguageProficiency,
	meta?: { turnsSinceAssessment?: number; lastAssessedMessageTs?: number },
): LanguageProficiency {
	const normalizedKey = normalizeLanguageKey(prof.languageKey) ?? prof.languageKey.trim().toLowerCase();
	const displayName = prof.displayName.trim() || defaultLanguageDisplayName(normalizedKey);
	const existing = getProficiencyRow(sql, normalizedKey);
	const turnsSinceAssessment =
		meta?.turnsSinceAssessment !== undefined
			? meta.turnsSinceAssessment
			: (existing?.turnsSinceAssessment ?? 0);
	const lastAssessedMessageTs =
		meta?.lastAssessedMessageTs !== undefined
			? meta.lastAssessedMessageTs
			: (existing?.lastAssessedMessageTs ?? 0);

	sql.exec(
		`INSERT INTO openspeak_proficiency (
			language_key, display_name, cefr, numeric_level, confidence, sub_skills_json,
			assessed_user_turns, total_user_turns, turns_since_assessment, last_assessed_message_ts,
			milestones_json, recurring_errors_json, notes, self_reported_cefr,
			last_assessed_at, last_promoted_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(language_key) DO UPDATE SET
			display_name = excluded.display_name,
			cefr = excluded.cefr,
			numeric_level = excluded.numeric_level,
			confidence = excluded.confidence,
			sub_skills_json = excluded.sub_skills_json,
			assessed_user_turns = excluded.assessed_user_turns,
			total_user_turns = excluded.total_user_turns,
			turns_since_assessment = excluded.turns_since_assessment,
			last_assessed_message_ts = excluded.last_assessed_message_ts,
			milestones_json = excluded.milestones_json,
			recurring_errors_json = excluded.recurring_errors_json,
			notes = excluded.notes,
			self_reported_cefr = excluded.self_reported_cefr,
			last_assessed_at = excluded.last_assessed_at,
			last_promoted_at = excluded.last_promoted_at,
			updated_at = excluded.updated_at`,
		normalizedKey,
		displayName,
		prof.cefr,
		prof.numericLevel,
		prof.confidence,
		JSON.stringify(prof.subSkills),
		prof.assessedUserTurns,
		prof.totalUserTurns,
		turnsSinceAssessment,
		lastAssessedMessageTs,
		JSON.stringify(prof.milestones),
		JSON.stringify(prof.recurringErrors),
		prof.notes,
		prof.selfReportedCefr ?? null,
		prof.lastAssessedAt ?? null,
		prof.lastPromotedAt ?? null,
		prof.updatedAt,
	);

	return {
		...prof,
		languageKey: normalizedKey,
		displayName,
		selfReportedCefr: prof.selfReportedCefr ?? null,
	};
}

export function seedSelfReportedProficiency(
	sql: SqlStorage,
	languageKey: string,
	displayName: string | undefined,
	cefr: CefrLevel | null,
	now = Date.now(),
	options?: { bumpVersion?: boolean },
): LanguageProficiency {
	const normalizedKey = normalizeLanguageKey(languageKey);
	if (!normalizedKey) {
		throw new Error("Invalid languageKey for self-reported proficiency.");
	}
	const existing = getProficiencyRow(sql, normalizedKey);
	const resolvedDisplay =
		displayName?.trim() || existing?.displayName || defaultLanguageDisplayName(normalizedKey);

	let next: LanguageProficiency;
	if (!existing) {
		const seededCefr: CefrLevel = cefr && isCefrLevel(cefr) ? cefr : "A1";
		const midpoint = CEFR_MIDPOINTS[seededCefr];
		next = {
			languageKey: normalizedKey,
			displayName: resolvedDisplay,
			cefr: seededCefr,
			numericLevel: midpoint,
			confidence: cefr && isCefrLevel(cefr) ? 0.25 : 0.1,
			subSkills: defaultSubSkills(midpoint),
			assessedUserTurns: 0,
			totalUserTurns: 0,
			milestones: [],
			recurringErrors: [],
			notes: "",
			selfReportedCefr: cefr && isCefrLevel(cefr) ? cefr : null,
			lastAssessedAt: null,
			lastPromotedAt: null,
			updatedAt: now,
		};
	} else if (existing.assessedUserTurns === 0 && cefr && isCefrLevel(cefr)) {
		const midpoint = CEFR_MIDPOINTS[cefr];
		next = {
			...stripProficiencyMeta(existing),
			displayName: resolvedDisplay,
			cefr,
			numericLevel: midpoint,
			confidence: 0.25,
			subSkills: defaultSubSkills(midpoint),
			selfReportedCefr: cefr,
			updatedAt: now,
		};
	} else {
		next = {
			...stripProficiencyMeta(existing),
			displayName: resolvedDisplay,
			selfReportedCefr: cefr && isCefrLevel(cefr) ? cefr : null,
			updatedAt: now,
		};
	}

	const saved = upsertProficiency(sql, next, {
		turnsSinceAssessment: existing?.turnsSinceAssessment ?? 0,
		lastAssessedMessageTs: existing?.lastAssessedMessageTs ?? 0,
	});
	if (options?.bumpVersion !== false) {
		bumpPedagogyVersion(sql);
	}
	return saved;
}

export function recordProficiencyHistory(
	sql: SqlStorage,
	prof: LanguageProficiency,
	turnsEvaluated: number,
	createdAt = Date.now(),
): void {
	sql.exec(
		`INSERT INTO openspeak_proficiency_history
			(language_key, cefr, numeric_level, confidence, sub_skills_json, turns_evaluated, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		prof.languageKey,
		prof.cefr,
		prof.numericLevel,
		prof.confidence,
		JSON.stringify(prof.subSkills),
		Math.max(0, Math.round(turnsEvaluated)),
		createdAt,
	);
}

export function listProficiencyHistory(
	sql: SqlStorage,
	languageKey: string,
	limit = 20,
): ProficiencyHistoryEntry[] {
	const normalized = normalizeLanguageKey(languageKey);
	if (!normalized) {
		return [];
	}
	const rows = sql
		.exec<ProficiencyHistorySqlRow>(
			`SELECT id, language_key, cefr, numeric_level, confidence, sub_skills_json, turns_evaluated, created_at
			 FROM openspeak_proficiency_history
			 WHERE language_key = ?
			 ORDER BY created_at DESC, id DESC
			 LIMIT ?`,
			normalized,
			Math.max(1, limit),
		)
		.toArray();
	return rows.map((row) => ({
		id: row.id,
		languageKey: row.language_key,
		cefr: isCefrLevel(row.cefr) ? row.cefr : "A1",
		numericLevel: row.numeric_level,
		confidence: row.confidence,
		subSkills: safeJsonParse<SubSkillScores>(
			row.sub_skills_json,
			defaultSubSkills(row.numeric_level),
		),
		turnsEvaluated: row.turns_evaluated,
		createdAt: row.created_at,
	}));
}

export function mapLexicalRow(row: LexicalItemRow): LexicalItem {
	return {
		id: row.id,
		languageKey: row.language_key,
		phrase: row.phrase,
		normalizedPhrase: row.normalized_phrase,
		translation: row.translation,
		literal: row.literal ?? undefined,
		contextSentence: row.context_sentence ?? undefined,
		category: row.category ?? undefined,
		source: row.source as LexicalSource,
		state: row.state as LexicalState,
		stabilityDays: row.stability_days,
		difficulty: row.difficulty,
		reps: row.reps,
		lapses: row.lapses,
		dueAt: row.due_at,
		lastSeenAt: row.last_seen_at,
		lastInjectedAt: row.last_injected_at ?? null,
		lastProducedAt: row.last_produced_at ?? null,
		createdAt: row.created_at,
	};
}

function mapBriefingRow(row: BriefingSqlRow): ListeningBriefing {
	return {
		id: row.id,
		languageKey: row.language_key,
		language: row.language,
		title: row.title,
		topic: row.topic,
		seriesTag: row.series_tag ?? undefined,
		islandId: row.island_id ?? undefined,
		targetCefr: isCefrLevel(row.target_cefr) ? row.target_cefr : "A1",
		voice: row.voice,
		audioDurationMs: row.audio_duration_ms,
		hasAudio: Boolean(row.has_audio),
		segments: safeJsonParse<BriefingSegment[]>(row.segments_json, []),
		comprehensionPrompt: row.comprehension_prompt,
		recycledLexicalIds: safeJsonParse<string[]>(row.recycled_lexical_ids_json, []),
		createdAt: row.created_at,
		listenedAt: row.listened_at ?? null,
	};
}

export function getLatestBriefing(
	sql: SqlStorage,
	languageKey?: string | null,
): ListeningBriefing | null {
	const normalized = normalizeLanguageKey(languageKey);
	const rows = normalized
		? sql
				.exec<BriefingSqlRow>(
					`SELECT b.id, b.language_key, b.language, b.title, b.topic, b.series_tag, b.island_id,
						b.target_cefr, b.voice, b.audio_duration_ms, b.segments_json, b.comprehension_prompt,
						b.recycled_lexical_ids_json, b.created_at, b.listened_at,
						CASE WHEN a.briefing_id IS NOT NULL THEN 1 ELSE 0 END AS has_audio
					 FROM openspeak_briefings b
					 LEFT JOIN openspeak_briefing_audio a ON a.briefing_id = b.id
					 WHERE b.language_key = ?
					 ORDER BY b.created_at DESC
					 LIMIT 1`,
					normalized,
				)
				.toArray()
		: sql
				.exec<BriefingSqlRow>(
					`SELECT b.id, b.language_key, b.language, b.title, b.topic, b.series_tag, b.island_id,
						b.target_cefr, b.voice, b.audio_duration_ms, b.segments_json, b.comprehension_prompt,
						b.recycled_lexical_ids_json, b.created_at, b.listened_at,
						CASE WHEN a.briefing_id IS NOT NULL THEN 1 ELSE 0 END AS has_audio
					 FROM openspeak_briefings b
					 LEFT JOIN openspeak_briefing_audio a ON a.briefing_id = b.id
					 ORDER BY b.created_at DESC
					 LIMIT 1`,
				)
				.toArray();
	return rows[0] ? mapBriefingRow(rows[0]) : null;
}

export function getPedagogySnapshot(
	sql: SqlStorage,
	options?: { languageKey?: string | null; lexicalLimit?: number },
): PedagogySnapshot {
	const limit = Math.max(1, options?.lexicalLimit ?? 200);
	const lexicalRows = sql
		.exec<LexicalItemRow>(
			`SELECT id, language_key, phrase, normalized_phrase, translation, literal, context_sentence,
				category, source, state, stability_days, difficulty, reps, lapses, due_at,
				last_seen_at, last_injected_at, last_produced_at, created_at
			 FROM openspeak_lexical_items
			 ORDER BY
				CASE state WHEN 'learning' THEN 0 WHEN 'new' THEN 1 WHEN 'review' THEN 2 ELSE 3 END ASC,
				due_at ASC,
				created_at DESC
			 LIMIT ?`,
			limit,
		)
		.toArray();

	const activeLangKey =
		options?.languageKey !== undefined
			? normalizeLanguageKey(options.languageKey)
			: normalizeLanguageKey(getMetaValue(sql, "learning_language"));

	return {
		profile: getLearnerProfile(sql),
		proficiencyByLanguage: listProficiencies(sql),
		lexicalItems: lexicalRows.map(mapLexicalRow),
		activeBriefing: activeLangKey ? getLatestBriefing(sql, activeLangKey) : null,
		pedagogyVersion: getPedagogyVersion(sql),
	};
}

export function resetAllPedagogy(sql: SqlStorage): number {
	sql.exec(`
		DELETE FROM openspeak_proficiency;
		DELETE FROM openspeak_proficiency_history;
		DELETE FROM openspeak_learner_profile;
		DELETE FROM openspeak_islands;
		DELETE FROM openspeak_lexical_items;
		DELETE FROM openspeak_briefings;
		DELETE FROM openspeak_briefing_audio;
	`);
	deleteMetaValue(sql, "assessor_run_count");
	deleteMetaValue(sql, "assessor_last_reset_count");
	deleteMetaValue(sql, "pending_assess_language_key");
	deleteMetaValue(sql, "pending_assess_display_name");
	deleteMetaValue(sql, "pending_assess_turns");
	deleteMetaValue(sql, "pending_assess_latest_ts");
	return bumpPedagogyVersion(sql);
}
