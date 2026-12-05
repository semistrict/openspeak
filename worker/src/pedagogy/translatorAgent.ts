import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message, Usage, UserMessage } from "@earendil-works/pi-ai";
import {
	defineExtension,
	defineTool,
	section,
	type Conversation,
	type EntryId,
	type Extension,
	type Harness,
	type Wake,
} from "@earendil-works/pi-durable";
import type { CefrLevel, ContextualTranslation } from "../types.ts";
import { resolveTtsVoiceForLanguage } from "./briefingGenerator.ts";
import {
	DEFAULT_REALTIME_TTS_MODEL,
	synthesizeViaRealtimeWebSocket,
} from "./realtimeTts.ts";
import {
	defaultLanguageDisplayName,
	getLearnerProfile,
	getMetaValue,
	getProficiency,
	normalizeLanguageKey,
	setMetaValue,
} from "./schema.ts";

export const TRANSLATOR_EXTENSION_NAME = "openspeak.translator";
export const COMMIT_TRANSLATION_TOOL_NAME = "commit_contextual_translation";
export const DEFAULT_TTS_CACHE_LIMIT = 60;

const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		total: 0,
	},
};

const NON_LATIN_LANGUAGE_KEYS = new Set([
	"japanese",
	"korean",
	"chinese",
	"hindi",
	"arabic",
	"russian",
]);

interface ShadowTurnRow {
	[key: string]: SqlStorageValue;
	id: string;
	role: string;
	text: string;
	timestamp: number;
	language_key: string | null;
	pi_entry_id: number | null;
	contextual_translation_json: string | null;
}

interface TtsCacheRow {
	[key: string]: SqlStorageValue;
	mime_type: string;
	audio_bytes: ArrayBuffer;
	size_bytes: number;
}

export function initTranslatorTables(sql: SqlStorage): void {
	const ensureColumn = (alterSql: string): void => {
		try {
			sql.exec(alterSql);
		} catch {
			// Column already exists
		}
	};
	ensureColumn("ALTER TABLE openspeak_messages ADD COLUMN pi_entry_id INTEGER");
	ensureColumn("ALTER TABLE openspeak_messages ADD COLUMN contextual_translation_json TEXT");

	sql.exec(`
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

function buildShadowModelMessage(
	role: "user" | "assistant",
	text: string,
	timestamp: number,
	modelId: string,
): Message {
	if (role === "user") {
		const userMsg: UserMessage = {
			role: "user",
			content: text,
			timestamp,
		};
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

/**
 * Mirrors a finalized voice turn into the root pi-durable shadow conversation so
 * `#rootConv` continuously follows the live conversation with real model messages
 * and can be forked at any turn with full inherited context.
 */
export async function appendShadowTurnToRootConv(
	sql: SqlStorage,
	rootConv: Conversation,
	modelId: string,
	turn: {
		id: string;
		role: "user" | "assistant";
		text: string;
		timestamp: number;
		languageKey?: string | null;
	},
): Promise<EntryId | null> {
	const trimmed = turn.text.trim();
	if (!trimmed) {
		return null;
	}

	const existing = sql
		.exec<{ pi_entry_id: number | null }>(
			"SELECT pi_entry_id FROM openspeak_messages WHERE id = ?",
			turn.id,
		)
		.toArray()[0];

	if (existing && typeof existing.pi_entry_id === "number" && existing.pi_entry_id > 0) {
		return existing.pi_entry_id as EntryId;
	}

	const modelMessage = buildShadowModelMessage(turn.role, trimmed, turn.timestamp, modelId);
	const entry = await rootConv.commit(
		async (tx) =>
			tx.appendEntry(rootConv.id, {
				kind: "openspeak.turn",
				data: {
					id: turn.id,
					role: turn.role,
					text: trimmed,
					timestamp: turn.timestamp,
					languageKey: turn.languageKey ?? null,
				},
				model: [modelMessage],
			}),
		BACKGROUND_CONTEXT,
	);

	sql.exec(
		"UPDATE openspeak_messages SET pi_entry_id = ? WHERE id = ?",
		Number(entry.id),
		turn.id,
	);
	return entry.id;
}

/**
 * Backfills up to the latest 24 unmirrored turns into `#rootConv` in chronological
 * order so forks always inherit full conversation context even for older messages.
 */
export async function ensureRecentHistoryInRootConv(
	sql: SqlStorage,
	rootConv: Conversation,
	modelId: string,
	limit = 24,
): Promise<void> {
	const recent = sql
		.exec<ShadowTurnRow>(
			`SELECT id, role, text, timestamp, language_key, pi_entry_id, contextual_translation_json
			 FROM openspeak_messages
			 WHERE role IN ('user', 'assistant') AND trim(text) != ''
			 ORDER BY timestamp DESC
			 LIMIT ?`,
			Math.max(1, limit),
		)
		.toArray()
		.reverse();

	for (const row of recent) {
		if (typeof row.pi_entry_id === "number" && row.pi_entry_id > 0) {
			continue;
		}
		if (row.role === "user" || row.role === "assistant") {
			await appendShadowTurnToRootConv(sql, rootConv, modelId, {
				id: row.id,
				role: row.role,
				text: row.text,
				timestamp: row.timestamp,
				languageKey: row.language_key,
			});
		}
	}
}

export function getStoredContextualTranslation(
	sql: SqlStorage,
	messageId: string,
): ContextualTranslation | null {
	const row = sql
		.exec<{ contextual_translation_json: string | null }>(
			"SELECT contextual_translation_json FROM openspeak_messages WHERE id = ?",
			messageId,
		)
		.toArray()[0];
	if (!row?.contextual_translation_json) {
		return null;
	}
	try {
		return JSON.parse(row.contextual_translation_json) as ContextualTranslation;
	} catch {
		return null;
	}
}

export function saveContextualTranslation(
	sql: SqlStorage,
	messageId: string,
	result: ContextualTranslation,
): void {
	sql.exec(
		"UPDATE openspeak_messages SET contextual_translation_json = ? WHERE id = ?",
		JSON.stringify(result),
		messageId,
	);
}

/**
 * Fast heuristic: if the target language uses a non-Latin script (Japanese, Korean,
 * Chinese, Hindi, Arabic, Russian) and the learner's utterance contains ZERO Latin
 * letters (A-Z), it is already purely in target script and needs no translation.
 */
export function isDefinitelyAlreadyTargetScript(
	text: string,
	targetLanguageKey: string | null,
): boolean {
	if (!targetLanguageKey || !NON_LATIN_LANGUAGE_KEYS.has(targetLanguageKey)) {
		return false;
	}
	const trimmed = text.trim();
	if (!trimmed) {
		return true;
	}
	return !/[A-Za-z]/.test(trimmed);
}

export function buildTranslatorSystemInstructions(
	targetLanguage: string,
	nativeLanguage: string,
	cefr: CefrLevel,
): string {
	return [
		`You are OpenSpeak's in-context spoken translation specialist for ${targetLanguage}.`,
		`You have been forked directly from the live voice conversation between a learner (native language: ${nativeLanguage}, current ${targetLanguage} level: ${cefr}) and their ${targetLanguage} tutor.`,
		`Your job is to inspect the learner's latest utterance at the end of the conversation:`,
		`1. Decide whether the learner spoke in ${nativeLanguage}/English OR mixed ${nativeLanguage} words into ${targetLanguage} (code-switching). If they already spoke completely and naturally in ${targetLanguage}, set needsTranslation=false and translation="".`,
		`2. If needsTranslation=true, craft the MOST SNATCHED, idiomatic, 100%-in-context spoken ${targetLanguage} rendering of what they meant right here in this exact conversation — NOT stiff literal translation!`,
		`   - Resolve every pronoun, referent, grammatical gender, and number from the preceding turns (e.g. if the tutor just asked about "la taza", "the other one" MUST be feminine "la otra", never generic "el otro").`,
		`   - Match the exact conversational register and politeness level already active in the chat (e.g. casual tú vs usted, Japanese desu/masu vs casual, Korean jondaetmal vs banmal).`,
		`   - Make it natural, punchy, and effortless to speak aloud right now (tailored to ${cefr}: idiomatic and authentic, never textbook-clunky).`,
		`   - Optionally add a tiny naturalNote (<= 8 words in ${nativeLanguage}) ONLY when a gender/register/idiom choice is especially helpful (e.g. "feminine 'la otra' for la taza" or "casual spoken phrasing").`,
		`3. You MUST finish in a single step by calling ${COMMIT_TRANSLATION_TOOL_NAME}.`,
	].join("\n");
}

function renderTranslatorContextSection(sql: SqlStorage): string | undefined {
	const msgId = getMetaValue(sql, "active_translate_message_id");
	const targetLang =
		getMetaValue(sql, "active_translate_language") ?? getMetaValue(sql, "learning_language");
	if (!msgId || !targetLang) {
		return undefined;
	}

	const langKey = normalizeLanguageKey(targetLang);
	const profile = getLearnerProfile(sql);
	const prof = langKey ? getProficiency(sql, langKey) : null;
	const activeSceneRaw = getMetaValue(sql, "active_scene");
	const memoryRaw = getMetaValue(sql, "memory");

	let sceneSummary = "";
	if (activeSceneRaw) {
		try {
			const scene = JSON.parse(activeSceneRaw) as {
				title?: string;
				items?: Array<{ targetWord?: string; translation?: string }>;
			};
			if (scene.title) {
				const itemWords = (scene.items ?? [])
					.slice(0, 6)
					.map((i) => `${i.targetWord ?? ""} (${i.translation ?? ""})`)
					.join(", ");
				sceneSummary = `Active visual scene: "${scene.title}"${itemWords ? ` [${itemWords}]` : ""}`;
			}
		} catch {
			// ignore
		}
	}

	let memorySummary = "";
	if (memoryRaw) {
		try {
			const mem = JSON.parse(memoryRaw) as { summary?: string };
			if (mem.summary?.trim()) {
				memorySummary = `Earlier conversation memory: ${mem.summary.trim()}`;
			}
		} catch {
			// ignore
		}
	}

	const lines = [
		"<translation_context>",
		`messageId: ${msgId}`,
		`targetLanguage: ${targetLang}`,
		`nativeLanguage: ${profile.nativeLanguage || "English"}`,
		`learnerCefr: ${prof?.cefr ?? "A1"}`,
		...(profile.occupation ? [`learnerOccupation: ${profile.occupation}`] : []),
		...(profile.interests.length > 0
			? [`learnerInterests: ${profile.interests.slice(0, 6).join(", ")}`]
			: []),
		...(sceneSummary ? [sceneSummary] : []),
		...(memorySummary ? [memorySummary] : []),
		"</translation_context>",
	];
	return lines.join("\n");
}

export interface TranslatorExtensionDeps {
	sql: SqlStorage;
	now?: () => number;
}

export function createTranslatorExtension(deps: TranslatorExtensionDeps): Extension {
	const translatorSection = section("translation_context", (input) => {
		const hasTool = input.agent.tools.some((tool) => tool.name === COMMIT_TRANSLATION_TOOL_NAME);
		if (!hasTool) {
			return undefined;
		}
		return renderTranslatorContextSection(deps.sql);
	});

	const commitTranslationTool = defineTool({
		name: COMMIT_TRANSLATION_TOOL_NAME,
		description:
			"Commit the in-context spoken translation (or mark needsTranslation=false if the learner already spoke pure target language) and terminate the translation fork.",
		replay: "safe",
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["needsTranslation", "translation", "naturalNote"],
			properties: {
				needsTranslation: {
					type: "boolean",
					description:
						"True if the learner spoke in their native/source language or mixed source-language words; false if they already spoke naturally in the target language.",
				},
				translation: {
					type: "string",
					description:
						"The snatched, native-sounding, in-context target-language rendering of what the learner meant. Empty string if needsTranslation is false.",
				},
				naturalNote: {
					type: "string",
					description:
						"Optional <= 8 word tip in the learner's native language explaining a key register, gender, or idiomatic choice. Empty string if none needed.",
				},
			},
		},
		execute: async (rawArgs) => {
			const obj =
				rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
			const needsTranslation = Boolean(obj.needsTranslation);
			const translation = typeof obj.translation === "string" ? obj.translation.trim() : "";
			const naturalNote = typeof obj.naturalNote === "string" ? obj.naturalNote.trim() : "";

			const messageId = getMetaValue(deps.sql, "active_translate_message_id") ?? "";
			const targetLanguage =
				getMetaValue(deps.sql, "active_translate_language") ??
				getMetaValue(deps.sql, "learning_language") ??
				"";
			const now = (deps.now ?? Date.now)();

			const committed: ContextualTranslation = {
				needsTranslation: needsTranslation && translation.length > 0,
				targetLanguage,
				translation: needsTranslation ? translation : "",
				...(naturalNote ? { naturalNote } : {}),
				createdAt: now,
			};

			if (messageId) {
				saveContextualTranslation(deps.sql, messageId, committed);
			}

			return {
				output: [{ type: "text", text: "Contextual translation committed." }],
				details: {
					messageId,
					needsTranslation: committed.needsTranslation,
					translation: committed.translation,
					naturalNote: committed.naturalNote ?? "",
				},
				control: { terminate: true },
			};
		},
	});

	return defineExtension({
		name: TRANSLATOR_EXTENSION_NAME,
		tools: [commitTranslationTool],
		sections: [translatorSection],
	});
}

export interface TranslateTurnViaForkParams {
	sql: SqlStorage;
	harness: Harness;
	rootConv: Conversation;
	translatorExtension: Extension;
	modelId: string;
	messageId: string;
	textFallback?: string;
	targetLanguage?: string | null;
	armAlarm?: (wake: Wake) => Promise<void>;
	now?: number;
}

export interface TranslateTurnViaForkResult {
	contextualTranslation: ContextualTranslation;
	cached: boolean;
	forkConversationId?: number;
}

/**
 * Forks `#rootConv` at the exact entry of `messageId`, inheriting the full live
 * conversation context without mutating `#rootConv`, and runs the single-turn
 * `openspeak.translator` agent to produce a snatched, in-context translation.
 */
export async function translateTurnViaFork(
	params: TranslateTurnViaForkParams,
): Promise<TranslateTurnViaForkResult> {
	const now = params.now ?? Date.now();
	const existing = getStoredContextualTranslation(params.sql, params.messageId);
	if (existing) {
		return { contextualTranslation: existing, cached: true };
	}

	const activeLang =
		params.targetLanguage?.trim() || getMetaValue(params.sql, "learning_language") || "";
	const langKey = normalizeLanguageKey(activeLang);
	if (!langKey) {
		return {
			contextualTranslation: {
				needsTranslation: false,
				targetLanguage: "",
				translation: "",
				createdAt: now,
			},
			cached: false,
		};
	}

	const targetDisplay = activeLang || defaultLanguageDisplayName(langKey);

	let row = params.sql
		.exec<ShadowTurnRow>(
			`SELECT id, role, text, timestamp, language_key, pi_entry_id, contextual_translation_json
			 FROM openspeak_messages WHERE id = ?`,
			params.messageId,
		)
		.toArray()[0];

	if (!row && params.textFallback?.trim()) {
		// Ensure message exists in SQLite if client requested translation right on finalization
		params.sql.exec(
			`INSERT INTO openspeak_messages (id, role, text, timestamp, language_key)
			 VALUES (?, 'user', ?, ?, ?)
			 ON CONFLICT(id) DO NOTHING`,
			params.messageId,
			params.textFallback.trim(),
			now,
			langKey,
		);
		row = params.sql
			.exec<ShadowTurnRow>(
				`SELECT id, role, text, timestamp, language_key, pi_entry_id, contextual_translation_json
				 FROM openspeak_messages WHERE id = ?`,
				params.messageId,
			)
			.toArray()[0];
	}

	if (!row || !row.text.trim()) {
		return {
			contextualTranslation: {
				needsTranslation: false,
				targetLanguage: targetDisplay,
				translation: "",
				createdAt: now,
			},
			cached: false,
		};
	}

	// Fast 0-LLM skip for pure non-Latin target script turns (e.g. pure Japanese/Korean)
	if (isDefinitelyAlreadyTargetScript(row.text, langKey)) {
		const skipped: ContextualTranslation = {
			needsTranslation: false,
			targetLanguage: targetDisplay,
			translation: "",
			createdAt: now,
		};
		saveContextualTranslation(params.sql, params.messageId, skipped);
		return { contextualTranslation: skipped, cached: false };
	}

	// Ensure recent history + this exact message are present in the root pi-durable shadow conversation
	await ensureRecentHistoryInRootConv(params.sql, params.rootConv, params.modelId, 24);
	let entryId: EntryId | null =
		typeof row.pi_entry_id === "number" && row.pi_entry_id > 0
			? (row.pi_entry_id as EntryId)
			: null;

	if (entryId === null) {
		entryId = await appendShadowTurnToRootConv(params.sql, params.rootConv, params.modelId, {
			id: row.id,
			role: row.role === "assistant" ? "assistant" : "user",
			text: row.text,
			timestamp: row.timestamp,
			languageKey: row.language_key ?? langKey,
		});
	}

	if (entryId === null) {
		return {
			contextualTranslation: {
				needsTranslation: false,
				targetLanguage: targetDisplay,
				translation: "",
				createdAt: now,
			},
			cached: false,
		};
	}

	const profile = getLearnerProfile(params.sql);
	const prof = getProficiency(params.sql, langKey);
	const nativeLang = profile.nativeLanguage || "English";
	const cefr: CefrLevel = prof?.cefr ?? "A1";

	setMetaValue(params.sql, "active_translate_message_id", params.messageId);
	setMetaValue(params.sql, "active_translate_language", targetDisplay);

	// Fork `#rootConv` directly at `entryId` so the translator agent inherits the FULL live conversation!
	const fork = await params.rootConv.fork(
		entryId,
		{
			ownership: { kind: "ownerless" },
			agent: {
				model: { provider: "openai", modelId: params.modelId },
				thinkingLevel: "low",
				extensions: [params.translatorExtension],
				instructions: buildTranslatorSystemInstructions(targetDisplay, nativeLang, cefr),
				maxTurns: 2,
			},
		},
		BACKGROUND_CONTEXT,
	);

	const triggerPrompt = [
		`Evaluate the learner's latest utterance right above ("${row.text.trim()}") in the full context of this conversation.`,
		`If they spoke in ${nativeLang} or mixed ${nativeLang} words, produce the most natural, snatched spoken ${targetDisplay} version of what they meant right here, then call ${COMMIT_TRANSLATION_TOOL_NAME}.`,
		`If they already spoke purely and naturally in ${targetDisplay}, call ${COMMIT_TRANSLATION_TOOL_NAME} with needsTranslation=false.`,
	].join(" ");

	const submission = await fork.submit(
		{
			type: "input",
			content: [{ type: "text", text: triggerPrompt }],
		},
		BACKGROUND_CONTEXT,
	);

	params.harness.resume();
	if (params.armAlarm) {
		await params.armAlarm(params.harness.wake());
	}

	await submission.wait(BACKGROUND_CONTEXT);

	const committed = getStoredContextualTranslation(params.sql, params.messageId);
	if (committed) {
		return {
			contextualTranslation: committed,
			cached: false,
			forkConversationId: Number(fork.id),
		};
	}

	// Fallback if model exited without calling tool
	const fallback: ContextualTranslation = {
		needsTranslation: false,
		targetLanguage: targetDisplay,
		translation: "",
		createdAt: now,
	};
	return {
		contextualTranslation: fallback,
		cached: false,
		forkConversationId: Number(fork.id),
	};
}

function hashCacheKey(input: string): string {
	let h1 = 0xdeadbeef ^ input.length;
	let h2 = 0x41c6ce57 ^ input.length;
	for (let i = 0; i < input.length; i += 1) {
		const ch = input.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

export function pruneTtsCache(sql: SqlStorage, keepLatest = DEFAULT_TTS_CACHE_LIMIT): number {
	const limit = Math.max(0, Math.floor(keepLatest));
	const rows = sql
		.exec<{ cache_key: string }>(
			"SELECT cache_key FROM openspeak_tts_cache ORDER BY created_at DESC",
		)
		.toArray();
	if (rows.length <= limit) {
		return 0;
	}
	const stale = rows.slice(limit);
	for (const row of stale) {
		sql.exec("DELETE FROM openspeak_tts_cache WHERE cache_key = ?", row.cache_key);
	}
	return stale.length;
}

export interface SynthesizePhraseAudioOptions {
	sql: SqlStorage;
	apiKey: string;
	baseUrl: string;
	ttsModel: string;
	text: string;
	language: string;
	cefr?: CefrLevel;
	now?: number;
	fetchFn?: typeof fetch;
}

export interface SynthesizePhraseAudioResult {
	audioBytes: Uint8Array;
	mimeType: string;
	cached: boolean;
	model?: string;
}

export async function synthesizePhraseAudio(
	options: SynthesizePhraseAudioOptions,
): Promise<SynthesizePhraseAudioResult> {
	initTranslatorTables(options.sql);
	const cleanText = options.text.trim();
	if (!cleanText) {
		throw new Error("Text is required for speech synthesis.");
	}
	const displayLanguage = options.language.trim() || "Spanish";
	const langKey = normalizeLanguageKey(displayLanguage) ?? "general";
	const cefr: CefrLevel = options.cefr ?? "A2";
	const resolvedModel = options.ttsModel?.trim() || DEFAULT_REALTIME_TTS_MODEL;
	// v3 cache key invalidates legacy deprecated TTS clips and caches native gpt-realtime-2.1-mini WAVs
	const cacheKey = hashCacheKey(`v3-rt21mini|${resolvedModel}|${langKey}|${cefr}|${cleanText}`);
	const now = options.now ?? Date.now();

	const cachedRow = options.sql
		.exec<TtsCacheRow>(
			"SELECT mime_type, audio_bytes, size_bytes FROM openspeak_tts_cache WHERE cache_key = ?",
			cacheKey,
		)
		.toArray()[0];

	if (cachedRow?.audio_bytes && cachedRow.size_bytes > 0) {
		return {
			audioBytes: new Uint8Array(cachedRow.audio_bytes),
			mimeType: cachedRow.mime_type || "audio/wav",
			cached: true,
			model: `cache:${resolvedModel}`,
		};
	}

	const voiceConfig = resolveTtsVoiceForLanguage(displayLanguage, cefr);
	const synthesized = await synthesizeViaRealtimeWebSocket({
		apiKey: options.apiKey,
		baseUrl: options.baseUrl,
		model: resolvedModel,
		text: cleanText,
		language: displayLanguage,
		cefr,
		style: "phrase",
		timeoutMs: 14_000,
		fetchFn: options.fetchFn,
	});

	const wavBytes = synthesized.audioBytes;
	const exactBuffer = wavBytes.buffer.slice(
		wavBytes.byteOffset,
		wavBytes.byteOffset + wavBytes.byteLength,
	);
	options.sql.exec(
		`INSERT INTO openspeak_tts_cache (cache_key, language_key, text, mime_type, audio_bytes, size_bytes, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(cache_key) DO UPDATE SET
		   mime_type = excluded.mime_type,
		   audio_bytes = excluded.audio_bytes,
		   size_bytes = excluded.size_bytes,
		   created_at = excluded.created_at`,
		cacheKey,
		langKey,
		cleanText,
		synthesized.mimeType,
		exactBuffer,
		wavBytes.byteLength,
		now,
	);
	pruneTtsCache(options.sql, DEFAULT_TTS_CACHE_LIMIT);

	return {
		audioBytes: wavBytes,
		mimeType: synthesized.mimeType,
		cached: false,
		model: `${synthesized.model}:${voiceConfig.voice}`,
	};
}
