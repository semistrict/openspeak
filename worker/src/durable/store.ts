import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Message, Usage, UserMessage } from "@earendil-works/pi-ai";
import {
	CompactionEntry,
	defineDoc,
	defineEntry,
	defineExtension,
	defineTool,
	ResetEntry,
	section,
	type Conversation,
	type EntryId,
	type Extension,
	type Harness,
	type JsonObject,
	type Wake,
} from "@earendil-works/pi-durable";
import {
	applyProficiencyObservation,
	buildAssessorSystemInstructions,
	cefrToMidpoint,
	COLD_START_ASSESS_TURNS,
	COMMIT_PROFICIENCY_TOOL_NAME,
	createEmptyProficiency,
	MIN_ASSESSMENT_SIGNAL_CHARS,
	PROFICIENCY_EXTENSION_NAME,
	type ErrorObservation,
	type MilestoneObservation,
} from "../pedagogy/proficiencyAgent.ts";
import { defaultLanguageDisplayName, normalizeLanguageKey } from "../pedagogy/schema.ts";
import {
	createLexicalItem,
	detectExactLexicalProduction,
	normalizePhraseKey,
	recordLexicalReview,
	recordPhraseLookupLapse,
	selectDueLexicalItems,
} from "../pedagogy/srsStore.ts";
import {
	buildTranslatorSystemInstructions,
	COMMIT_TRANSLATION_TOOL_NAME,
	isDefinitelyAlreadyTargetScript,
	TRANSLATOR_EXTENSION_NAME,
} from "../pedagogy/translatorAgent.ts";
import {
	EMPTY_LEARNER_PROFILE,
	type AmbientContextState,
	type AmbientUtterance,
	type CefrLevel,
	type ContextualTranslation,
	type ConversationMemory,
	type CorrectionStyle,
	type LanguageProficiency,
	type LearnerProfile,
	type LearnerProfilePatch,
	type LearningScene,
	type LexicalItem,
	type LexicalSource,
	type ListeningBriefing,
	type OpenSpeakState,
	type PedagogySnapshot,
	type PhraseMapping,
	type PhraseSegment,
	type StoredMessage,
} from "../types.ts";

const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const VALID_CEFR = new Set<CefrLevel>(["A0", "A1", "A2", "B1", "B2", "C1", "C2"]);
const VALID_CORRECTION_STYLES = new Set<CorrectionStyle>([
	"gentle_recast",
	"explicit_brief",
	"flow_first",
]);

function toStrictJson<T>(value: T): JsonValue {
	return copyJson(value, { omitUndefinedProperties: true });
}

// ---- Canonical pi-durable Entry & Document Definitions ----

export type TurnEntryData = {
	id: string;
	role: "user" | "assistant" | "ambient" | "system";
	text: string;
	timestamp: number;
	kind?: "speech" | "scene" | "language" | "ambient" | "ambient_qa";
	languageKey?: string | null;
};

/**
 * Canonical conversation transcript entry stored directly on `#rootConv`.
 * User and assistant turns also carry real `model` messages so `root.fork(entryId)`
 * and `root.compact()` operate natively on the transcript with zero shadow tables.
 */
export const TurnEntry = defineEntry<TurnEntryData>("openspeak.turn");

export type SessionMetaState = {
	learningLanguage: string | null;
	activeVoice: string | null;
	activeScene: JsonValue;
	memory: JsonValue;
	ambientConversationId: number | null;
	assessorConversationId: number | null;
	compactionCount: number;
	lastCompactedAt: number | null;
	compactedSummary: string;
};

export const SessionMetaDoc = defineDoc<SessionMetaState>({
	kind: "openspeak.session",
	version: 1,
	scope: "session",
	initial: () => ({
		learningLanguage: null,
		activeVoice: null,
		activeScene: null,
		memory: null,
		ambientConversationId: null,
		assessorConversationId: null,
		compactionCount: 0,
		lastCompactedAt: null,
		compactedSummary: "",
	}),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 16,
});

export type TurnAnnotationRecord = {
	entryId?: number;
	phrases?: JsonValue;
	fullTranslation?: string | null;
	contextualTranslation?: JsonValue;
};

export type TurnAnnotationsState = {
	byMessageId: { [messageId: string]: TurnAnnotationRecord };
};

export const TurnAnnotationsDoc = defineDoc<TurnAnnotationsState>({
	kind: "openspeak.annotations",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ byMessageId: {} }),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 20,
});

export type AmbientDocState = {
	utterances: JsonValue[];
	summary: string;
	startedAt: number | null;
	lastHeardAt: number | null;
	resetCount: number;
};

export const AmbientDoc = defineDoc<AmbientDocState>({
	kind: "openspeak.ambient",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({
		utterances: [],
		summary: "",
		startedAt: null,
		lastHeardAt: null,
		resetCount: 0,
	}),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 24,
});

export type DurableProficiencyRecord = LanguageProficiency & {
	turnsSinceAssessment: number;
	lastAssessedMessageTs: number;
};

export type PedagogyDocState = {
	profile: JsonValue;
	proficiencyByLanguage: { [languageKey: string]: JsonValue };
	lexicalItems: JsonValue[];
	briefings: JsonValue[];
	version: number;
	assessorRunCount: number;
};

export const PedagogyDoc = defineDoc<PedagogyDocState>({
	kind: "openspeak.pedagogy",
	version: 1,
	scope: "session",
	initial: () => ({
		profile: toStrictJson(EMPTY_LEARNER_PROFILE),
		proficiencyByLanguage: {},
		lexicalItems: [],
		briefings: [],
		version: 0,
		assessorRunCount: 0,
	}),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 20,
});

export const DEFAULT_CONVERSATION_MEMORY: ConversationMemory = {
	compressedUpToIndex: 0,
	summary: "",
	learnerProfile: "",
	vocabularyLearned: [],
	recurringCorrections: [],
	lastCompressedAt: null,
	compressionCount: 0,
	knownVocabulary: [],
	compressedMessageCount: 0,
};

/**
 * Only raw binary audio BLOB caches live outside `pi-durable` (since `pi-durable`
 * documents are JSON). All transcripts, annotations, scenes, profiles, CEFR
 * proficiencies, FSRS-5 lexical items, and briefing metadata live in `pi-durable`.
 */
export function initBinaryAudioTables(sql: SqlStorage): void {
	sql.exec(`
		CREATE TABLE IF NOT EXISTS openspeak_briefing_audio (
			briefing_id TEXT PRIMARY KEY,
			mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
			audio_bytes BLOB NOT NULL,
			size_bytes INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_openspeak_briefing_audio_created
			ON openspeak_briefing_audio (created_at DESC);

		CREATE TABLE IF NOT EXISTS openspeak_tts_cache (
			cache_key TEXT PRIMARY KEY,
			language_key TEXT NOT NULL,
			text TEXT NOT NULL,
			mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
			audio_bytes BLOB NOT NULL,
			size_bytes INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_openspeak_tts_cache_created
			ON openspeak_tts_cache (created_at DESC);
	`);
}

export function buildTurnModelMessage(
	role: "user" | "assistant",
	text: string,
	timestamp: number,
	modelId: string,
): Message {
	if (role === "user") {
		const userMsg: UserMessage = { role: "user", content: text, timestamp };
		return userMsg;
	}
	const assistantMsg: AssistantMessage = {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: modelId,
		usage: ZERO_USAGE,
		stopReason: "stop",
		timestamp,
	};
	return assistantMsg;
}

// ---- Pedagogy Document Helpers (Pure + Atomic pi-durable Commits) ----

function readProfileFromDoc(doc: Readonly<PedagogyDocState> | undefined): LearnerProfile {
	const raw = doc?.profile
		? (copyJson(doc.profile) as Partial<LearnerProfile>)
		: undefined;
	if (!raw) {
		return { ...EMPTY_LEARNER_PROFILE };
	}
	return {
		...EMPTY_LEARNER_PROFILE,
		...raw,
		interests: Array.isArray(raw.interests) ? [...raw.interests] : [],
		hobbies: Array.isArray(raw.hobbies) ? [...raw.hobbies] : [],
		goalsByLanguage:
			raw.goalsByLanguage && typeof raw.goalsByLanguage === "object"
				? { ...raw.goalsByLanguage }
				: {},
		islands: Array.isArray(raw.islands) ? [...raw.islands] : [],
	};
}

function readProficienciesFromDoc(
	doc: Readonly<PedagogyDocState> | undefined,
): Record<string, DurableProficiencyRecord> {
	const out: Record<string, DurableProficiencyRecord> = {};
	const raw = doc?.proficiencyByLanguage;
	if (!raw || typeof raw !== "object") {
		return out;
	}
	for (const [key, value] of Object.entries(raw)) {
		if (value && typeof value === "object") {
			out[key] = copyJson(value) as unknown as DurableProficiencyRecord;
		}
	}
	return out;
}

function stripInternalProficiency(record: DurableProficiencyRecord): LanguageProficiency {
	const { turnsSinceAssessment: _t, lastAssessedMessageTs: _ts, ...pub } = record;
	return pub;
}

function readLexicalItemsFromDoc(doc: Readonly<PedagogyDocState> | undefined): LexicalItem[] {
	if (!doc || !Array.isArray(doc.lexicalItems)) {
		return [];
	}
	return copyJson(doc.lexicalItems) as unknown as LexicalItem[];
}

function readBriefingsFromDoc(doc: Readonly<PedagogyDocState> | undefined): ListeningBriefing[] {
	if (!doc || !Array.isArray(doc.briefings)) {
		return [];
	}
	return copyJson(doc.briefings) as unknown as ListeningBriefing[];
}

function dedupeStrings(items: string[], max: number): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of items) {
		const trimmed = raw.trim();
		if (!trimmed) {
			continue;
		}
		const lower = trimmed.toLowerCase();
		if (seen.has(lower)) {
			continue;
		}
		seen.add(lower);
		out.push(trimmed);
		if (out.length >= max) {
			break;
		}
	}
	return out;
}

export function applyProfilePatchInDoc(
	doc: PedagogyDocState,
	patch: LearnerProfilePatch,
	now = Date.now(),
): {
	profile: LearnerProfile;
	proficiencyByLanguage: Record<string, LanguageProficiency>;
	pedagogyVersion: number;
} {
	const profile = readProfileFromDoc(doc);
	if (typeof patch.displayName === "string") {
		profile.displayName = patch.displayName.trim().slice(0, 64);
	}
	if (typeof patch.nativeLanguage === "string" && patch.nativeLanguage.trim()) {
		profile.nativeLanguage = patch.nativeLanguage.trim().slice(0, 48);
	}
	if (typeof patch.occupation === "string") {
		profile.occupation = patch.occupation.trim().slice(0, 80);
	}
	if (Array.isArray(patch.replaceInterests)) {
		profile.interests = dedupeStrings(patch.replaceInterests, 20);
	} else if (Array.isArray(patch.addInterests)) {
		profile.interests = dedupeStrings([...profile.interests, ...patch.addInterests], 20);
	}
	if (Array.isArray(patch.replaceHobbies)) {
		profile.hobbies = dedupeStrings(patch.replaceHobbies, 15);
	} else if (Array.isArray(patch.addHobbies)) {
		profile.hobbies = dedupeStrings([...profile.hobbies, ...patch.addHobbies], 15);
	}
	if (patch.goalsByLanguage && typeof patch.goalsByLanguage === "object") {
		for (const [rawLang, goal] of Object.entries(patch.goalsByLanguage)) {
			const langKey = normalizeLanguageKey(rawLang);
			if (!langKey) {
				continue;
			}
			const clean = goal.trim();
			if (clean) {
				profile.goalsByLanguage[langKey] = clean.slice(0, 160);
			} else {
				delete profile.goalsByLanguage[langKey];
			}
		}
	}
	const patchLangKey = normalizeLanguageKey(patch.languageKey);
	if (patchLangKey && typeof patch.languageGoal === "string") {
		const clean = patch.languageGoal.trim();
		if (clean) {
			profile.goalsByLanguage[patchLangKey] = clean.slice(0, 160);
		} else {
			delete profile.goalsByLanguage[patchLangKey];
		}
	}
	if (patch.addIsland) {
		const islandLang = normalizeLanguageKey(patch.addIsland.languageKey ?? patchLangKey);
		if (islandLang && patch.addIsland.title.trim()) {
			const id =
				patch.addIsland.id?.trim() ||
				`isl_${now}_${Math.random().toString(36).slice(2, 6)}`;
			const nextIsland = {
				id,
				languageKey: islandLang,
				title: patch.addIsland.title.trim().slice(0, 64),
				topic: (patch.addIsland.topic || patch.addIsland.title).trim().slice(0, 120),
				keyPhrases: dedupeStrings(patch.addIsland.keyPhrases ?? [], 12),
				readiness: patch.addIsland.readiness ?? ("seed" as const),
				createdAt: now,
				lastPracticedAt: null,
			};
			const existingIdx = profile.islands.findIndex((i) => i.id === id);
			if (existingIdx >= 0) {
				profile.islands[existingIdx] = nextIsland;
			} else {
				profile.islands = [nextIsland, ...profile.islands].slice(0, 24);
			}
		}
	}
	if (patch.removeIslandId) {
		profile.islands = profile.islands.filter((i) => i.id !== patch.removeIslandId);
	}
	if (patch.correctionStyle && VALID_CORRECTION_STYLES.has(patch.correctionStyle)) {
		profile.correctionStyle = patch.correctionStyle;
	}
	profile.updatedAt = now;
	doc.profile = toStrictJson(profile);

	// Optional self-reported CEFR seed/override
	if (patchLangKey && patch.selfReportedCefr && VALID_CEFR.has(patch.selfReportedCefr)) {
		const profMap = readProficienciesFromDoc(doc);
		const existing = profMap[patchLangKey];
		const displayName = existing?.displayName ?? defaultLanguageDisplayName(patchLangKey);
		const mid = cefrToMidpoint(patch.selfReportedCefr);
		const updated: DurableProficiencyRecord = existing
			? {
					...existing,
					selfReportedCefr: patch.selfReportedCefr,
					...(existing.assessedUserTurns === 0
						? {
								cefr: patch.selfReportedCefr,
								numericLevel: mid,
								subSkills: {
									speakingFluency: mid,
									lexicalRange: mid,
									grammarAccuracy: mid,
									listeningComprehension: mid,
									pragmatics: mid,
								},
							}
						: {}),
					updatedAt: now,
				}
			: {
					...createEmptyProficiency(patchLangKey, displayName, {
						initialCefr: patch.selfReportedCefr,
						selfReportedCefr: patch.selfReportedCefr,
						now,
					}),
					turnsSinceAssessment: 0,
					lastAssessedMessageTs: 0,
				};
		doc.proficiencyByLanguage[patchLangKey] = toStrictJson(updated);
	}

	doc.version += 1;
	const publicProf: Record<string, LanguageProficiency> = {};
	for (const [k, v] of Object.entries(readProficienciesFromDoc(doc))) {
		publicProf[k] = stripInternalProficiency(v);
	}
	return { profile, proficiencyByLanguage: publicProf, pedagogyVersion: doc.version };
}

export function captureLexicalItemInDoc(
	doc: PedagogyDocState,
	input: {
		languageKey: string;
		phrase: string;
		translation: string;
		literal?: string;
		contextSentence?: string;
		category?: string;
		source: LexicalSource;
	},
	now = Date.now(),
): { item: LexicalItem; isNew: boolean; isLapse: boolean; pedagogyVersion: number } {
	const items = readLexicalItemsFromDoc(doc);
	const normalized = normalizePhraseKey(input.phrase);
	const idx = items.findIndex(
		(it) =>
			normalizeLanguageKey(it.languageKey) === input.languageKey &&
			it.normalizedPhrase === normalized,
	);

	let resultItem: LexicalItem;
	let isNew = false;
	let isLapse = false;

	if (idx >= 0 && items[idx]) {
		const existing = items[idx];
		const lapsed = recordPhraseLookupLapse(existing, now);
		isLapse = lapsed.lapses > existing.lapses;
		resultItem = {
			...lapsed,
			translation: input.translation || lapsed.translation,
			literal: input.literal ?? lapsed.literal,
			contextSentence: input.contextSentence ?? lapsed.contextSentence,
			category: input.category ?? lapsed.category,
		};
		items[idx] = resultItem;
	} else {
		isNew = true;
		resultItem = createLexicalItem({
			languageKey: input.languageKey,
			phrase: input.phrase,
			translation: input.translation,
			literal: input.literal,
			contextSentence: input.contextSentence,
			category: input.category,
			source: input.source,
			now,
		});
		items.unshift(resultItem);
	}

	doc.lexicalItems = items.slice(0, 300).map((it) => toStrictJson(it));
	doc.version += 1;
	return { item: resultItem, isNew, isLapse, pedagogyVersion: doc.version };
}

export function detectProductionInDoc(
	doc: PedagogyDocState,
	languageKey: string,
	userText: string,
	now = Date.now(),
): string[] {
	const items = readLexicalItemsFromDoc(doc);
	const scoped = items.filter((it) => normalizeLanguageKey(it.languageKey) === languageKey);
	if (scoped.length === 0) {
		return [];
	}
	const matched = detectExactLexicalProduction(userText, scoped, languageKey);
	if (matched.length === 0) {
		return [];
	}
	const matchedIds = new Set(matched.map((m) => m.id));
	const nextItems = items.map((it) => {
		if (!matchedIds.has(it.id)) {
			return it;
		}
		return recordLexicalReview(it, "good", { wasProducedByUser: true, now });
	});
	doc.lexicalItems = nextItems.map((it) => toStrictJson(it));
	doc.version += 1;
	return [...matchedIds];
}

export function getDueLexicalItemsFromDoc(
	doc: Readonly<PedagogyDocState> | undefined,
	languageKey: string,
	now = Date.now(),
	limit = 3,
): LexicalItem[] {
	const items = readLexicalItemsFromDoc(doc).filter(
		(it) => normalizeLanguageKey(it.languageKey) === languageKey,
	);
	return selectDueLexicalItems(items, languageKey, now, limit);
}

export function getPedagogySnapshotFromDoc(
	doc: Readonly<PedagogyDocState> | undefined,
	learningLanguage?: string | null,
): PedagogySnapshot {
	const profile = readProfileFromDoc(doc);
	const profMap = readProficienciesFromDoc(doc);
	const proficiencyByLanguage: Record<string, LanguageProficiency> = {};
	for (const [k, v] of Object.entries(profMap)) {
		proficiencyByLanguage[k] = stripInternalProficiency(v);
	}
	const lexicalItems = readLexicalItemsFromDoc(doc);
	const briefings = readBriefingsFromDoc(doc);
	const langKey = normalizeLanguageKey(learningLanguage);
	const activeBriefing =
		(langKey ? briefings.find((b) => normalizeLanguageKey(b.languageKey) === langKey) : briefings[0]) ??
		null;
	return {
		profile,
		proficiencyByLanguage,
		lexicalItems,
		activeBriefing,
		pedagogyVersion: doc?.version ?? 0,
	};
}

// ---- Canonical State Builder (100% from pi-durable) ----

export async function buildCanonicalState(params: {
	harness: Harness;
	rootConv: Conversation;
	ambientConv: Conversation;
	sessionId: string;
	defaultVoice: string;
	ambientResetMinutes: number;
}): Promise<OpenSpeakState> {
	const { harness, rootConv, ambientConv, sessionId, defaultVoice, ambientResetMinutes } = params;

	const [sessionMeta, annotationsDoc, ambientDoc, pedagogyDoc, activeCtx] = await Promise.all([
		harness.snapshot(SessionMetaDoc, BACKGROUND_CONTEXT),
		harness.snapshot(TurnAnnotationsDoc, rootConv.id, BACKGROUND_CONTEXT),
		harness.snapshot(AmbientDoc, ambientConv.id, BACKGROUND_CONTEXT),
		harness.snapshot(PedagogyDoc, BACKGROUND_CONTEXT),
		rootConv.context(BACKGROUND_CONTEXT),
	]);

	// Walk active entries since the newest ResetEntry (or all entries if no reset)
	const annotations = annotationsDoc?.byMessageId ?? {};
	const messages: StoredMessage[] = [];
	let latestCompactionSummary = sessionMeta?.compactedSummary ?? "";
	let latestCompactionTs = sessionMeta?.lastCompactedAt ?? null;

	// Use raw entries after the newest ResetEntry so users still see recent turns even after compaction!
	const recentPage = await rootConv.entries(
		{ order: "descending" },
		250,
		undefined,
		BACKGROUND_CONTEXT,
	);
	const chronological = [...recentPage.items].reverse();
	let startIdx = 0;
	for (let i = chronological.length - 1; i >= 0; i -= 1) {
		const entry = chronological[i];
		if (entry && ResetEntry.is(entry)) {
			startIdx = i + 1;
			break;
		}
	}

	for (let i = startIdx; i < chronological.length; i += 1) {
		const entry = chronological[i];
		if (!entry) {
			continue;
		}
		if (CompactionEntry.is(entry)) {
			const msg = entry.model?.[0];
			if (msg && msg.role === "user" && typeof msg.content === "string") {
				latestCompactionSummary = msg.content.trim();
				latestCompactionTs = msg.timestamp ?? Date.now();
			}
			continue;
		}
		if (!TurnEntry.is(entry)) {
			continue;
		}
		const d = entry.data;
		const ann = annotations[d.id];
		messages.push({
			id: d.id,
			role: d.role,
			text: d.text,
			timestamp: d.timestamp,
			kind: d.kind,
			languageKey: d.languageKey ?? undefined,
			phrases: ann?.phrases ? (copyJson(ann.phrases) as unknown as PhraseSegment[] | PhraseMapping[]) : undefined,
			fullTranslation: ann?.fullTranslation ?? undefined,
			contextualTranslation: ann?.contextualTranslation
				? (copyJson(ann.contextualTranslation) as unknown as ContextualTranslation)
				: undefined,
		});
	}

	const rawMemory = sessionMeta?.memory
		? (copyJson(sessionMeta.memory) as Partial<ConversationMemory>)
		: {};
	const memory: ConversationMemory = {
		...DEFAULT_CONVERSATION_MEMORY,
		...rawMemory,
		summary: rawMemory.summary || latestCompactionSummary,
		lastCompressedAt: rawMemory.lastCompressedAt ?? latestCompactionTs,
		compressionCount: Math.max(
			rawMemory.compressionCount ?? 0,
			sessionMeta?.compactionCount ?? 0,
		),
	};

	const learningLanguage = sessionMeta?.learningLanguage ?? null;
	const activeVoice = sessionMeta?.activeVoice ?? defaultVoice;
	const activeScene = sessionMeta?.activeScene
		? (copyJson(sessionMeta.activeScene) as unknown as LearningScene)
		: null;

	const ambientUtterances = Array.isArray(ambientDoc?.utterances)
		? (copyJson(ambientDoc.utterances) as unknown as AmbientUtterance[])
		: [];
	const ambient: AmbientContextState = {
		utterances: ambientUtterances,
		summary: ambientDoc?.summary ?? "",
		lastHeardAt: ambientDoc?.lastHeardAt ?? null,
		startedAt: ambientDoc?.startedAt ?? null,
		resetCount: ambientDoc?.resetCount ?? 0,
		resetAfterMinutes: ambientResetMinutes,
		ambientConversationId: Number(ambientConv.id),
	};

	const pedagogy = getPedagogySnapshotFromDoc(pedagogyDoc, learningLanguage);
	// Suppress unused check on activeCtx while keeping context warm
	void activeCtx;

	return {
		sessionId,
		learningLanguage,
		activeVoice,
		messages,
		activeScene,
		memory,
		ambient,
		rootConversationId: Number(rootConv.id),
		ambientConversationId: Number(ambientConv.id),
		profile: pedagogy.profile,
		proficiencyByLanguage: pedagogy.proficiencyByLanguage,
		lexicalItems: pedagogy.lexicalItems,
		activeBriefing: pedagogy.activeBriefing,
		pedagogyVersion: pedagogy.pedagogyVersion,
	};
}

// ---- pi-durable Native Translator Extension & Fork Runner ----

export function createDurableTranslatorExtension(deps: {
	harness: Harness;
	rootConvId: () => Conversation["id"];
}): Extension {
	return defineExtension({
		name: TRANSLATOR_EXTENSION_NAME,
		tools: [
			defineTool({
				name: COMMIT_TRANSLATION_TOOL_NAME,
				description:
					"Commit the contextual target-language translation for the user's message.",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["messageId", "needsTranslation", "targetLanguage", "translation"],
					properties: {
						messageId: { type: "string" },
						needsTranslation: { type: "boolean" },
						targetLanguage: { type: "string" },
						translation: { type: "string" },
						naturalNote: { type: "string" },
					},
				} as unknown as Record<string, unknown>,
				replay: "safe",
				execute: async (rawArgs) => {
					const args = rawArgs as {
						messageId: string;
						needsTranslation: boolean;
						targetLanguage: string;
						translation: string;
						naturalNote?: string;
					};
					const messageId = args.messageId?.trim();
					if (!messageId) {
						return { output: [{ type: "text", text: "Missing messageId." }], isError: true };
					}
					const needsTranslation = Boolean(args.needsTranslation);
					const cleanTranslation = needsTranslation ? (args.translation ?? "").trim() : "";
					const cleanNote = args.naturalNote?.trim() || undefined;
					const record: ContextualTranslation = {
						needsTranslation: needsTranslation && cleanTranslation.length > 0,
						targetLanguage: args.targetLanguage?.trim() || "",
						translation: cleanTranslation,
						...(cleanNote ? { naturalNote: cleanNote } : {}),
						createdAt: Date.now(),
					};

					await deps.harness.commit(async (tx) => {
						const ann = await tx.doc(TurnAnnotationsDoc, deps.rootConvId());
						const prev = ann.byMessageId[messageId] ?? {};
						ann.byMessageId[messageId] = {
							...prev,
							contextualTranslation: toStrictJson(record),
						};
					}, BACKGROUND_CONTEXT);

					return {
						output: [{ type: "text", text: JSON.stringify({ saved: true, ...record }) }],
					};
				},
			}),
		],
		sections: [
			section(
				"translator_guidelines",
				() =>
					"Always call commit_contextual_translation exactly once with natural spoken phrasing grounded in the inherited conversation history.",
			),
		],
	});
}

export async function translateTurnViaDurableFork(params: {
	harness: Harness;
	rootConv: Conversation;
	translatorExtension: Extension;
	modelId: string;
	messageId: string;
	textFallback?: string;
	targetLanguage?: string | null;
	armAlarm?: (wake: Wake) => Promise<void>;
}): Promise<{ contextualTranslation: ContextualTranslation | null; cached: boolean }> {
	const { harness, rootConv, translatorExtension, modelId, messageId, armAlarm } = params;

	const [annotationsDoc, pedagogyDoc] = await Promise.all([
		harness.snapshot(TurnAnnotationsDoc, rootConv.id, BACKGROUND_CONTEXT),
		harness.snapshot(PedagogyDoc, BACKGROUND_CONTEXT),
	]);
	const existingAnn = annotationsDoc?.byMessageId[messageId];
	if (existingAnn?.contextualTranslation) {
		return {
			contextualTranslation: existingAnn.contextualTranslation as unknown as ContextualTranslation,
			cached: true,
		};
	}

	// Find entry directly on #rootConv
	let entryId: EntryId | undefined = existingAnn?.entryId as EntryId | undefined;
	let userText = params.textFallback?.trim() ?? "";
	if (entryId === undefined || !userText) {
		const page = await rootConv.entries({ order: "descending" }, 120, undefined, BACKGROUND_CONTEXT);
		for (const item of page.items) {
			if (TurnEntry.is(item) && item.data.id === messageId) {
				entryId = item.id;
				if (!userText) {
					userText = item.data.text.trim();
				}
				break;
			}
		}
	}

	const langKey = normalizeLanguageKey(params.targetLanguage);
	const targetLanguage =
		params.targetLanguage?.trim() || (langKey ? defaultLanguageDisplayName(langKey) : "");
	if (!userText || !targetLanguage || !langKey) {
		return { contextualTranslation: null, cached: false };
	}

	// Fast-path 0-LLM skip for non-Latin scripts already written in target script
	if (isDefinitelyAlreadyTargetScript(userText, langKey)) {
		const skipped: ContextualTranslation = {
			needsTranslation: false,
			targetLanguage,
			translation: "",
			createdAt: Date.now(),
		};
		await harness.commit(async (tx) => {
			const ann = await tx.doc(TurnAnnotationsDoc, rootConv.id);
			ann.byMessageId[messageId] = {
				...ann.byMessageId[messageId],
				...(entryId !== undefined ? { entryId: Number(entryId) } : {}),
				contextualTranslation: toStrictJson(skipped),
			};
		}, BACKGROUND_CONTEXT);
		return { contextualTranslation: skipped, cached: false };
	}

	// Ensure turn exists on #rootConv if client translated before commit landed
	if (entryId === undefined) {
		const createdEntry = await rootConv.commit(async (tx) => {
			const entry = await tx.appendEntry(TurnEntry, rootConv.id, {
				data: {
					id: messageId,
					role: "user",
					text: userText,
					timestamp: Date.now(),
					languageKey: langKey,
				},
				model: [buildTurnModelMessage("user", userText, Date.now(), modelId)],
			});
			const ann = await tx.doc(TurnAnnotationsDoc, rootConv.id);
			ann.byMessageId[messageId] = {
				...ann.byMessageId[messageId],
				entryId: Number(entry.id),
			};
			return entry;
		}, BACKGROUND_CONTEXT);
		entryId = createdEntry.id;
	}

	const profile = readProfileFromDoc(pedagogyDoc);
	const profMap = readProficienciesFromDoc(pedagogyDoc);
	const cefr: CefrLevel = profMap[langKey]?.cefr ?? "A2";
	const instructions = buildTranslatorSystemInstructions(
		targetLanguage,
		profile.nativeLanguage || "English",
		cefr,
	);

	// Fork `#rootConv` directly at the turn's EntryId — full inherited context!
	const forkConv = await rootConv.fork(
		entryId,
		{
			ownership: { kind: "ownerless" },
			agent: {
				model: { provider: "openai", modelId },
				extensions: [translatorExtension],
				instructions,
			},
		},
		BACKGROUND_CONTEXT,
	);

	if (armAlarm) {
		await armAlarm({ ...harness.wake(), active: true });
	}
	const prompt = [
		`Target language: ${targetLanguage}`,
		`messageId: ${messageId}`,
		`Learner's latest message (the final user turn right above in this conversation):`,
		`"${userText}"`,
		"",
		`Call ${COMMIT_TRANSLATION_TOOL_NAME} now.`,
	].join("\n");

	const submission = await forkConv.submit(
		{ type: "input", content: prompt, requestId: `translate:${messageId}` },
		BACKGROUND_CONTEXT,
	);
	await submission.wait(BACKGROUND_CONTEXT);

	const updatedAnn = await harness.snapshot(TurnAnnotationsDoc, rootConv.id, BACKGROUND_CONTEXT);
	const saved = updatedAnn?.byMessageId[messageId]?.contextualTranslation as
		| ContextualTranslation
		| undefined;
	return { contextualTranslation: saved ?? null, cached: false };
}

// ---- pi-durable Native Proficiency Assessor Extension ----

export function createDurableProficiencyExtension(deps: { harness: Harness }): Extension {
	return defineExtension({
		name: PROFICIENCY_EXTENSION_NAME,
		tools: [
			defineTool({
				name: COMMIT_PROFICIENCY_TOOL_NAME,
				description:
					"Commit a CEFR proficiency assessment update for a learner's language based on observed turns.",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: [
						"languageKey",
						"observedSubSkills",
						"batchEvidenceWeight",
						"turnsEvaluated",
					],
					properties: {
						languageKey: { type: "string" },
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
								speakingFluency: { type: "number" },
								lexicalRange: { type: "number" },
								grammarAccuracy: { type: "number" },
								listeningComprehension: { type: "number" },
								pragmatics: { type: "number" },
							},
						},
						batchEvidenceWeight: { type: "number" },
						turnsEvaluated: { type: "number" },
						confidenceHint: { type: "number" },
						newMilestones: { type: "array", items: { type: "object" } },
						errorObservations: { type: "array", items: { type: "object" } },
						tutorNote: { type: "string" },
					},
				} as unknown as Record<string, unknown>,
				replay: "safe",
				execute: async (rawArgs) => {
					const args = rawArgs as {
						languageKey: string;
						observedSubSkills: {
							speakingFluency: number;
							lexicalRange: number;
							grammarAccuracy: number;
							listeningComprehension: number;
							pragmatics: number;
						};
						batchEvidenceWeight: number;
						turnsEvaluated: number;
						confidenceHint?: number;
						newMilestones?: MilestoneObservation[];
						errorObservations?: ErrorObservation[];
						tutorNote?: string;
					};
					const langKey = normalizeLanguageKey(args.languageKey);
					if (!langKey) {
						return { output: [{ type: "text", text: "Invalid languageKey" }], isError: true };
					}
					const now = Date.now();
					let committedCefr: CefrLevel = "A0";
					await deps.harness.commit(async (tx) => {
						const doc = await tx.doc(PedagogyDoc);
						const profMap = readProficienciesFromDoc(doc);
						const existing =
							profMap[langKey] ??
							({
								...createEmptyProficiency(langKey, defaultLanguageDisplayName(langKey), { now }),
								turnsSinceAssessment: 0,
								lastAssessedMessageTs: 0,
							} as DurableProficiencyRecord);

						const updated = applyProficiencyObservation(
							existing,
							{
								observedSubSkills: args.observedSubSkills,
								batchEvidenceWeight: args.batchEvidenceWeight,
								turnsEvaluated: args.turnsEvaluated,
								confidenceHint: args.confidenceHint,
								newMilestones: args.newMilestones,
								errorObservations: args.errorObservations,
								tutorNote: args.tutorNote,
							},
							now,
						);
						committedCefr = updated.cefr;
						const nextRec: DurableProficiencyRecord = {
							...updated,
							turnsSinceAssessment: 0,
							lastAssessedMessageTs: now,
						};
						doc.proficiencyByLanguage[langKey] = toStrictJson(nextRec);
						doc.assessorRunCount += 1;
						doc.version += 1;
					}, BACKGROUND_CONTEXT);

					return {
						output: [{ type: "text", text: JSON.stringify({ saved: true, cefr: committedCefr }) }],
					};
				},
			}),
		],
		sections: [
			section("proficiency_rubric", () => buildAssessorSystemInstructions()),
		],
	});
}

export async function maybeEnqueueDurableAssessment(params: {
	harness: Harness;
	rootConv: Conversation;
	assessorConv: Conversation;
	languageKey: string;
	displayName: string;
	assessEveryNTurns: number;
	hasApiKey: boolean;
	force?: boolean;
	waitForCompletion?: boolean;
	armAlarm?: (wake: Wake) => Promise<void>;
	now?: number;
}): Promise<{
	queued: boolean;
	proficiency: LanguageProficiency | null;
	pedagogyVersion: number;
}> {
	const now = params.now ?? Date.now();
	const { harness, rootConv, assessorConv, languageKey, displayName, assessEveryNTurns } = params;

	const docSnap = await harness.snapshot(PedagogyDoc, BACKGROUND_CONTEXT);
	const profMap = readProficienciesFromDoc(docSnap);
	const existing = profMap[languageKey];
	const threshold =
		(existing?.assessedUserTurns ?? 0) === 0
			? Math.min(COLD_START_ASSESS_TURNS, assessEveryNTurns)
			: assessEveryNTurns;

	const turnsSince = existing?.turnsSinceAssessment ?? 0;
	if (!params.force && turnsSince < threshold) {
		return {
			queued: false,
			proficiency: existing ? stripInternalProficiency(existing) : null,
			pedagogyVersion: docSnap?.version ?? 0,
		};
	}
	if (!params.hasApiKey) {
		return {
			queued: false,
			proficiency: existing ? stripInternalProficiency(existing) : null,
			pedagogyVersion: docSnap?.version ?? 0,
		};
	}

	// Pull recent user turns directly from `#rootConv`
	const page = await rootConv.entries({ order: "descending" }, 40, undefined, BACKGROUND_CONTEXT);
	const recentUserTurns: string[] = [];
	let totalChars = 0;
	for (const entry of [...page.items].reverse()) {
		if (!TurnEntry.is(entry) || entry.data.role !== "user") {
			continue;
		}
		if (entry.data.languageKey && normalizeLanguageKey(entry.data.languageKey) !== languageKey) {
			continue;
		}
		const txt = entry.data.text.trim();
		if (!txt || txt.startsWith("[")) {
			continue;
		}
		recentUserTurns.push(txt);
		totalChars += txt.length;
	}
	if (recentUserTurns.length === 0 || (!params.force && totalChars < MIN_ASSESSMENT_SIGNAL_CHARS)) {
		return {
			queued: false,
			proficiency: existing ? stripInternalProficiency(existing) : null,
			pedagogyVersion: docSnap?.version ?? 0,
		};
	}

	if (params.armAlarm) {
		await params.armAlarm({ ...harness.wake(), active: true });
	}

	const prompt = [
		`Language: ${displayName} (languageKey: "${languageKey}")`,
		`Current CEFR: ${existing?.cefr ?? "A0"} (assessed turns: ${existing?.assessedUserTurns ?? 0})`,
		`Recent learner utterances (${recentUserTurns.length}):`,
		...recentUserTurns.slice(-10).map((t, i) => `${i + 1}. "${t}"`),
		"",
		`Call ${COMMIT_PROFICIENCY_TOOL_NAME} with your calibrated assessment.`,
	].join("\n");

	const submission = await assessorConv.submit(
		{ type: "input", content: prompt, requestId: `assess:${languageKey}:${now}` },
		BACKGROUND_CONTEXT,
	);

	if (params.waitForCompletion) {
		await submission.wait(BACKGROUND_CONTEXT);
	}

	const latestSnap = await harness.snapshot(PedagogyDoc, BACKGROUND_CONTEXT);
	const latestProf = readProficienciesFromDoc(latestSnap)[languageKey];
	return {
		queued: true,
		proficiency: latestProf ? stripInternalProficiency(latestProf) : null,
		pedagogyVersion: latestSnap?.version ?? 0,
	};
}

export { toStrictJson, readProfileFromDoc, readProficienciesFromDoc, readLexicalItemsFromDoc, readBriefingsFromDoc, stripInternalProficiency };
export type { JsonObject };
