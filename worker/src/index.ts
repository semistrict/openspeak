import { DurableObject, env } from "cloudflare:workers";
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
import { AuthDO } from "./auth/AuthDO.ts";
import {
	DEFAULT_BOUNCER_ISSUER,
	exchangeBouncerWebCode,
	pollBouncerDeviceFlow,
	signPkceCookie,
	startBouncerDeviceFlow,
	startBouncerWebAuth,
	verifyPkceCookie,
	type BouncerConfig,
} from "./auth/bouncer.ts";
import { verifyJwt } from "./auth/crypto.ts";
import {
	buildBriefingAudioResponse,
	generateListeningBriefing,
	listBriefings,
	markBriefingListened,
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
	LearnerProfilePatch,
	LexicalSource,
	OpenSpeakState,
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

	#resolveApiKey(request?: Request): string {
		const headerKey = request?.headers.get("x-openai-api-key")?.trim();
		if (headerKey) {
			return headerKey;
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
			activeScene: activeSceneRaw ? (JSON.parse(activeSceneRaw) as Record<string, unknown>) : null,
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

	async #proxyStructuredChat(
		request: Request,
		body: {
			model?: string;
			systemPrompt?: string;
			userPrompt?: string;
			schema?: Record<string, unknown>;
			messageId?: string;
		},
		options: { wrapAnswer?: boolean; persistPhrases?: boolean } = {},
	): Promise<Response> {
		const apiKey = this.#resolveApiKey(request);
		if (!apiKey) {
			return errorResponse(
				"OPENAI_API_KEY is not configured on the Cloudflare Worker (or pass X-OpenAI-Api-Key).",
				401,
			);
		}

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
				response_format: body.schema
					? { type: "json_schema", json_schema: body.schema }
					: undefined,
			}),
		});

		const payload = (await response.json()) as {
			choices?: Array<{ message?: { content?: string | null } }>;
			error?: { message?: string };
		};

		if (!response.ok) {
			return errorResponse(payload.error?.message ?? "OpenAI request failed", response.status);
		}

		const content = payload.choices?.[0]?.message?.content;
		if (!content) {
			return errorResponse("Model returned empty content", 502);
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
			return jsonResponse({ answer: content });
		}
		return new Response(content, {
			status: 200,
			headers: {
				"Content-Type": "application/json",
				...CORS_HEADERS,
			},
		});
	}

	async fetch(request: Request): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS });
		}

		const url = new URL(request.url);
		const verifiedUserId = request.headers.get("x-openspeak-user-id")?.trim();
		if (verifiedUserId) {
			this.#sessionId = verifiedUserId;
		}

		const reqKey = request.headers.get("x-openai-api-key")?.trim();
		if (reqKey) {
			this.#requestApiKey = reqKey;
		}

		try {
			// Health check
			if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
				return jsonResponse({
					ok: true,
					runtime: "cloudflare-durable-object",
					harness: "@earendil-works/pi-durable",
					sessionId: this.#sessionId,
					rootConversationId: this.#rootConv.id,
					ambientConversationId: this.#ambientConv.id,
					hasServerApiKey: Boolean(this.env.OPENAI_API_KEY),
					models: {
						realtime: this.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1",
						voice: this.env.OPENAI_REALTIME_VOICE || "marin",
						subagent: this.env.OPENAI_SUBAGENT_MODEL || "gpt-6.2-sol",
						transcription: this.env.OPENAI_TRANSCRIPTION_MODEL || "gpt-transcribe",
						tts: this.env.OPENAI_TTS_MODEL || "gpt-realtime-2.1-mini",
					},
					ambientResetMinutes: this.#getResetAfterMinutes(),
				});
			}

			// Full durable state hydration
			if (request.method === "GET" && url.pathname === "/state") {
				await this.#resetAmbientIfExpired(Date.now());
				return jsonResponse(this.#buildState());
			}

			// Fast pedagogy-only snapshot (used for zero-polling pedagogyVersion refresh)
			if (request.method === "GET" && url.pathname === "/state/pedagogy") {
				const snapshot = getPedagogySnapshot(this.ctx.storage.sql, {
					languageKey: this.#getMeta("learning_language"),
				});
				return jsonResponse(snapshot);
			}

			// Upsert a chat message durably in DO SQLite + root pi-durable log + stealth SRS + async proficiency assessor
			if (request.method === "POST" && url.pathname === "/state/message") {
				const msg = (await request.json()) as StoredMessage & { languageKey?: string };
				if (!msg?.id || !msg?.role || typeof msg.text !== "string") {
					return errorResponse("Invalid message payload", 400);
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
						hasApiKey: Boolean(this.#resolveApiKey(request)),
						armAlarm: (wake) => this.#armAlarm(wake),
						now: ts,
					});
				}

				return jsonResponse({
					ok: true,
					id: msg.id,
					pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
				});
			}

			// Update language / voice / scene / memory metadata
			if (request.method === "POST" && url.pathname === "/state/meta") {
				const body = (await request.json()) as {
					learningLanguage?: string | null;
					activeVoice?: string;
					activeScene?: Record<string, unknown> | null;
					memory?: ConversationMemory;
				};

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
					this.#setMeta("active_voice", body.activeVoice);
				}
				if (body.activeScene !== undefined) {
					if (body.activeScene === null) {
						this.#deleteMeta("active_scene");
					} else {
						this.#setMeta("active_scene", JSON.stringify(body.activeScene));
					}
				}
				if (body.memory !== undefined) {
					this.#setMeta("memory", JSON.stringify(body.memory));
				}

				return jsonResponse({
					ok: true,
					state: this.#buildState(),
					pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
				});
			}

			// Clear conversation state (preserves durable proficiency/profile/SRS unless resetPedagogy: true)
			if (request.method === "POST" && url.pathname === "/state/clear") {
				const body = (await request.json().catch(() => ({}))) as { resetPedagogy?: boolean };
				this.ctx.storage.sql.exec("DELETE FROM openspeak_messages");
				this.#deleteMeta("active_scene");
				this.#deleteMeta("memory");
				await this.#rootConv.reset(undefined, BACKGROUND_CONTEXT);
				if (body.resetPedagogy === true) {
					resetAllPedagogy(this.ctx.storage.sql);
					await this.#assessorConv.reset(undefined, BACKGROUND_CONTEXT);
				}
				return jsonResponse({ ok: true, state: this.#buildState() });
			}

			// Update Learner Profile, Interests, Conversational Islands, or self-reported CEFR seed
			if (request.method === "POST" && url.pathname === "/profile") {
				const patch = (await request.json().catch(() => ({}))) as LearnerProfilePatch;
				const profile = patchLearnerProfile(this.ctx.storage.sql, patch);
				return jsonResponse({
					ok: true,
					profile,
					proficiencyByLanguage: listProficiencies(this.ctx.storage.sql),
					pedagogyVersion: getPedagogyVersion(this.ctx.storage.sql),
				});
			}

			// Manual proficiency assessment trigger
			if (request.method === "POST" && url.pathname === "/proficiency/assess") {
				const body = (await request.json().catch(() => ({}))) as {
					languageKey?: string;
					language?: string;
					wait?: boolean;
				};
				const activeLanguage = body.language ?? this.#getMeta("learning_language");
				const result = await runAssessmentNow({
					sql: this.ctx.storage.sql,
					harness: this.#harness,
					assessorConv: this.#assessorConv,
					languageKey: body.languageKey ?? activeLanguage,
					displayName: activeLanguage ?? undefined,
					hasApiKey: Boolean(this.#resolveApiKey(request)),
					armAlarm: (wake) => this.#armAlarm(wake),
					waitForCompletion: Boolean(body.wait),
				});
				return jsonResponse({ ok: true, ...result });
			}

			// Stealth SRS lexical item capture (from press-and-hold, scene item, ambient Q&A, briefing)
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
				const langKey = normalizeLanguageKey(
					body.languageKey ?? this.#getMeta("learning_language"),
				);
				if (!langKey || !body.phrase?.trim() || !body.translation?.trim()) {
					return errorResponse("languageKey, phrase, and translation are required.", 400);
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
				return jsonResponse({
					ok: true,
					item: result.item,
					isLapse: result.isLapse,
					pedagogyVersion: result.pedagogyVersion,
				});
			}

			// Fetch due stealth SRS lexical items for a language
			if (request.method === "GET" && url.pathname === "/srs/due") {
				const langKey = normalizeLanguageKey(
					url.searchParams.get("languageKey") ?? this.#getMeta("learning_language"),
				);
				if (!langKey) {
					return jsonResponse({ items: [] });
				}
				const rawLimit = Number.parseInt(url.searchParams.get("limit") || "3", 10);
				const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(20, rawLimit) : 3;
				const items = getDueLexicalItems(this.ctx.storage.sql, langKey, Date.now(), limit);
				if (url.searchParams.get("markInjected") === "true" && items.length > 0) {
					markLexicalItemsInjected(
						this.ctx.storage.sql,
						items.map((item) => item.id),
						Date.now(),
					);
				}
				return jsonResponse({ items });
			}

			// Generate an interest-driven i+1 Narrow Listening briefing + TTS MP3 audio
			if (request.method === "POST" && url.pathname === "/briefings/generate") {
				const apiKey = this.#resolveApiKey(request);
				if (!apiKey) {
					return errorResponse(
						"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
						401,
					);
				}
				const body = (await request.json().catch(() => ({}))) as {
					language?: string;
					languageKey?: string;
					topic?: string;
					seriesTag?: string;
					islandId?: string;
				};
				const activeLanguage = this.#getMeta("learning_language");
				const langKey = normalizeLanguageKey(
					body.languageKey ?? body.language ?? activeLanguage,
				);
				if (!langKey) {
					return errorResponse("Set a learning language before generating a briefing.", 400);
				}
				const language =
					body.language?.trim() || activeLanguage || defaultLanguageDisplayName(langKey);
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
				return jsonResponse({ ok: true, briefing, pedagogyVersion });
			}

			// List generated listening briefings
			if (request.method === "GET" && url.pathname === "/briefings") {
				const langKey = normalizeLanguageKey(url.searchParams.get("languageKey"));
				const rawLimit = Number.parseInt(url.searchParams.get("limit") || "20", 10);
				const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, rawLimit) : 20;
				const briefings = listBriefings(this.ctx.storage.sql, langKey, limit);
				return jsonResponse({ briefings });
			}

			// Mark a listening briefing as listened
			const listenedMatch = url.pathname.match(/^\/briefings\/([^/]+)\/listened$/);
			if (request.method === "POST" && listenedMatch?.[1]) {
				const briefingId = decodeURIComponent(listenedMatch[1]);
				const result = markBriefingListened(this.ctx.storage.sql, briefingId, Date.now());
				const pedagogyVersion = result.ok
					? bumpPedagogyVersion(this.ctx.storage.sql)
					: getPedagogyVersion(this.ctx.storage.sql);
				return jsonResponse({
					ok: result.ok,
					listenedAt: result.listenedAt,
					pedagogyVersion,
				});
			}

			// Serve authenticated MP3 audio for a listening briefing (with HTTP Range support)
			const audioMatch = url.pathname.match(/^\/briefings\/([^/]+)\/audio$/);
			if (request.method === "GET" && audioMatch?.[1]) {
				const briefingId = decodeURIComponent(audioMatch[1]);
				return buildBriefingAudioResponse(
					this.ctx.storage.sql,
					briefingId,
					request.headers.get("range"),
					CORS_HEADERS,
				);
			}

			// Mint OpenAI Realtime GA ephemeral secret
			if (request.method === "POST" && url.pathname === "/session") {
				const apiKey = this.#resolveApiKey(request);
				if (!apiKey) {
					return errorResponse(
						"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
						401,
					);
				}
				const body = (await request.json().catch(() => ({}))) as {
					model?: string;
					voice?: string;
					instructions?: string;
				};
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
				return new Response(text, {
					status: response.status,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}

			// Scene Designer subagent
			if (request.method === "POST" && url.pathname === "/design-scene") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
				};
				return await this.#proxyStructuredChat(request, body);
			}

			// Bidirectional Phrase Mapper subagent (auto-persists onto message row if messageId given)
			if (request.method === "POST" && url.pathname === "/map-phrases") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
					messageId?: string;
				};
				return await this.#proxyStructuredChat(request, body, { persistPhrases: true });
			}

			// Durable Context Compression
			if (request.method === "POST" && url.pathname === "/compress-context") {
				const body = (await request.json()) as {
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
					schema?: Record<string, unknown>;
				};
				return await this.#proxyStructuredChat(request, body);
			}

			// Append an overheard ambient utterance to the durable pi-durable ambient subagent
			if (request.method === "POST" && url.pathname === "/ambient/utterance") {
				const body = (await request.json()) as {
					id?: string;
					text?: string;
					timestamp?: number;
				};
				const cleaned = body.text?.trim();
				if (!cleaned) {
					return errorResponse("Missing utterance text", 400);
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

				return jsonResponse({
					ok: true,
					id,
					autoResetTriggered,
					ambient: this.#getAmbientState(),
				});
			}

			// Manually reset the ambient subagent context
			if (request.method === "POST" && url.pathname === "/ambient/reset") {
				await this.#resetAmbientContext("manual");
				return jsonResponse({ ok: true, ambient: this.#getAmbientState() });
			}

			// Ask the durable pi-durable ambient subagent a question about the overheard TV show / room
			if (request.method === "POST" && url.pathname === "/ask-ambient") {
				const body = (await request.json()) as {
					question?: string;
					targetLanguage?: string | null;
					model?: string;
					systemPrompt?: string;
					userPrompt?: string;
				};

				// Direct question -> run through the durable pi-durable ambient conversation!
				if (body.question && !body.systemPrompt) {
					const expired = await this.#resetAmbientIfExpired(Date.now());
					const ambientState = this.#getAmbientState();
					if (expired || ambientState.utterances.length === 0) {
						return jsonResponse({
							answer:
								"I haven't heard any ambient conversation in the last hour yet. Turn on Listen mode for a moment so I can hear what's playing.",
							source: "pi-durable",
							utteranceCount: 0,
							ambient: ambientState,
						});
					}

					const apiKey = this.#resolveApiKey(request);
					if (!apiKey) {
						return errorResponse(
							"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
							401,
						);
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

						return jsonResponse({
							answer: text || "I heard the conversation, but couldn't form an answer.",
							source: "pi-durable",
							utteranceCount: ambientState.utterances.length,
							ambient: ambientState,
						});
					}

					return errorResponse(
						`Ambient subagent did not produce an answer (${settled.status}).`,
						502,
					);
				}

				// Legacy prompt-forwarding mode (compatible with existing clients)
				return await this.#proxyStructuredChat(request, body, { wrapAnswer: true });
			}

			// In-context spoken translation by forking the pi-durable shadow conversation at the user's turn
			if (request.method === "POST" && url.pathname === "/translate-turn") {
				const apiKey = this.#resolveApiKey(request);
				if (!apiKey) {
					return errorResponse(
						"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
						401,
					);
				}
				const body = (await request.json().catch(() => ({}))) as {
					messageId?: string;
					text?: string;
					language?: string;
					languageKey?: string;
				};
				const messageId = body.messageId?.trim();
				if (!messageId) {
					return errorResponse("messageId is required.", 400);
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
				return jsonResponse({ ok: true, messageId, ...result });
			}

			// Speak-aloud cached TTS for translations & phrases
			if (request.method === "POST" && url.pathname === "/tts") {
				const apiKey = this.#resolveApiKey(request);
				if (!apiKey) {
					return errorResponse(
						"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
						401,
					);
				}
				const body = (await request.json().catch(() => ({}))) as {
					text?: string;
					language?: string;
					cefr?: CefrLevel;
				};
				const cleanText = body.text?.trim();
				if (!cleanText) {
					return errorResponse("text is required.", 400);
				}
				if (cleanText.length > 600) {
					return errorResponse("text must be <= 600 characters.", 400);
				}
				const targetLanguage =
					body.language?.trim() || this.#getMeta("learning_language") || "English";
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

			// Non-realtime speech transcription proxy (gpt-transcribe)
			if (request.method === "POST" && url.pathname === "/transcribe") {
				const apiKey = this.#resolveApiKey(request);
				if (!apiKey) {
					return errorResponse(
						"OPENAI_API_KEY is not configured on the Cloudflare Worker.",
						401,
					);
				}
				const contentType = request.headers.get("content-type") ?? "";
				const rawBody = await request.arrayBuffer();
				const response = await fetch(`${this.#getBaseUrl()}/audio/transcriptions`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${apiKey}`,
						"Content-Type": contentType,
					},
					body: rawBody,
				});
				const text = await response.text();
				return new Response(text, {
					status: response.status,
					headers: { "Content-Type": "application/json", ...CORS_HEADERS },
				});
			}

			return errorResponse("Not found.", 404);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unexpected Durable Object error";
			return errorResponse(message, 500);
		}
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
		pathname === "/auth/me" ||
		pathname === "/admin/invites" ||
		pathname === "/session" ||
		pathname === "/state" ||
		pathname.startsWith("/state/") ||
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

export default {
	async fetch(request: Request): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS });
		}

		const url = new URL(request.url);

		// Public health check (no user data exposed)
		if (request.method === "GET" && url.pathname === "/health") {
			return jsonResponse({
				ok: true,
				runtime: "cloudflare-durable-object",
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

		const buildBouncerConfig = (): BouncerConfig => {
			const admins = (env.ALLOWED_EMAILS || "")
				.split(/[\s,;]+/)
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean);
			return {
				issuer: env.BOUNCER_ISSUER || DEFAULT_BOUNCER_ISSUER,
				origin: url.origin,
				waitlist: String(env.BOUNCER_WAITLIST || "") === "true",
				admins,
				requestUsername: true,
			};
		};

		// Public Bouncer OIDC Web PKCE Redirect Flow (for https://openspeak.semistrict.com PWA)
		if (request.method === "GET" && url.pathname === "/auth/bouncer/login") {
			const jwtSecret = env.JWT_SECRET?.trim();
			if (!jwtSecret) {
				return errorResponse("Server auth is not configured (JWT_SECRET missing).", 500);
			}
			try {
				const redirectUri = `${url.origin}/auth/bouncer/callback`;
				const started = await startBouncerWebAuth({
					config: buildBouncerConfig(),
					redirectUri,
				});
				const cookieVal = await signPkceCookie(
					{
						state: started.state,
						codeVerifier: started.codeVerifier,
						configId: started.configId,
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
						Location: started.authorizeUrl,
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
				const result = await exchangeBouncerWebCode({
					config: buildBouncerConfig(),
					code,
					redirectUri: `${url.origin}/auth/bouncer/callback`,
					codeVerifier: pkce.codeVerifier,
					configId: pkce.configId,
					jwtSecret,
				});
				return new Response(null, {
					status: 302,
					headers: {
						Location: `${url.origin}/#bouncer_token=${encodeURIComponent(result.token)}`,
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
				const started = await startBouncerDeviceFlow(buildBouncerConfig());
				return jsonResponse({ ok: true, ...started });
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
			const body = (await request.json().catch(() => ({}))) as {
				deviceCode?: string;
				configId?: string;
			};
			const deviceCode = body.deviceCode?.trim();
			if (!deviceCode) {
				return errorResponse("deviceCode is required.", 400);
			}
			try {
				const result = await pollBouncerDeviceFlow({
					config: buildBouncerConfig(),
					deviceCode,
					configId: body.configId?.trim() || undefined,
					jwtSecret,
				});
				return jsonResponse({ ok: true, ...result });
			} catch (err) {
				return errorResponse(
					err instanceof Error ? err.message : "Bouncer login verification failed.",
					400,
				);
			}
		}

		// Public magic-link auth routes
		if (
			(request.method === "POST" && url.pathname === "/auth/request") ||
			((request.method === "GET" || request.method === "POST") && url.pathname === "/auth/verify")
		) {
			const cleanHeaders = new Headers(request.headers);
			cleanHeaders.delete("x-openspeak-auth-claims");
			cleanHeaders.delete("x-openspeak-user-id");
			const forwarded = new Request(request, { headers: cleanHeaders });
			return authStub.fetch(forwarded);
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
			const adminHeaders = new Headers(request.headers);
			adminHeaders.set(
				"x-openspeak-auth-claims",
				JSON.stringify({ ...claims, role: effectiveRole }),
			);
			const forwarded = new Request(request, { headers: adminHeaders });
			return authStub.fetch(forwarded);
		}

		// Route exclusively to the authenticated user's isolated Durable Object
		const userHeaders = new Headers(request.headers);
		userHeaders.delete("x-openspeak-auth-claims");
		userHeaders.set("x-openspeak-user-id", claims.sub);
		userHeaders.set("x-openspeak-user-email", claims.email);
		const userRequest = new Request(request, { headers: userHeaders });

		const stub = env.OPENSPEAK_DO.getByName(claims.sub);
		return stub.fetch(userRequest);
	},
} satisfies ExportedHandler;
