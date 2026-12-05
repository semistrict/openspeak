import { DurableObject, env } from "cloudflare:workers";
import { BouncerClient, DEFAULT_BOUNCER_ISSUER } from "@bouncer/client";
import { newWorkersRpcResponse, RpcTarget } from "capnweb";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
	AssistantEntry,
	createRegistry,
	Harness,
	type Conversation,
	type ConversationId,
	type Extension,
	type Wake,
} from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { AuthDO, type InviteRow } from "./auth/AuthDO.ts";
import {
	mintBouncerSession,
	signPkceCookie,
	toDeviceLoginStart,
	verifyPkceCookie,
} from "./auth/bouncer.ts";
import { verifyJwt, type AuthJwtClaims } from "./auth/crypto.ts";
import {
	buildRangeAudioResponse,
	generateListeningBriefing,
	listBriefings,
	markBriefingListened,
	readBriefingAudio,
} from "./pedagogy/briefingGenerator.ts";
import {
	createProficiencyExtension,
	ensureAssessorConversation,
	recordUserTurnAndMaybeAssess,
	runAssessmentNow,
} from "./pedagogy/proficiencyAgent.ts";
import {
	bumpPedagogyVersion,
	defaultLanguageDisplayName,
	getLearnerProfile,
	getPedagogySnapshot,
	getPedagogyVersion,
	getProficiency,
	initPedagogyTables,
	listProficiencies,
	normalizeLanguageKey,
	patchLearnerProfile,
	resetAllPedagogy,
} from "./pedagogy/schema.ts";
import {
	captureLexicalItem,
	detectAndRecordProductionMatches,
	getDueLexicalItems,
	markLexicalItemsInjected,
} from "./pedagogy/srsStore.ts";
import {
	appendShadowTurnToRootConv,
	createTranslatorExtension,
	initTranslatorTables,
	synthesizePhraseAudio,
	translateTurnViaFork,
} from "./pedagogy/translatorAgent.ts";
import type {
	AmbientContextState,
	AmbientUtterance,
	CefrLevel,
	ContextualTranslation,
	ConversationMemory,
	LanguageProficiency,
	LearnerProfile,
	LearnerProfilePatch,
	LearningScene,
	LexicalItem,
	LexicalSource,
	ListeningBriefing,
	OpenSpeakState,
	PedagogySnapshot,
	PhraseMapping,
	StoredMessage,
} from "./types.ts";

export { AuthDO };

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization, X-OpenAI-Api-Key, X-OpenSpeak-Session",
};

const DEFAULT_MEMORY: ConversationMemory = {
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

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"Content-Type": "application/json",
			...CORS_HEADERS,
		},
	});
}

function errorResponse(message: string, status = 500): Response {
	return jsonResponse({ error: message }, status);
}

function buildAmbientSystemInstructions(targetLanguage: string | null): string {
	return [
		"You are OpenSpeak's durable ambient conversation analyst.",
		"Lines prefixed with [Ambient ...] are passive overheard transcripts from a TV show, movie, or room conversation.",
		"Keep track of who is talking, the plot, slang, idioms, and cultural context across the overheard lines.",
		"When the user asks a question, answer clearly, concisely, and warmly in English (2-4 sentences).",
		targetLanguage
			? `The user is learning ${targetLanguage}. Quote helpful ${targetLanguage} phrases from the overheard transcript with plain-English explanations when relevant.`
			: "Quote specific phrases from the overheard transcript and explain any idioms or nuances.",
		"If the ambient transcript does not contain enough information to answer, say so honestly.",
	].join(" ");
}

function extractAssistantText(content: unknown): string {
	if (typeof content === "string") {
		return content.trim();
	}
	if (!Array.isArray(content)) {
		return "";
	}
	const parts: string[] = [];
	for (const block of content) {
		if (
			block &&
			typeof block === "object" &&
			"type" in block &&
			(block as { type?: string }).type === "text" &&
			"text" in block &&
			typeof (block as { text?: unknown }).text === "string"
		) {
			parts.push((block as { text: string }).text);
		}
	}
	return parts.join("").trim();
}

export class OpenSpeakDO extends DurableObject<Env> {
	#harness!: Harness;
	#rootConv!: Conversation;
	#ambientConv!: Conversation;
	#assessorConv!: Conversation;
	#proficiencyExt!: Extension;
	#translatorExt!: Extension;
	#requestApiKey: string | undefined;
	#sessionId = "default";

	constructor(ctx: DurableObjectState, doEnv: Env) {
		super(ctx, doEnv);
		void ctx.blockConcurrencyWhile(async () => {
			this.#initTables();
			initPedagogyTables(this.ctx.storage.sql);
			initTranslatorTables(this.ctx.storage.sql);

			const fallback = Date.now() + 60_000;
			const currentAlarm = await ctx.storage.getAlarm();
			if (currentAlarm === null || currentAlarm > fallback) {
				await ctx.storage.setAlarm(fallback);
			}

			const storage = await openDurableObjectSqliteStorage(ctx.storage, { prefix: "pi_" });
			const onWake = (wake: Wake) => {
				void this.#armAlarm(wake).catch(() => ctx.abort("Alarm write failed"));
			};

			const registry = createRegistry();
			this.#proficiencyExt = createProficiencyExtension({ sql: this.ctx.storage.sql });
			this.#translatorExt = createTranslatorExtension({ sql: this.ctx.storage.sql });
			registry.install(this.#proficiencyExt);
			registry.install(this.#translatorExt);

			this.#harness = await Harness.open(
				storage,
				{
					models: () => this.#createModels(),
					registry,
					onWake,
				},
				BACKGROUND_CONTEXT,
			);

			const modelId = this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol";
			this.#rootConv = await this.#harness.root(BACKGROUND_CONTEXT, {
				agent: {
					model: { provider: "openai", modelId },
					extensions: [],
					instructions:
						"You are OpenSpeak's durable language-learning memory steward. Preserve concise learner progress, vocabulary, and conversation context.",
				},
			});

			this.#ambientConv = await this.#ensureAmbientConversation(modelId);
			this.#assessorConv = await ensureAssessorConversation(
				this.#harness,
				this.ctx.storage.sql,
				modelId,
			);
			await this.#assessorConv.configure(
				{ extensions: [this.#proficiencyExt] },
				BACKGROUND_CONTEXT,
			);
			await this.#armAlarm(this.#harness.wake());
			this.#harness.resume();
		});
	}

	#getResetAfterMinutes(): number {
		const parsed = Number.parseInt(this.env.OPENSPEAK_AMBIENT_RESET_MINUTES || "60", 10);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 60;
	}

	#getAssessEveryNTurns(): number {
		const parsed = Number.parseInt(this.env.OPENSPEAK_ASSESS_EVERY_N_TURNS || "6", 10);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 6;
	}

	#getBaseUrl(): string {
		return (this.env.OPENAI_API_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
	}

	#resolveApiKey(apiKeyOverride?: string): string {
		const trimmedOverride = apiKeyOverride?.trim();
		if (trimmedOverride) {
			this.#requestApiKey = trimmedOverride;
			return trimmedOverride;
		}
		if (this.#requestApiKey) {
			return this.#requestApiKey;
		}
		return this.env.OPENAI_API_KEY?.trim() ?? "";
	}

	#createModels() {
		const models = createModels({
			authContext: {
				env: async (name: string) => {
					if (name === "OPENAI_API_KEY") {
						const key = this.#resolveApiKey();
						return key || undefined;
					}
					return undefined;
				},
				fileExists: async () => false,
			},
		});
		models.setProvider(openaiProvider());
		return models;
	}

	#initTables(): void {
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS openspeak_meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS openspeak_messages (
				id TEXT PRIMARY KEY,
				role TEXT NOT NULL,
				text TEXT NOT NULL,
				timestamp INTEGER NOT NULL,
				kind TEXT,
				phrases_json TEXT,
				full_translation TEXT
			);
			CREATE INDEX IF NOT EXISTS idx_openspeak_messages_ts
				ON openspeak_messages (timestamp ASC);
			CREATE TABLE IF NOT EXISTS openspeak_ambient (
				id TEXT PRIMARY KEY,
				text TEXT NOT NULL,
				timestamp INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_openspeak_ambient_ts
				ON openspeak_ambient (timestamp ASC);
		`);
	}

	#getMeta(key: string): string | null {
		const rows = this.ctx.storage.sql
			.exec<{ value: string }>("SELECT value FROM openspeak_meta WHERE key = ?", key)
			.toArray();
		return rows[0]?.value ?? null;
	}

	#setMeta(key: string, value: string): void {
		this.ctx.storage.sql.exec(
			"INSERT INTO openspeak_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			key,
			value,
		);
	}

	#deleteMeta(key: string): void {
		this.ctx.storage.sql.exec("DELETE FROM openspeak_meta WHERE key = ?", key);
	}

	async #ensureAmbientConversation(modelId: string): Promise<Conversation> {
		const savedIdRaw = this.#getMeta("ambient_conversation_id");
		if (savedIdRaw) {
			const parsedId = Number(savedIdRaw);
			if (Number.isFinite(parsedId)) {
				const existing = await this.#harness.conversation(
					parsedId as ConversationId,
					BACKGROUND_CONTEXT,
				);
				if (existing) {
					return existing;
				}
			}
		}

		const learningLanguage = this.#getMeta("learning_language");
		const created = await this.#harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: {
					model: { provider: "openai", modelId },
					extensions: [],
					instructions: buildAmbientSystemInstructions(learningLanguage),
				},
			},
			BACKGROUND_CONTEXT,
		);
		this.#setMeta("ambient_conversation_id", String(created.id));
		return created;
	}

	#getAmbientState(): AmbientContextState {
		const rows = this.ctx.storage.sql
			.exec<{ id: string; text: string; timestamp: number }>(
				"SELECT id, text, timestamp FROM openspeak_ambient ORDER BY timestamp ASC LIMIT 240",
			)
			.toArray();
		const utterances: AmbientUtterance[] = rows.map((row) => ({
			id: row.id,
			text: row.text,
			timestamp: row.timestamp,
		}));
		const lastHeardRaw = this.#getMeta("ambient_last_heard_at");
		const startedRaw = this.#getMeta("ambient_started_at");
		const resetCountRaw = this.#getMeta("ambient_reset_count");
		return {
			utterances,
			summary: this.#getMeta("ambient_summary") ?? "",
			lastHeardAt: lastHeardRaw ? Number(lastHeardRaw) : null,
			startedAt: startedRaw ? Number(startedRaw) : null,
			resetCount: resetCountRaw ? Number(resetCountRaw) : 0,
			resetAfterMinutes: this.#getResetAfterMinutes(),
			ambientConversationId: this.#ambientConv ? Number(this.#ambientConv.id) : undefined,
		};
	}

	#getAmbientResetDeadline(): number | undefined {
		const lastHeardRaw = this.#getMeta("ambient_last_heard_at");
		if (!lastHeardRaw) {
			return undefined;
		}
		const lastHeardAt = Number(lastHeardRaw);
		if (!Number.isFinite(lastHeardAt)) {
			return undefined;
		}
		return lastHeardAt + this.#getResetAfterMinutes() * 60_000;
	}

	async #armAlarm(wake: Wake): Promise<void> {
		const candidates: number[] = [];
		if (wake.active) {
			candidates.push(Date.now() + 60_000);
		}
		if (wake.at !== undefined) {
			candidates.push(wake.at);
		}
		const ambientDeadline = this.#getAmbientResetDeadline();
		if (ambientDeadline !== undefined) {
			candidates.push(ambientDeadline);
		}

		if (candidates.length === 0) {
			await this.ctx.storage.deleteAlarm();
			return;
		}
		const nextAt = Math.min(...candidates);
		await this.ctx.storage.setAlarm(nextAt);
	}

	async #resetAmbientIfExpired(nowMs = Date.now()): Promise<boolean> {
		const deadline = this.#getAmbientResetDeadline();
		if (deadline === undefined || nowMs < deadline) {
			return false;
		}
		await this.#resetAmbientContext("inactivity_timeout");
		return true;
	}

	async #resetAmbientContext(_reason: string): Promise<void> {
		this.ctx.storage.sql.exec("DELETE FROM openspeak_ambient");
		this.#deleteMeta("ambient_last_heard_at");
		this.#deleteMeta("ambient_started_at");
		this.#deleteMeta("ambient_summary");
		const prevCount = Number(this.#getMeta("ambient_reset_count") ?? "0");
		this.#setMeta("ambient_reset_count", String(prevCount + 1));

		await this.#ambientConv.reset(undefined, BACKGROUND_CONTEXT);
		await this.#armAlarm(this.#harness.wake());
	}

	override async alarm(): Promise<void> {
		await this.#resetAmbientIfExpired(Date.now());
		await this.#armAlarm({ ...this.#harness.wake(), active: true });
		this.#harness.resume();
	}

	#buildState(): OpenSpeakState {
		const rows = this.ctx.storage.sql
			.exec<{
				id: string;
				role: string;
				text: string;
				timestamp: number;
				kind: string | null;
				phrases_json: string | null;
				full_translation: string | null;
				contextual_translation_json: string | null;
			}>(
				"SELECT id, role, text, timestamp, kind, phrases_json, full_translation, contextual_translation_json FROM openspeak_messages ORDER BY timestamp ASC LIMIT 250",
			)
			.toArray();

		const messages: StoredMessage[] = rows.map((row) => ({
			id: row.id,
			role: row.role as StoredMessage["role"],
			text: row.text,
			timestamp: row.timestamp,
			kind: (row.kind as StoredMessage["kind"]) ?? undefined,
			phrases: row.phrases_json ? (JSON.parse(row.phrases_json) as PhraseMapping[]) : undefined,
			fullTranslation: row.full_translation ?? undefined,
			contextualTranslation: row.contextual_translation_json
				? (JSON.parse(row.contextual_translation_json) as ContextualTranslation)
				: undefined,
		}));

		const activeSceneRaw = this.#getMeta("active_scene");
		const memoryRaw = this.#getMeta("memory");
		const learningLanguage = this.#getMeta("learning_language");
		const activeVoice =
			this.#getMeta("active_voice") ?? this.env.OPENAI_REALTIME_VOICE ?? "marin";
		const pedagogy = getPedagogySnapshot(this.ctx.storage.sql, {
			languageKey: learningLanguage,
		});

		return {
			sessionId: this.#sessionId,
			learningLanguage,
			activeVoice,
			messages,
			activeScene: activeSceneRaw ? (JSON.parse(activeSceneRaw) as LearningScene) : null,
			memory: memoryRaw
				? { ...DEFAULT_MEMORY, ...(JSON.parse(memoryRaw) as Partial<ConversationMemory>) }
				: { ...DEFAULT_MEMORY },
			ambient: this.#getAmbientState(),
			rootConversationId: Number(this.#rootConv.id),
			ambientConversationId: Number(this.#ambientConv.id),
			profile: pedagogy.profile,
			proficiencyByLanguage: pedagogy.proficiencyByLanguage,
			lexicalItems: pedagogy.lexicalItems,
			activeBriefing: pedagogy.activeBriefing,
			pedagogyVersion: pedagogy.pedagogyVersion,
		};
	}

	async #runStructuredChatInternal(
		body: {
			model?: string;
			systemPrompt?: string;
			userPrompt?: string;
			schemaJson?: string;
			messageId?: string;
		},
		options: { wrapAnswer?: boolean; persistPhrases?: boolean } = {},
		apiKeyOverride?: string,
	): Promise<string> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error(
				"OPENAI_API_KEY is not configured on the Cloudflare Worker (or pass X-OpenAI-Api-Key).",
			);
		}

		const parsedSchema = body.schemaJson
			? (JSON.parse(body.schemaJson) as Record<string, unknown>)
			: undefined;
		const resolvedModel = body.model || this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol";
		const response = await fetch(`${this.#getBaseUrl()}/chat/completions`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				model: resolvedModel,
				...(resolvedModel.startsWith("gpt-5") || resolvedModel.startsWith("gpt-6")
					? { reasoning_effort: "low" }
					: {}),
				messages: [
					{ role: "system", content: body.systemPrompt ?? "" },
					{ role: "user", content: body.userPrompt ?? "" },
				],
				response_format: parsedSchema
					? { type: "json_schema", json_schema: parsedSchema }
					: undefined,
			}),
		});

		const payload = (await response.json()) as {
			choices?: Array<{ message?: { content?: string | null } }>;
			error?: { message?: string };
		};

		if (!response.ok) {
			throw new Error(payload.error?.message ?? `OpenAI request failed (${response.status})`);
		}

		const content = payload.choices?.[0]?.message?.content;
		if (!content) {
			throw new Error("OpenAI returned empty content.");
		}

		if (options.persistPhrases && body.messageId) {
			try {
				const parsed = JSON.parse(content) as {
					phrases?: PhraseMapping[];
					fullTranslation?: string;
				};
				if (Array.isArray(parsed.phrases)) {
					this.ctx.storage.sql.exec(
						"UPDATE openspeak_messages SET phrases_json = ?, full_translation = ? WHERE id = ?",
						JSON.stringify(parsed.phrases),
						parsed.fullTranslation ?? null,
						body.messageId,
					);
				}
			} catch {
				// Best-effort phrase persistence
			}
		}

		if (options.wrapAnswer) {
			return JSON.stringify({ answer: content });
		}
		return content;
	}

	#setUserContext(userId?: string): void {
		const trimmed = userId?.trim();
		if (trimmed) {
			this.#sessionId = trimmed;
		}
	}

	// ---- Workers RPC methods (per-user SQLite Durable Object) ----

	async getState(userId?: string): Promise<OpenSpeakState> {
		this.#setUserContext(userId);
		await this.#resetAmbientIfExpired(Date.now());
		return this.#buildState();
	}

	async getPedagogy(): Promise<PedagogySnapshot> {
		return getPedagogySnapshot(this.ctx.storage.sql, {
			languageKey: this.#getMeta("learning_language"),
		});
	}

	async upsertMessage(
		msg: StoredMessage & { languageKey?: string },
		apiKeyOverride?: string,
	): Promise<{ ok: true; id: string; pedagogyVersion: number }> {
		if (!msg?.id || !msg?.role || typeof msg.text !== "string") {
			throw new Error("Invalid message payload.");
		}
		const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
		const activeLanguage = this.#getMeta("learning_language");
		const resolvedLangKey = normalizeLanguageKey(msg.languageKey ?? activeLanguage);

		this.ctx.storage.sql.exec(
			`INSERT INTO openspeak_messages (id, role, text, timestamp, kind, phrases_json, full_translation, language_key)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   text = excluded.text,
			   kind = COALESCE(excluded.kind, openspeak_messages.kind),
			   phrases_json = COALESCE(excluded.phrases_json, openspeak_messages.phrases_json),
			   full_translation = COALESCE(excluded.full_translation, openspeak_messages.full_translation),
			   language_key = COALESCE(excluded.language_key, openspeak_messages.language_key)`,
			msg.id,
			msg.role,
			msg.text,
			ts,
			msg.kind ?? null,
			msg.phrases ? JSON.stringify(msg.phrases) : null,
			msg.fullTranslation ?? null,
			resolvedLangKey,
		);

		if (msg.role === "user" || msg.role === "assistant") {
			await appendShadowTurnToRootConv(
				this.ctx.storage.sql,
				this.#rootConv,
				this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol",
				{
					id: msg.id,
					role: msg.role,
					text: msg.text,
					timestamp: ts,
					languageKey: resolvedLangKey,
				},
			);
		}

		if (msg.role === "user" && msg.text.trim().length > 0 && resolvedLangKey) {
			// Fast 0-LLM stealth FSRS-5 production check
			detectAndRecordProductionMatches(this.ctx.storage.sql, resolvedLangKey, msg.text, ts);

			// Non-blocking background pi-durable proficiency assessment when threshold reached
			await recordUserTurnAndMaybeAssess({
				sql: this.ctx.storage.sql,
				harness: this.#harness,
				assessorConv: this.#assessorConv,
				languageKey: resolvedLangKey,
				displayName: activeLanguage || defaultLanguageDisplayName(resolvedLangKey),
				assessEveryNTurns: this.#getAssessEveryNTurns(),
				hasApiKey: Boolean(this.#resolveApiKey(apiKeyOverride)),
				armAlarm: (wake) => this.#armAlarm(wake),
				now: ts,
			});
		}

		return {
			ok: true,
			id: msg.id,
			pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
		};
	}

	async updateMeta(
		body: {
			learningLanguage?: string | null;
			activeVoice?: string | null;
			activeSceneJson?: string | null;
			memory?: ConversationMemory;
		},
		userId?: string,
	): Promise<{ ok: true; state: OpenSpeakState; pedagogyVersion: number }> {
		this.#setUserContext(userId);
		if (body.learningLanguage !== undefined) {
			if (body.learningLanguage === null) {
				this.#deleteMeta("learning_language");
			} else {
				this.#setMeta("learning_language", body.learningLanguage);
			}
			await this.#ambientConv.configure(
				{ instructions: buildAmbientSystemInstructions(body.learningLanguage) },
				BACKGROUND_CONTEXT,
			);
		}
		if (body.activeVoice !== undefined) {
			if (body.activeVoice === null) {
				this.#deleteMeta("active_voice");
			} else {
				this.#setMeta("active_voice", body.activeVoice);
			}
		}
		if (body.activeSceneJson !== undefined) {
			if (body.activeSceneJson === null) {
				this.#deleteMeta("active_scene");
			} else {
				this.#setMeta("active_scene", body.activeSceneJson);
			}
		}
		if (body.memory !== undefined) {
			this.#setMeta("memory", JSON.stringify(body.memory));
		}

		return {
			ok: true,
			state: this.#buildState(),
			pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
		};
	}

	async clearState(
		options?: { resetPedagogy?: boolean },
		userId?: string,
	): Promise<{ ok: true; state: OpenSpeakState }> {
		this.#setUserContext(userId);
		this.ctx.storage.sql.exec("DELETE FROM openspeak_messages");
		this.#deleteMeta("active_scene");
		this.#deleteMeta("memory");
		await this.#rootConv.reset(undefined, BACKGROUND_CONTEXT);
		if (options?.resetPedagogy === true) {
			resetAllPedagogy(this.ctx.storage.sql);
			await this.#assessorConv.reset(undefined, BACKGROUND_CONTEXT);
		}
		return { ok: true, state: this.#buildState() };
	}

	async patchProfile(patch: LearnerProfilePatch): Promise<{
		ok: true;
		profile: LearnerProfile;
		proficiencyByLanguage: Record<string, LanguageProficiency>;
		pedagogyVersion: number;
	}> {
		const profile = patchLearnerProfile(this.ctx.storage.sql, patch);
		return {
			ok: true,
			profile,
			proficiencyByLanguage: listProficiencies(this.ctx.storage.sql),
			pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
		};
	}

	async assessProficiency(
		body: { languageKey?: string; language?: string; wait?: boolean },
		apiKeyOverride?: string,
	): Promise<{
		ok: true;
		queued: boolean;
		proficiency?: LanguageProficiency | null;
		pedagogyVersion: number;
	}> {
		const activeLanguage = body.language ?? this.#getMeta("learning_language");
		const result = await runAssessmentNow({
			sql: this.ctx.storage.sql,
			harness: this.#harness,
			assessorConv: this.#assessorConv,
			languageKey: body.languageKey ?? activeLanguage,
			displayName: activeLanguage ?? undefined,
			hasApiKey: Boolean(this.#resolveApiKey(apiKeyOverride)),
			armAlarm: (wake) => this.#armAlarm(wake),
			waitForCompletion: Boolean(body.wait),
		});
		return { ok: true, ...result };
	}

	async captureLexicalItem(body: {
		languageKey?: string;
		phrase?: string;
		translation?: string;
		literal?: string;
		contextSentence?: string;
		category?: string;
		source?: LexicalSource;
	}): Promise<{ ok: true; item: LexicalItem; isLapse: boolean; pedagogyVersion: number }> {
		const langKey = normalizeLanguageKey(body.languageKey ?? this.#getMeta("learning_language"));
		if (!langKey || !body.phrase?.trim() || !body.translation?.trim()) {
			throw new Error("languageKey, phrase, and translation are required.");
		}
		const result = captureLexicalItem(this.ctx.storage.sql, {
			languageKey: langKey,
			phrase: body.phrase.trim(),
			translation: body.translation.trim(),
			literal: body.literal,
			contextSentence: body.contextSentence,
			category: body.category,
			source: body.source ?? "phrase_hold",
		});
		return {
			ok: true,
			item: result.item,
			isLapse: result.isLapse,
			pedagogyVersion: result.pedagogyVersion,
		};
	}

	async getDueLexicalItems(params: {
		languageKey?: string | null;
		limit?: number;
		markInjected?: boolean;
	}): Promise<{ items: LexicalItem[] }> {
		const langKey = normalizeLanguageKey(
			params.languageKey ?? this.#getMeta("learning_language"),
		);
		if (!langKey) {
			return { items: [] };
		}
		const rawLimit = typeof params.limit === "number" ? params.limit : 3;
		const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(20, rawLimit) : 3;
		const items = getDueLexicalItems(this.ctx.storage.sql, langKey, Date.now(), limit);
		if (params.markInjected && items.length > 0) {
			markLexicalItemsInjected(
				this.ctx.storage.sql,
				items.map((item) => item.id),
				Date.now(),
			);
		}
		return { items };
	}

	async generateBriefing(
		body: {
			language?: string;
			languageKey?: string;
			topic?: string;
			seriesTag?: string;
			islandId?: string;
		},
		apiKeyOverride?: string,
	): Promise<{ ok: true; briefing: ListeningBriefing; pedagogyVersion: number }> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const activeLanguage = this.#getMeta("learning_language");
		const langKey = normalizeLanguageKey(body.languageKey ?? body.language ?? activeLanguage);
		if (!langKey) {
			throw new Error("Set a learning language before generating a briefing.");
		}
		const language = body.language?.trim() || activeLanguage || defaultLanguageDisplayName(langKey);
		const profile = getLearnerProfile(this.ctx.storage.sql);
		const proficiency = getProficiency(this.ctx.storage.sql, langKey);
		const dueItems = getDueLexicalItems(this.ctx.storage.sql, langKey, Date.now(), 4);

		const briefing = await generateListeningBriefing({
			sql: this.ctx.storage.sql,
			apiKey,
			baseUrl: this.#getBaseUrl(),
			subagentModel: this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol",
			ttsModel: this.env.OPENAI_TTS_MODEL || "gpt-realtime-2.1-mini",
			language,
			languageKey: langKey,
			profile,
			proficiency,
			dueItems,
			topic: body.topic,
			seriesTag: body.seriesTag,
			islandId: body.islandId,
		});
		const pedagogyVersion = bumpPedagogyVersion(this.ctx.storage.sql);
		return { ok: true, briefing, pedagogyVersion };
	}

	async listBriefings(params?: {
		languageKey?: string | null;
		limit?: number;
	}): Promise<{ briefings: ListeningBriefing[] }> {
		const langKey = normalizeLanguageKey(params?.languageKey);
		const rawLimit = typeof params?.limit === "number" ? params.limit : 20;
		const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, rawLimit) : 20;
		const briefings = listBriefings(this.ctx.storage.sql, langKey, limit);
		return { briefings };
	}

	async markBriefingListened(
		briefingId: string,
	): Promise<{ ok: boolean; listenedAt: number | null; pedagogyVersion: number }> {
		const result = markBriefingListened(this.ctx.storage.sql, briefingId, Date.now());
		const pedagogyVersion = result.ok
			? bumpPedagogyVersion(this.ctx.storage.sql)
			: getPedagogyVersion(this.ctx.storage.sql);
		return {
			ok: result.ok,
			listenedAt: result.listenedAt,
			pedagogyVersion,
		};
	}

	async getBriefingAudio(
		briefingId: string,
	): Promise<{ audioBytes: Uint8Array; mimeType: string } | null> {
		return readBriefingAudio(this.ctx.storage.sql, briefingId);
	}

	async createRealtimeSession(
		body: { model?: string; voice?: string; instructions?: string },
		apiKeyOverride?: string,
	): Promise<{ status: number; payloadJson: string }> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const response = await fetch(`${this.#getBaseUrl()}/realtime/client_secrets`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				session: {
					type: "realtime",
					model: body.model || this.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1",
					instructions: body.instructions,
					audio: {
						output: {
							voice: body.voice || this.env.OPENAI_REALTIME_VOICE || "marin",
						},
					},
				},
			}),
		});
		const text = await response.text();
		return { status: response.status, payloadJson: text };
	}

	async runStructuredChat(
		body: {
			model?: string;
			systemPrompt?: string;
			userPrompt?: string;
			schemaJson?: string;
			messageId?: string;
		},
		options: { wrapAnswer?: boolean; persistPhrases?: boolean } = {},
		apiKeyOverride?: string,
	): Promise<string> {
		return this.#runStructuredChatInternal(body, options, apiKeyOverride);
	}

	async appendAmbientUtterance(body: {
		id?: string;
		text?: string;
		timestamp?: number;
	}): Promise<{
		ok: true;
		id: string;
		autoResetTriggered: boolean;
		ambient: AmbientContextState;
	}> {
		const cleaned = body.text?.trim();
		if (!cleaned) {
			throw new Error("Missing utterance text.");
		}

		const nowMs = typeof body.timestamp === "number" ? body.timestamp : Date.now();
		const autoResetTriggered = await this.#resetAmbientIfExpired(nowMs);

		const id = body.id || `amb_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
		this.ctx.storage.sql.exec(
			"INSERT OR REPLACE INTO openspeak_ambient (id, text, timestamp) VALUES (?, ?, ?)",
			id,
			cleaned,
			nowMs,
		);
		if (!this.#getMeta("ambient_started_at")) {
			this.#setMeta("ambient_started_at", String(nowMs));
		}
		this.#setMeta("ambient_last_heard_at", String(nowMs));

		// Passively feed the durable pi-durable ambient subagent context (zero LLM cost until asked!)
		const clockLabel = new Date(nowMs).toISOString().slice(11, 19);
		await this.#ambientConv.submit(
			{
				type: "write",
				entry: {
					kind: "openspeak.ambient_line",
					model: [
						{
							role: "user",
							content: `[Ambient ${clockLabel}] ${cleaned}`,
							timestamp: nowMs,
						},
					],
					data: { id, text: cleaned, timestamp: nowMs },
				},
			},
			BACKGROUND_CONTEXT,
		);

		// Arm the 1-hour inactivity DO alarm
		await this.#armAlarm(this.#harness.wake());

		return {
			ok: true,
			id,
			autoResetTriggered,
			ambient: this.#getAmbientState(),
		};
	}

	async resetAmbient(): Promise<{ ok: true; ambient: AmbientContextState }> {
		await this.#resetAmbientContext("manual");
		return { ok: true, ambient: this.#getAmbientState() };
	}

	async askAmbient(
		body: {
			question?: string;
			targetLanguage?: string | null;
			model?: string;
			systemPrompt?: string;
			userPrompt?: string;
		},
		apiKeyOverride?: string,
	): Promise<{
		answer: string;
		source?: string;
		utteranceCount?: number;
		ambient?: AmbientContextState;
	}> {
		// Direct question -> run through the durable pi-durable ambient conversation!
		if (body.question && !body.systemPrompt) {
			const expired = await this.#resetAmbientIfExpired(Date.now());
			const ambientState = this.#getAmbientState();
			if (expired || ambientState.utterances.length === 0) {
				return {
					answer:
						"I haven't heard any ambient conversation in the last hour yet. Turn on Listen mode for a moment so I can hear what's playing.",
					source: "pi-durable",
					utteranceCount: 0,
					ambient: ambientState,
				};
			}

			const apiKey = this.#resolveApiKey(apiKeyOverride);
			if (!apiKey) {
				throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
			}
			this.#requestApiKey = apiKey;

			const modelId = body.model || this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol";
			const targetLanguage =
				body.targetLanguage !== undefined
					? body.targetLanguage
					: this.#getMeta("learning_language");

			await this.#ambientConv.configure(
				{
					model: { provider: "openai", modelId },
					instructions: buildAmbientSystemInstructions(targetLanguage),
				},
				BACKGROUND_CONTEXT,
			);

			await this.#armAlarm({ ...this.#harness.wake(), active: true });
			const submission = await this.#ambientConv.submit(
				{
					type: "input",
					content: `User question about the ambient conversation: ${body.question}`,
				},
				BACKGROUND_CONTEXT,
			);
			const settled = await submission.wait(BACKGROUND_CONTEXT);

			if (settled.status === "done" && settled.type === "input") {
				const answerEntry = await this.#ambientConv.commit(
					(tx) => tx.entry(AssistantEntry, settled.answer),
					BACKGROUND_CONTEXT,
				);
				const assistantMsg = answerEntry?.model?.[0];
				const text =
					assistantMsg && assistantMsg.role === "assistant"
						? extractAssistantText(assistantMsg.content)
						: "";

				return {
					answer: text || "I heard the conversation, but couldn't form an answer.",
					source: "pi-durable",
					utteranceCount: ambientState.utterances.length,
					ambient: ambientState,
				};
			}

			throw new Error(`Ambient subagent did not produce an answer (${settled.status}).`);
		}

		// Legacy prompt-forwarding mode
		const wrappedJson = await this.#runStructuredChatInternal(
			body,
			{ wrapAnswer: true },
			apiKeyOverride,
		);
		const wrapped = JSON.parse(wrappedJson) as { answer?: string };
		return { answer: String(wrapped.answer ?? "") };
	}

	async translateTurn(
		body: {
			messageId?: string;
			text?: string;
			language?: string;
			languageKey?: string;
		},
		apiKeyOverride?: string,
	): Promise<{
		ok: true;
		messageId: string;
		contextualTranslation: ContextualTranslation | null;
		cached: boolean;
	}> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const messageId = body.messageId?.trim();
		if (!messageId) {
			throw new Error("messageId is required.");
		}
		const targetLanguage =
			body.language?.trim() ||
			(body.languageKey ? defaultLanguageDisplayName(body.languageKey) : "") ||
			this.#getMeta("learning_language");
		const result = await translateTurnViaFork({
			sql: this.ctx.storage.sql,
			harness: this.#harness,
			rootConv: this.#rootConv,
			translatorExtension: this.#translatorExt,
			modelId: this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol",
			messageId,
			textFallback: body.text,
			targetLanguage,
			armAlarm: (wake) => this.#armAlarm(wake),
		});
		return { ok: true, messageId, ...result };
	}

	async synthesizeSpeech(
		body: { text?: string; language?: string; cefr?: CefrLevel },
		apiKeyOverride?: string,
	): Promise<{ audioBytes: Uint8Array; mimeType: string; cached: boolean; model?: string }> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const cleanText = body.text?.trim();
		if (!cleanText) {
			throw new Error("text is required.");
		}
		if (cleanText.length > 600) {
			throw new Error("text must be <= 600 characters.");
		}
		const targetLanguage = body.language?.trim() || this.#getMeta("learning_language") || "English";
		const langKey = normalizeLanguageKey(targetLanguage);
		const prof = langKey ? getProficiency(this.ctx.storage.sql, langKey) : null;
		const result = await synthesizePhraseAudio({
			sql: this.ctx.storage.sql,
			apiKey,
			baseUrl: this.#getBaseUrl(),
			ttsModel: this.env.OPENAI_TTS_MODEL || "gpt-realtime-2.1-mini",
			text: cleanText,
			language: targetLanguage,
			cefr: body.cefr ?? prof?.cefr ?? "A2",
		});
		return {
			audioBytes: result.audioBytes.slice(),
			mimeType: result.mimeType,
			cached: result.cached,
			model: result.model,
		};
	}

	async transcribeAudioRaw(
		rawBody: Uint8Array,
		contentType: string,
		apiKeyOverride?: string,
	): Promise<{ status: number; bodyText: string }> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const response = await fetch(`${this.#getBaseUrl()}/audio/transcriptions`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": contentType,
			},
			body: rawBody.slice(),
		});
		const bodyText = await response.text();
		return { status: response.status, bodyText };
	}

	async transcribeAudio(
		params: {
			audioBytes: Uint8Array;
			mimeType: string;
			fileName: string;
			model?: string;
			language?: string;
			prompt?: string;
		},
		apiKeyOverride?: string,
	): Promise<{ text: string; rawJson: string }> {
		const apiKey = this.#resolveApiKey(apiKeyOverride);
		if (!apiKey) {
			throw new Error("OPENAI_API_KEY is not configured on the Cloudflare Worker.");
		}
		const form = new FormData();
		const blob = new Blob([params.audioBytes.slice()], { type: params.mimeType || "audio/webm" });
		form.append("file", blob, params.fileName || "audio.webm");
		form.append("model", params.model || this.env.OPENAI_TRANSCRIPTION_MODEL || "gpt-transcribe");
		if (params.language) {
			form.append("language", params.language);
		}
		if (params.prompt) {
			form.append("prompt", params.prompt);
		}
		const response = await fetch(`${this.#getBaseUrl()}/audio/transcriptions`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
			},
			body: form,
		});
		const rawJson = await response.text();
		if (!response.ok) {
			throw new Error(rawJson || `Transcription failed (${response.status})`);
		}
		const parsed = JSON.parse(rawJson) as { text?: string };
		return { text: parsed.text ?? "", rawJson };
	}
}

// ---- Cap'n Web Object-Capability RPC between Frontend and Per-User SQLite DO ----

class UserSessionRpc extends RpcTarget {
	#userStub: DurableObjectStub<OpenSpeakDO>;
	#authStub: DurableObjectStub<AuthDO>;
	#claims: AuthJwtClaims;
	#effectiveRole: "admin" | "member";
	#apiKey?: string;

	constructor(
		userStub: DurableObjectStub<OpenSpeakDO>,
		authStub: DurableObjectStub<AuthDO>,
		claims: AuthJwtClaims,
		effectiveRole: "admin" | "member",
		apiKey?: string,
	) {
		super();
		this.#userStub = userStub;
		this.#authStub = authStub;
		this.#claims = claims;
		this.#effectiveRole = effectiveRole;
		this.#apiKey = apiKey?.trim() || undefined;
	}

	getCurrentUser(): { id: string; email: string; role: "admin" | "member" } {
		return {
			id: this.#claims.sub,
			email: this.#claims.email,
			role: this.#effectiveRole,
		};
	}

	getState(): Promise<OpenSpeakState> {
		return this.#userStub.getState(this.#claims.sub);
	}

	getPedagogy(): Promise<PedagogySnapshot> {
		return this.#userStub.getPedagogy();
	}

	upsertMessage(
		msg: StoredMessage & { languageKey?: string },
	): Promise<{ ok: true; id: string; pedagogyVersion: number }> {
		return this.#userStub.upsertMessage(msg, this.#apiKey);
	}

	updateMeta(patch: {
		learningLanguage?: string | null;
		activeVoice?: string | null;
		activeScene?: Record<string, unknown> | null;
		memory?: ConversationMemory;
	}): Promise<{ ok: true; state: OpenSpeakState; pedagogyVersion: number }> {
		const activeSceneJson =
			patch.activeScene === undefined
				? undefined
				: patch.activeScene === null
					? null
					: JSON.stringify(patch.activeScene);
		return this.#userStub.updateMeta(
			{
				learningLanguage: patch.learningLanguage,
				activeVoice: patch.activeVoice,
				activeSceneJson,
				memory: patch.memory,
			},
			this.#claims.sub,
		);
	}

	clearState(options?: {
		resetPedagogy?: boolean;
	}): Promise<{ ok: true; state: OpenSpeakState }> {
		return this.#userStub.clearState(options, this.#claims.sub);
	}

	patchProfile(patch: LearnerProfilePatch) {
		return this.#userStub.patchProfile(patch);
	}

	assessProficiency(params: { languageKey?: string; language?: string; wait?: boolean } = {}) {
		return this.#userStub.assessProficiency(params, this.#apiKey);
	}

	captureLexicalItem(params: {
		languageKey?: string;
		phrase: string;
		translation: string;
		literal?: string;
		contextSentence?: string;
		category?: string;
		source?: LexicalSource;
	}) {
		return this.#userStub.captureLexicalItem(params);
	}

	getDueLexicalItems(params: {
		languageKey?: string | null;
		limit?: number;
		markInjected?: boolean;
	} = {}) {
		return this.#userStub.getDueLexicalItems(params);
	}

	generateBriefing(
		params: {
			language?: string;
			languageKey?: string;
			topic?: string;
			seriesTag?: string;
			islandId?: string;
		} = {},
	) {
		return this.#userStub.generateBriefing(params, this.#apiKey);
	}

	listBriefings(params: { languageKey?: string | null; limit?: number } = {}) {
		return this.#userStub.listBriefings(params);
	}

	markBriefingListened(briefingId: string) {
		return this.#userStub.markBriefingListened(briefingId);
	}

	getBriefingAudio(
		briefingId: string,
	): Promise<{ audioBytes: Uint8Array; mimeType: string } | null> {
		return this.#userStub.getBriefingAudio(briefingId);
	}

	async createRealtimeSession(params: {
		model?: string;
		voice?: string;
		instructions?: string;
	}): Promise<{ value?: string; client_secret?: { value?: string }; error?: { message?: string } }> {
		const res = await this.#userStub.createRealtimeSession(params, this.#apiKey);
		let parsed: { value?: string; client_secret?: { value?: string }; error?: { message?: string } };
		try {
			parsed = JSON.parse(res.payloadJson) as typeof parsed;
		} catch {
			parsed = { error: { message: res.payloadJson || `Session creation failed (${res.status})` } };
		}
		if (res.status < 200 || res.status >= 300) {
			throw new Error(parsed.error?.message || `Session creation failed (${res.status})`);
		}
		return parsed;
	}

	async designScene(params: {
		model?: string;
		systemPrompt?: string;
		userPrompt?: string;
		schema?: Record<string, unknown>;
	}): Promise<unknown> {
		const json = await this.#userStub.runStructuredChat(
			{
				model: params.model,
				systemPrompt: params.systemPrompt,
				userPrompt: params.userPrompt,
				schemaJson: params.schema ? JSON.stringify(params.schema) : undefined,
			},
			{},
			this.#apiKey,
		);
		return JSON.parse(json) as unknown;
	}

	async mapPhrases(params: {
		model?: string;
		systemPrompt?: string;
		userPrompt?: string;
		schema?: Record<string, unknown>;
		messageId?: string;
	}): Promise<unknown> {
		const json = await this.#userStub.runStructuredChat(
			{
				model: params.model,
				systemPrompt: params.systemPrompt,
				userPrompt: params.userPrompt,
				schemaJson: params.schema ? JSON.stringify(params.schema) : undefined,
				messageId: params.messageId,
			},
			{ persistPhrases: true },
			this.#apiKey,
		);
		return JSON.parse(json) as unknown;
	}

	async compressContext(params: {
		model?: string;
		systemPrompt?: string;
		userPrompt?: string;
		schema?: Record<string, unknown>;
	}): Promise<unknown> {
		const json = await this.#userStub.runStructuredChat(
			{
				model: params.model,
				systemPrompt: params.systemPrompt,
				userPrompt: params.userPrompt,
				schemaJson: params.schema ? JSON.stringify(params.schema) : undefined,
			},
			{},
			this.#apiKey,
		);
		return JSON.parse(json) as unknown;
	}

	appendAmbientUtterance(params: { id?: string; text: string; timestamp?: number }) {
		return this.#userStub.appendAmbientUtterance(params);
	}

	resetAmbient() {
		return this.#userStub.resetAmbient();
	}

	askAmbient(params: {
		question?: string;
		targetLanguage?: string | null;
		model?: string;
		systemPrompt?: string;
		userPrompt?: string;
	}) {
		return this.#userStub.askAmbient(params, this.#apiKey);
	}

	translateTurn(params: {
		messageId: string;
		text?: string;
		language?: string;
		languageKey?: string;
	}) {
		return this.#userStub.translateTurn(params, this.#apiKey);
	}

	synthesizeSpeech(params: {
		text: string;
		language?: string;
		cefr?: CefrLevel;
	}): Promise<{ audioBytes: Uint8Array; mimeType: string; cached: boolean; model?: string }> {
		return this.#userStub.synthesizeSpeech(params, this.#apiKey);
	}

	transcribeAudio(params: {
		audioBytes: Uint8Array;
		mimeType: string;
		fileName: string;
		model?: string;
		language?: string;
		prompt?: string;
	}): Promise<{ text: string; rawJson: string }> {
		return this.#userStub.transcribeAudio(params, this.#apiKey);
	}

	async listInvites(): Promise<InviteRow[]> {
		const res = await this.#authStub.listInvites({ ...this.#claims, role: this.#effectiveRole });
		if (!res.ok) {
			throw new Error(res.error);
		}
		return res.invites;
	}

	async addInvite(email: string, role?: string): Promise<{ email: string; role: "admin" | "member" }> {
		const res = await this.#authStub.addInvite(
			{ ...this.#claims, role: this.#effectiveRole },
			{ email, role },
		);
		if (!res.ok) {
			throw new Error(res.error);
		}
		return { email: res.email, role: res.role };
	}

	async removeInvite(email: string): Promise<{ removed: string }> {
		const res = await this.#authStub.removeInvite(
			{ ...this.#claims, role: this.#effectiveRole },
			email,
		);
		if (!res.ok) {
			throw new Error(res.error);
		}
		return { removed: res.removed };
	}
}

class OpenSpeakRpcEntrypoint extends RpcTarget {
	async authenticate(token: string, apiKey?: string): Promise<UserSessionRpc> {
		const bearer = token?.trim() ?? "";
		if (!bearer) {
			throw new Error("Sign in required. Missing authentication token.");
		}
		const jwtSecret = env.JWT_SECRET?.trim();
		if (!jwtSecret) {
			throw new Error("Server auth is not configured (JWT_SECRET missing).");
		}
		const claims = await verifyJwt(bearer, jwtSecret);
		if (!claims) {
			throw new Error("Invalid or expired sign-in token. Please sign in again.");
		}

		const authStub = env.AUTH_DO.getByName("global") as unknown as DurableObjectStub<AuthDO>;
		let effectiveRole: "admin" | "member" = claims.role;
		if (claims.provider !== "bouncer") {
			const allowCheck = await authStub.isEmailAllowed(claims.email);
			if (!allowCheck.allowed) {
				throw new Error("Your invite has been revoked.");
			}
			effectiveRole = allowCheck.role ?? claims.role;
		}

		const userStub = env.OPENSPEAK_DO.getByName(
			claims.sub,
		) as unknown as DurableObjectStub<OpenSpeakDO>;
		return new UserSessionRpc(userStub, authStub, claims, effectiveRole, apiKey);
	}
}

const PKCE_COOKIE_NAME = "openspeak_bouncer_pkce";

function readCookie(request: Request, name: string): string | undefined {
	const header = request.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const idx = part.indexOf("=");
		if (idx <= 0) {
			continue;
		}
		if (part.slice(0, idx).trim() === name) {
			return decodeURIComponent(part.slice(idx + 1).trim());
		}
	}
	return undefined;
}

function isProtectedApiPath(pathname: string): boolean {
	return (
		pathname === "/rpc" ||
		pathname === "/auth/me" ||
		pathname === "/admin/invites" ||
		pathname === "/session" ||
		pathname === "/state" ||
		pathname.startsWith("/state/") ||
		pathname === "/profile" ||
		pathname.startsWith("/srs/") ||
		pathname === "/map-phrases" ||
		pathname === "/design-scene" ||
		pathname === "/compress-context" ||
		pathname === "/ask-ambient" ||
		pathname === "/subagent" ||
		pathname === "/translate-turn" ||
		pathname === "/tts" ||
		pathname === "/transcribe" ||
		pathname === "/briefings" ||
		pathname.startsWith("/briefings/") ||
		pathname.startsWith("/proficiency/") ||
		pathname.startsWith("/pedagogy/") ||
		pathname.startsWith("/ambient/")
	);
}

function httpStatusForRpcError(message: string): number {
	const lower = message.toLowerCase();
	if (lower.includes("openai_api_key is not configured")) {
		return 401;
	}
	if (
		lower.includes("is required") ||
		lower.includes("are required") ||
		lower.includes("invalid ") ||
		lower.includes("missing utterance") ||
		lower.includes("must be <=") ||
		lower.includes("set a learning language")
	) {
		return 400;
	}
	if (lower.includes("did not produce") || lower.includes("openai returned empty")) {
		return 502;
	}
	return 500;
}

export default {
	async fetch(request: Request): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS });
		}

		const url = new URL(request.url);

		// Cap'n Web RPC endpoint (HTTP batch + WebSocket) backed by per-user SQLite DO Workers RPC
		if (url.pathname === "/rpc") {
			return newWorkersRpcResponse(request, new OpenSpeakRpcEntrypoint());
		}

		// Public health check (no user data exposed)
		if (request.method === "GET" && url.pathname === "/health") {
			return jsonResponse({
				ok: true,
				runtime: "cloudflare-durable-object",
				storage: "sqlite-only",
				doTransport: "workers-rpc",
				clientRpc: "capnweb",
				rpcEndpoint: "/rpc",
				harness: "@earendil-works/pi-durable",
				authRequired: true,
				authMode: "bouncer",
				authModes: ["bouncer", "magic-link"],
				bouncerIssuer: env.BOUNCER_ISSUER || DEFAULT_BOUNCER_ISSUER,
				inviteOnly: String(env.BOUNCER_WAITLIST || "") === "true",
				emailFrom: env.EMAIL_FROM || "login@mail.semistrict.com",
				hasServerApiKey: Boolean(env.OPENAI_API_KEY),
				models: {
					realtime: env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1",
					voice: env.OPENAI_REALTIME_VOICE || "marin",
					subagent: env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol",
					transcription: env.OPENAI_TRANSCRIPTION_MODEL || "gpt-transcribe",
					tts: env.OPENAI_TTS_MODEL || "gpt-realtime-2.1-mini",
				},
				ambientResetMinutes: Number.parseInt(env.OPENSPEAK_AMBIENT_RESET_MINUTES || "60", 10) || 60,
			});
		}

		const authStub = env.AUTH_DO.getByName("global") as unknown as DurableObjectStub<AuthDO>;

		const createBouncerClient = (): BouncerClient =>
			new BouncerClient({
				issuer: env.BOUNCER_ISSUER || DEFAULT_BOUNCER_ISSUER,
				origin: url.origin,
				redirectUri: `${url.origin}/auth/bouncer/callback`,
				waitlist: String(env.BOUNCER_WAITLIST || "") === "true",
				admins: (env.ALLOWED_EMAILS || "")
					.split(/[\s,;]+/)
					.map((s) => s.trim().toLowerCase())
					.filter(Boolean),
				requestUsername: true,
			});

		// Public Bouncer OIDC Web PKCE Redirect Flow (for https://openspeak.semistrict.com PWA)
		if (request.method === "GET" && url.pathname === "/auth/bouncer/login") {
			const jwtSecret = env.JWT_SECRET?.trim();
			if (!jwtSecret) {
				return errorResponse("Server auth is not configured (JWT_SECRET missing).", 500);
			}
			try {
				const started = await createBouncerClient().createAuthorizationUrl();
				const cookieVal = await signPkceCookie(
					{
						state: started.state,
						codeVerifier: started.codeVerifier,
						exp: Math.floor(Date.now() / 1000) + 600,
					},
					jwtSecret,
				);
				const isHttps = url.protocol === "https:";
				const cookieAttrs = [
					`${PKCE_COOKIE_NAME}=${encodeURIComponent(cookieVal)}`,
					"HttpOnly",
					"SameSite=Lax",
					"Path=/auth/bouncer",
					"Max-Age=600",
					...(isHttps ? ["Secure"] : []),
				].join("; ");

				return new Response(null, {
					status: 302,
					headers: {
						Location: started.url,
						"Set-Cookie": cookieAttrs,
						"Cache-Control": "no-store",
					},
				});
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Could not start Bouncer login.";
				return Response.redirect(
					`${url.origin}/#auth_error=${encodeURIComponent(msg)}`,
					302,
				);
			}
		}

		if (request.method === "GET" && url.pathname === "/auth/bouncer/callback") {
			const jwtSecret = env.JWT_SECRET?.trim();
			const clearCookie = `${PKCE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/auth/bouncer; Max-Age=0`;
			const redirectWithError = (msg: string) =>
				new Response(null, {
					status: 302,
					headers: {
						Location: `${url.origin}/#auth_error=${encodeURIComponent(msg)}`,
						"Set-Cookie": clearCookie,
						"Cache-Control": "no-store",
					},
				});

			if (!jwtSecret) {
				return redirectWithError("Server auth is not configured.");
			}

			const oauthError = url.searchParams.get("error");
			if (oauthError) {
				const desc = url.searchParams.get("error_description") || oauthError;
				return redirectWithError(desc);
			}

			const code = url.searchParams.get("code")?.trim() || "";
			const returnedState = url.searchParams.get("state")?.trim() || "";
			if (!code || !returnedState) {
				return redirectWithError("Missing authorization code from Bouncer.");
			}

			const pkce = await verifyPkceCookie(readCookie(request, PKCE_COOKIE_NAME), jwtSecret);
			if (!pkce || pkce.state !== returnedState) {
				return redirectWithError("Sign-in session expired or state mismatch. Please try again.");
			}

			try {
				const auth = await createBouncerClient().exchangeCode({
					code,
					codeVerifier: pkce.codeVerifier,
				});
				const session = await mintBouncerSession(auth, jwtSecret);
				return new Response(null, {
					status: 302,
					headers: {
						Location: `${url.origin}/#bouncer_token=${encodeURIComponent(session.token)}`,
						"Set-Cookie": clearCookie,
						"Cache-Control": "no-store",
					},
				});
			} catch (err) {
				return redirectWithError(
					err instanceof Error ? err.message : "Bouncer verification failed.",
				);
			}
		}

		// Public Bouncer OIDC Device Flow routes (Post-Quantum ML-DSA-65 verified)
		if (request.method === "POST" && url.pathname === "/auth/bouncer/device/start") {
			try {
				// OpenSpeak mints its own session JWT and never uses Bouncer refresh tokens.
				const started = await createBouncerClient().startDeviceLogin({ offlineAccess: false });
				return jsonResponse({ ok: true, ...toDeviceLoginStart(started) });
			} catch (err) {
				return errorResponse(
					err instanceof Error ? err.message : "Could not start Bouncer login.",
					502,
				);
			}
		}

		if (request.method === "POST" && url.pathname === "/auth/bouncer/device/poll") {
			const jwtSecret = env.JWT_SECRET?.trim();
			if (!jwtSecret) {
				return errorResponse("Server auth is not configured (JWT_SECRET missing).", 500);
			}
			const body = (await request.json().catch(() => ({}))) as { deviceCode?: string };
			const deviceCode = body.deviceCode?.trim();
			if (!deviceCode) {
				return errorResponse("deviceCode is required.", 400);
			}
			try {
				const poll = await createBouncerClient().pollDeviceLoginOnce({ deviceCode });
				if (poll.status === "pending") {
					return jsonResponse({ ok: true, status: "pending", interval: poll.intervalSec });
				}
				const session = await mintBouncerSession(poll.result, jwtSecret);
				return jsonResponse({ ok: true, status: "approved", ...session });
			} catch (err) {
				return errorResponse(
					err instanceof Error ? err.message : "Bouncer login verification failed.",
					400,
				);
			}
		}

		// Public magic-link auth routes (via AuthDO Workers RPC)
		if (request.method === "POST" && url.pathname === "/auth/request") {
			const body = (await request.json().catch(() => ({}))) as {
				email?: string;
				redirectUri?: string;
			};
			const res = await authStub.requestMagicLink({
				email: body.email ?? "",
				redirectUri: body.redirectUri,
				origin: url.origin,
			});
			if (!res.ok) {
				return errorResponse(res.error, res.status);
			}
			return jsonResponse(res);
		}

		if (request.method === "GET" && url.pathname === "/auth/verify") {
			const token = url.searchParams.get("token")?.trim() ?? "";
			const html = await authStub.verifyMagicLinkHtml(token);
			return new Response(html.body, {
				status: html.status,
				headers: { "Content-Type": html.contentType },
			});
		}

		if (request.method === "POST" && url.pathname === "/auth/verify") {
			const body = (await request.json().catch(() => ({}))) as {
				token?: string;
				email?: string;
				code?: string;
			};
			const res = await authStub.verifyMagicCodeOrToken(body);
			if (!res.ok) {
				return errorResponse(res.error, res.status);
			}
			return jsonResponse(res);
		}

		// Serve static PWA assets for non-API GET requests when ASSETS binding is present
		if (request.method === "GET" && !isProtectedApiPath(url.pathname) && env.ASSETS) {
			return env.ASSETS.fetch(request);
		}

		// Every API endpoint requires a valid signed JWT belonging to an approved user
		const authHeader = request.headers.get("authorization")?.trim() ?? "";
		const bearer = authHeader.toLowerCase().startsWith("bearer ")
			? authHeader.slice(7).trim()
			: "";
		if (!bearer) {
			return errorResponse("Sign in required. Missing Authorization bearer token.", 401);
		}

		const jwtSecret = env.JWT_SECRET?.trim();
		if (!jwtSecret) {
			return errorResponse("Server auth is not configured (JWT_SECRET missing).", 500);
		}

		const claims = await verifyJwt(bearer, jwtSecret);
		if (!claims) {
			return errorResponse("Invalid or expired sign-in token. Please sign in again.", 401);
		}

		// Check live allowlist for legacy magic-link tokens; Bouncer tokens are cryptographically verified at issuance
		let effectiveRole: "admin" | "member" = claims.role;
		if (claims.provider !== "bouncer") {
			const allowCheck = await authStub.isEmailAllowed(claims.email);
			if (!allowCheck.allowed) {
				return errorResponse("Your invite has been revoked.", 403);
			}
			effectiveRole = allowCheck.role ?? claims.role;
		}

		if (request.method === "GET" && url.pathname === "/auth/me") {
			return jsonResponse({
				ok: true,
				user: {
					id: claims.sub,
					email: claims.email,
					role: effectiveRole,
				},
			});
		}

		if (url.pathname === "/admin/invites") {
			const effectiveClaims: AuthJwtClaims = { ...claims, role: effectiveRole };
			if (request.method === "GET") {
				const res = await authStub.listInvites(effectiveClaims);
				return res.ok ? jsonResponse({ invites: res.invites }) : errorResponse(res.error, res.status);
			}
			if (request.method === "POST") {
				const body = (await request.json().catch(() => ({}))) as { email?: string; role?: string };
				const res = await authStub.addInvite(effectiveClaims, {
					email: body.email ?? "",
					role: body.role,
				});
				return res.ok ? jsonResponse(res) : errorResponse(res.error, res.status);
			}
			if (request.method === "DELETE") {
				const body = (await request.json().catch(() => ({}))) as { email?: string };
				const res = await authStub.removeInvite(effectiveClaims, body.email ?? "");
				return res.ok ? jsonResponse(res) : errorResponse(res.error, res.status);
			}
			return errorResponse("Method not allowed.", 405);
		}

		// Route exclusively to the authenticated user's isolated per-user SQLite DO via Workers RPC
		const userStub = env.OPENSPEAK_DO.getByName(
			claims.sub,
		) as unknown as DurableObjectStub<OpenSpeakDO>;
		const requestApiKey = request.headers.get("x-openai-api-key")?.trim() || undefined;

		try {
			if (request.method === "GET" && url.pathname === "/state") {
				return jsonResponse(await userStub.getState(claims.sub));
			}
			if (request.method === "GET" && url.pathname === "/state/pedagogy") {
				return jsonResponse(await userStub.getPedagogy());
			}
			if (request.method === "POST" && url.pathname === "/state/message") {
				const msg = (await request.json()) as StoredMessage & { languageKey?: string };
				return jsonResponse(await userStub.upsertMessage(msg, requestApiKey));
			}
			if (request.method === "POST" && url.pathname === "/state/meta") {
				const body = (await request.json()) as {
					learningLanguage?: string | null;
					activeVoice?: string | null;
					activeScene?: Record<string, unknown> | null;
					memory?: ConversationMemory;
				};
				const activeSceneJson =
					body.activeScene === undefined
						? undefined
						: body.activeScene === null
							? null
							: JSON.stringify(body.activeScene);
				return jsonResponse(
					await userStub.updateMeta(
						{
							learningLanguage: body.learningLanguage,
							activeVoice: body.activeVoice,
							activeSceneJson,
							memory: body.memory,
						},
						claims.sub,
					),
				);
			}
			if (request.method === "POST" && url.pathname === "/state/clear") {
				const body = (await request.json().catch(() => ({}))) as { resetPedagogy?: boolean };
				return jsonResponse(await userStub.clearState(body, claims.sub));
			}
			if (request.method === "POST" && url.pathname === "/profile") {
				const patch = (await request.json().catch(() => ({}))) as LearnerProfilePatch;
				return jsonResponse(await userStub.patchProfile(patch));
			}
			if (request.method === "POST" && url.pathname === "/proficiency/assess") {
				const body = (await request.json().catch(() => ({}))) as {
					languageKey?: string;
					language?: string;
					wait?: boolean;
				};
				return jsonResponse(await userStub.assessProficiency(body, requestApiKey));
			}
			if (request.method === "POST" && url.pathname === "/srs/capture") {
				const body = (await request.json().catch(() => ({}))) as {
					languageKey?: string;
					phrase?: string;
					translation?: string;
					literal?: string;
					contextSentence?: string;
					category?: string;
					source?: LexicalSource;
				};
				return jsonResponse(await userStub.captureLexicalItem(body));
			}
			if (request.method === "GET" && url.pathname === "/srs/due") {
				const rawLimit = Number.parseInt(url.searchParams.get("limit") || "3", 10);
				return jsonResponse(
					await userStub.getDueLexicalItems({
						languageKey: url.searchParams.get("languageKey"),
						limit: rawLimit,
						markInjected: url.searchParams.get("markInjected") === "true",
					}),
				);
			}
			if (request.method === "POST" && url.pathname === "/briefings/generate") {
				const body = (await request.json().catch(() => ({}))) as {
					language?: string;
					languageKey?: string;
					topic?: string;
					seriesTag?: string;
					islandId?: string;
				};
				return jsonResponse(await userStub.generateBriefing(body, requestApiKey));
			}
			if (request.method === "GET" && url.pathname === "/briefings") {
				const rawLimit = Number.parseInt(url.searchParams.get("limit") || "20", 10);
				return jsonResponse(
					await userStub.listBriefings({
						languageKey: url.searchParams.get("languageKey"),
						limit: rawLimit,
					}),
				);
			}
			const listenedMatch = url.pathname.match(/^\/briefings\/([^/]+)\/listened$/);
			if (request.method === "POST" && listenedMatch?.[1]) {
				const briefingId = decodeURIComponent(listenedMatch[1]);
				return jsonResponse(await userStub.markBriefingListened(briefingId));
			}
			const audioMatch = url.pathname.match(/^\/briefings\/([^/]+)\/audio$/);
			if (request.method === "GET" && audioMatch?.[1]) {
				const briefingId = decodeURIComponent(audioMatch[1]);
				const audio = await userStub.getBriefingAudio(briefingId);
				return buildRangeAudioResponse(audio, request.headers.get("range"), CORS_HEADERS);
			}
			if (request.method === "POST" && url.pathname === "/session") {
				const body = (await request.json().catch(() => ({}))) as {
					model?: string;
					voice?: string;
					instructions?: string;
				};
				const res = await userStub.createRealtimeSession(body, requestApiKey);
				return new Response(res.payloadJson, {
					status: res.status,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}
			if (request.method === "POST" && url.pathname === "/design-scene") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
				};
				const content = await userStub.runStructuredChat(
					{
						model: body.model,
						systemPrompt: body.systemPrompt,
						userPrompt: body.userPrompt,
						schemaJson: body.schema ? JSON.stringify(body.schema) : undefined,
					},
					{},
					requestApiKey,
				);
				return new Response(content, {
					status: 200,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}
			if (request.method === "POST" && url.pathname === "/map-phrases") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
					messageId?: string;
				};
				const content = await userStub.runStructuredChat(
					{
						model: body.model,
						systemPrompt: body.systemPrompt,
						userPrompt: body.userPrompt,
						schemaJson: body.schema ? JSON.stringify(body.schema) : undefined,
						messageId: body.messageId,
					},
					{ persistPhrases: true },
					requestApiKey,
				);
				return new Response(content, {
					status: 200,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}
			if (request.method === "POST" && url.pathname === "/compress-context") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
				};
				const content = await userStub.runStructuredChat(
					{
						model: body.model,
						systemPrompt: body.systemPrompt,
						userPrompt: body.userPrompt,
						schemaJson: body.schema ? JSON.stringify(body.schema) : undefined,
					},
					{},
					requestApiKey,
				);
				return new Response(content, {
					status: 200,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}
			if (request.method === "POST" && url.pathname === "/ambient/utterance") {
				const body = (await request.json()) as { id?: string; text?: string; timestamp?: number };
				return jsonResponse(await userStub.appendAmbientUtterance(body));
			}
			if (request.method === "POST" && url.pathname === "/ambient/reset") {
				return jsonResponse(await userStub.resetAmbient());
			}
			if (request.method === "POST" && url.pathname === "/ask-ambient") {
				const body = (await request.json()) as {
					question?: string;
					targetLanguage?: string | null;
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
				};
				return jsonResponse(await userStub.askAmbient(body, requestApiKey));
			}
			if (request.method === "POST" && url.pathname === "/translate-turn") {
				const body = (await request.json().catch(() => ({}))) as {
					messageId?: string;
					text?: string;
					language?: string;
					languageKey?: string;
				};
				return jsonResponse(await userStub.translateTurn(body, requestApiKey));
			}
			if (request.method === "POST" && url.pathname === "/tts") {
				const body = (await request.json().catch(() => ({}))) as {
					text?: string;
					language?: string;
					cefr?: CefrLevel;
				};
				const result = await userStub.synthesizeSpeech(body, requestApiKey);
				return new Response(result.audioBytes.slice(), {
					status: 200,
					headers: {
						"Content-Type": result.mimeType,
						"Content-Length": String(result.audioBytes.byteLength),
						"Cache-Control": "private, max-age=86400",
						"X-OpenSpeak-TTS-Cache": result.cached ? "hit" : "miss",
						"X-OpenSpeak-TTS-Model": result.model ?? "unknown",
						...CORS_HEADERS,
					},
				});
			}
			if (request.method === "POST" && url.pathname === "/transcribe") {
				const contentType = request.headers.get("content-type") ?? "";
				const rawBody = new Uint8Array(await request.arrayBuffer());
				const res = await userStub.transcribeAudioRaw(rawBody, contentType, requestApiKey);
				return new Response(res.bodyText, {
					status: res.status,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}

			return errorResponse("Not found.", 404);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unexpected Durable Object error";
			return errorResponse(message, httpStatusForRpcError(message));
		}
	},
} satisfies ExportedHandler;
