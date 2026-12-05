import { synthesizeViaRealtimeWebSocket } from "./realtimeTts.ts";

export type CefrLevel = "A0" | "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

export interface PhraseSegment {
	text: string;
	translation: string;
	literal?: string;
}

export interface BriefingSegment {
	id: string;
	text: string;
	translation: string;
	phrases: PhraseSegment[];
	startMs: number;
	endMs: number;
}

export interface ListeningBriefing {
	id: string;
	languageKey: string;
	language: string;
	title: string;
	topic: string;
	seriesTag?: string;
	islandId?: string;
	targetCefr: CefrLevel;
	voice: string;
	audioDurationMs: number;
	hasAudio: boolean;
	segments: BriefingSegment[];
	comprehensionPrompt: string;
	recycledLexicalIds: string[];
	createdAt: number;
	listenedAt: number | null;
}

export type CorrectionStyle = "gentle_recast" | "explicit_brief" | "flow_first";

export interface ConversationalIsland {
	id: string;
	languageKey: string;
	title: string;
	topic: string;
	keyPhrases: string[];
	readiness: "seed" | "building" | "fluent";
	createdAt: number;
	lastPracticedAt: number | null;
}

export interface LearnerProfile {
	displayName: string;
	nativeLanguage: string;
	occupation: string;
	interests: string[];
	hobbies: string[];
	goalsByLanguage: Record<string, string>;
	islands: ConversationalIsland[];
	correctionStyle: CorrectionStyle;
	updatedAt: number;
}

export interface SubSkillScores {
	speakingFluency: number;
	lexicalRange: number;
	grammarAccuracy: number;
	listeningComprehension: number;
	pragmatics: number;
}

export interface CanDoMilestone {
	id: string;
	level: CefrLevel;
	domain: string;
	statement: string;
	achievedAt: number;
	evidenceQuote?: string;
}

export type ErrorCategory = "grammar" | "vocab" | "pronunciation" | "pragmatics" | "register";

export interface RecurringError {
	id: string;
	pattern: string;
	category: ErrorCategory;
	exampleWrong?: string;
	exampleRight?: string;
	count: number;
	lastSeenAt: number;
	resolvedAt?: number | null;
}

export interface LanguageProficiency {
	languageKey: string;
	displayName: string;
	cefr: CefrLevel;
	numericLevel: number;
	confidence: number;
	subSkills: SubSkillScores;
	assessedUserTurns: number;
	totalUserTurns: number;
	milestones: CanDoMilestone[];
	recurringErrors: RecurringError[];
	notes: string;
	selfReportedCefr?: CefrLevel | null;
	lastAssessedAt: number | null;
	lastPromotedAt: number | null;
	updatedAt: number;
}

export type LexicalSource =
	| "phrase_hold"
	| "scene_item"
	| "ambient_qa"
	| "briefing_hold"
	| "assessor_gap";

export type LexicalState = "new" | "learning" | "review" | "mastered";

export interface LexicalItem {
	id: string;
	languageKey: string;
	phrase: string;
	normalizedPhrase: string;
	translation: string;
	literal?: string;
	contextSentence?: string;
	category?: string;
	source: LexicalSource;
	state: LexicalState;
	stabilityDays: number;
	difficulty: number;
	reps: number;
	lapses: number;
	dueAt: number;
	lastSeenAt: number;
	lastInjectedAt: number | null;
	lastProducedAt: number | null;
	createdAt: number;
}

/**
 * Flexible profile input accepted by prompt/briefing generators so callers can
 * pass either a full LearnerProfile or a partial snapshot.
 */
export interface BriefingProfileInput {
	displayName?: string;
	nativeLanguage?: string;
	occupation?: string;
	interests?: string[];
	hobbies?: string[];
	goalsByLanguage?: Record<string, string>;
	islands?: Array<{
		id: string;
		languageKey: string;
		title: string;
		topic: string;
		keyPhrases?: string[];
		readiness?: "seed" | "building" | "fluent";
	}>;
	correctionStyle?: CorrectionStyle;
}

export interface BriefingProficiencyInput {
	languageKey?: string;
	displayName?: string;
	cefr: CefrLevel;
	numericLevel?: number;
	recurringErrors?: Array<{
		pattern: string;
		category?: ErrorCategory;
		exampleWrong?: string;
		exampleRight?: string;
		resolvedAt?: number | null;
	}>;
	notes?: string;
}

export interface BriefingLexicalItemInput {
	id: string;
	phrase: string;
	normalizedPhrase?: string;
	translation: string;
	literal?: string;
}

export type BriefingSqlValue = ArrayBuffer | string | number | null;

export interface BriefingSqlStorage {
	exec<T extends Record<string, BriefingSqlValue> = Record<string, BriefingSqlValue>>(
		query: string,
		...bindings: unknown[]
	): { toArray(): T[] };
}

export type SupportedTtsVoice = "marin" | "coral" | "shimmer" | "sage" | "alloy" | "verse";

export interface TtsVoiceConfig {
	voice: SupportedTtsVoice;
	instructions: string;
}

export interface BuildBriefingPromptsInput {
	language: string;
	targetCefr: CefrLevel;
	profile?: BriefingProfileInput | null;
	proficiency?: BriefingProficiencyInput | null;
	dueItems?: BriefingLexicalItemInput[];
	topicOverride?: string | null;
	seriesTag?: string | null;
	islandId?: string | null;
	recentTitles?: string[];
}

export interface BriefingPrompts {
	systemPrompt: string;
	userPrompt: string;
}

export interface RawPhraseSegment {
	text: string;
	translation: string;
	literal?: string;
}

export interface GenerateListeningBriefingOptions {
	sql: BriefingSqlStorage;
	apiKey: string;
	baseUrl?: string;
	subagentModel?: string;
	ttsModel?: string;
	language: string;
	languageKey?: string | null;
	targetCefr?: CefrLevel | null;
	profile?: BriefingProfileInput | null;
	proficiency?: BriefingProficiencyInput | null;
	dueItems?: BriefingLexicalItemInput[];
	topic?: string | null;
	seriesTag?: string | null;
	islandId?: string | null;
	maxAudioBlobs?: number;
	recentTitles?: string[];
	skipMetadataInsert?: boolean;
	now?: number;
	fetchFn?: typeof fetch;
}

export interface MarkBriefingListenedResult {
	ok: boolean;
	listenedAt: number | null;
}

export const DEFAULT_SUBAGENT_MODEL = "gpt-6.2-sol";
export const DEFAULT_TTS_MODEL = "gpt-realtime-2.1-mini";
export const DEFAULT_API_BASE_URL = "https://api.openai.com/v1";
export const INTER_SEGMENT_PAUSE_MS = 350;
export const DEFAULT_MAX_AUDIO_BLOBS = 10;

export const BRIEFING_JSON_SCHEMA = {
	name: "listening_briefing",
	strict: true,
	schema: {
		type: "object",
		additionalProperties: false,
		required: ["title", "topic", "seriesTag", "comprehensionPrompt", "segments"],
		properties: {
			title: { type: "string" },
			topic: { type: "string" },
			seriesTag: { type: "string" },
			comprehensionPrompt: { type: "string" },
			segments: {
				type: "array",
				items: {
					type: "object",
					additionalProperties: false,
					required: ["text", "translation", "phrases"],
					properties: {
						text: { type: "string" },
						translation: { type: "string" },
						phrases: {
							type: "array",
							items: {
								type: "object",
								additionalProperties: false,
								required: ["text", "translation", "literal"],
								properties: {
									text: { type: "string" },
									translation: { type: "string" },
									literal: { type: "string" },
								},
							},
						},
					},
				},
			},
		},
	},
} as const;

interface RawBriefingResponse {
	title: string;
	topic: string;
	seriesTag: string;
	comprehensionPrompt: string;
	segments: Array<{
		text: string;
		translation: string;
		phrases: Array<{
			text: string;
			translation: string;
			literal: string;
		}>;
	}>;
}

interface ChatCompletionsPayload {
	choices?: Array<{
		message?: {
			content?: string | null;
			refusal?: string | null;
		};
	}>;
	error?: { message?: string };
}

interface BriefingRow extends Record<string, BriefingSqlValue> {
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

interface BriefingAudioRow extends Record<string, BriefingSqlValue> {
	mime_type: string;
	audio_bytes: ArrayBuffer;
	size_bytes: number;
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

export function getCefrTtsSpeed(cefr: CefrLevel): number {
	switch (cefr) {
		case "A0":
		case "A1":
			return 0.85;
		case "A2":
			return 0.92;
		case "B1":
			return 0.97;
		case "B2":
		case "C1":
		case "C2":
			return 1.0;
	}
}

function getPaceInstruction(cefr?: CefrLevel): string {
	switch (cefr) {
		case "A0":
		case "A1":
			return "a clear, unhurried, encouraging storytelling pace with gentle pauses between sentences";
		case "A2":
			return "a clear, measured conversational pace with clean articulation";
		case "B1":
			return "a natural, clear podcast storytelling pace";
		case "B2":
		case "C1":
		case "C2":
			return "an authentic, natural native podcast pace";
		default:
			return "a clear, warm, natural storytelling pace";
	}
}

export function resolveTtsVoiceForLanguage(
	language: string | null | undefined,
	cefr?: CefrLevel,
): TtsVoiceConfig {
	const displayLanguage = language?.trim() || "target language";
	const key = normalizeLanguageKey(language);
	let voice: SupportedTtsVoice;
	switch (key) {
		case "japanese":
		case "korean":
			voice = "shimmer";
			break;
		case "french":
		case "portuguese":
			voice = "coral";
			break;
		case "german":
		case "arabic":
			voice = "sage";
			break;
		case "chinese":
		case "russian":
			voice = "alloy";
			break;
		case "hindi":
		case "italian":
			voice = "verse";
			break;
		case "spanish":
		default:
			voice = "marin";
			break;
	}

	const pace = getPaceInstruction(cefr);
	const instructions = `Speak naturally with an authentic native ${displayLanguage} accent at ${pace}. Use warm, expressive intonation like a friendly host recording a short personal audio story.`;
	return { voice, instructions };
}

interface CefrBriefingSpec {
	segmentCount: string;
	wordRange: string;
	complexity: string;
	repetition: string;
}

function getCefrBriefingSpec(cefr: CefrLevel): CefrBriefingSpec {
	switch (cefr) {
		case "A0":
		case "A1":
			return {
				segmentCount: "5-6",
				wordRange: "90-130 words",
				complexity:
					"Very short, crystal-clear sentences using high-frequency everyday structures (96-98% familiar words + 2-3 gentle i+1 stretch phrases). Present tense and concrete connectors.",
				repetition:
					"Weave each provided due/target phrase naturally 2-3 times across different clear sentences so the learner recognizes it effortlessly by ear.",
			};
		case "A2":
			return {
				segmentCount: "6-7",
				wordRange: "130-170 words",
				complexity:
					"Clear conversational sentences using familiar everyday grammar plus simple past/future narration and basic connectors (95-98% familiar words + 3-4 i+1 stretch phrases).",
				repetition:
					"Weave each provided due/target phrase organically 2 times across varied contexts without sounding repetitive or textbook-like.",
			};
		case "B1":
			return {
				segmentCount: "6-8",
				wordRange: "170-210 words",
				complexity:
					"Engaging spoken narrative with natural connectors, personal anecdotes, and mild opinions (95-97% familiar vocabulary + 4 i+1 stretch phrases).",
				repetition:
					"Weave each provided due/target phrase organically 2 times when possible so it feels like authentic narrow-listening input.",
			};
		case "B2":
		case "C1":
		case "C2":
			return {
				segmentCount: "6-8",
				wordRange: "185-240 words",
				complexity:
					"Authentic native micro-podcast commentary with natural collocations, idiomatic turns of phrase, nuance, and perspective shifts calibrated to i+1 (95-98% comprehensible with 4-5 rich stretch expressions).",
				repetition:
					"Weave provided due/target phrases naturally 1-2 times in vivid, idiomatic contexts.",
			};
	}
}

export function buildBriefingPrompts(input: BuildBriefingPromptsInput): BriefingPrompts {
	const language = input.language.trim() || "the target language";
	const languageKey = normalizeLanguageKey(language);
	const targetCefr = input.targetCefr;
	const spec = getCefrBriefingSpec(targetCefr);
	const nativeLanguage = input.profile?.nativeLanguage?.trim() || "English";
	const dueItems = (input.dueItems ?? []).slice(0, 4);
	const recentTitles = (input.recentTitles ?? [])
		.map((title) => title.trim())
		.filter((title) => title.length > 0)
		.slice(0, 8);

	const islands = input.profile?.islands ?? [];
	const matchingIsland =
		(input.islandId ? islands.find((island) => island.id === input.islandId) : undefined) ??
		(languageKey
			? islands.find((island) => normalizeLanguageKey(island.languageKey) === languageKey)
			: undefined);

	const languageGoal =
		languageKey && input.profile?.goalsByLanguage
			? input.profile.goalsByLanguage[languageKey]
			: undefined;

	const activeErrors = (input.proficiency?.recurringErrors ?? [])
		.filter((err) => !err.resolvedAt)
		.slice(0, 3);

	const systemPrompt = [
		`You are OpenSpeak's Narrow Listening micro-podcast writer creating a compelling, comprehensible i+1 audio story in ${language} calibrated to CEFR ${targetCefr}.`,
		`Target structure: ${spec.segmentCount} spoken segments totaling approximately ${spec.wordRange} in ${language}.`,
		`Linguistic calibration (${targetCefr} i+1): ${spec.complexity}`,
		`Lexical recycling rule: ${spec.repetition}`,
		"Pedagogical rules:",
		`1. Write authentic, enjoyable adult spoken ${language} (never childish textbook drills) centered on the learner's real life, interests, hobbies, occupation, or conversational island.`,
		`2. Each segment has 1-2 natural spoken sentences in ${language} ("text"), a natural ${nativeLanguage} translation ("translation"), and pre-mapped clickable multi-word phrases ("phrases").`,
		'3. Phrase mapping invariant (CRITICAL): For every segment, group words into natural grammatical/idiomatic chunks rather than word-by-word splits, and ensure EVERY character of segment.text appears in exact order across segment.phrases (attach trailing spaces or punctuation to their phrase so concatenating phrases reproduces segment.text verbatim). Put a brief phonetic reading (hiragana/romaji/pinyin/romanization for non-Latin scripts) or brief literal/grammar note in "literal" when helpful, otherwise "".',
		`4. "comprehensionPrompt" must be a single warm, casual follow-up question in ${language} calibrated to ${targetCefr} that a live voice tutor can ask right after the listener finishes.`,
		'5. "seriesTag" must be a concise lowercase kebab-case Narrow Listening series slug (e.g. "pour-over-coffee" or "kyoto-commute"), reusing the requested seriesTag if one is provided.',
		"6. Return strictly valid JSON matching the schema with no markdown or extra commentary.",
	].join("\n");

	const contextLines: string[] = [
		`Target language: ${language}`,
		`Target CEFR level (i+1): ${targetCefr}`,
		`Translation language: ${nativeLanguage}`,
	];

	if (input.topicOverride?.trim()) {
		contextLines.push(`Requested episode topic (PRIORITIZE THIS): ${input.topicOverride.trim()}`);
	}

	if (input.seriesTag?.trim()) {
		contextLines.push(
			`Narrow Listening series to continue (keep this exact seriesTag): ${input.seriesTag.trim()}`,
		);
	}

	if (input.profile) {
		const profileBits: string[] = [];
		if (input.profile.occupation?.trim()) {
			profileBits.push(`Occupation: ${input.profile.occupation.trim()}`);
		}
		if (input.profile.interests && input.profile.interests.length > 0) {
			profileBits.push(`Interests: ${input.profile.interests.slice(0, 8).join(", ")}`);
		}
		if (input.profile.hobbies && input.profile.hobbies.length > 0) {
			profileBits.push(`Hobbies: ${input.profile.hobbies.slice(0, 8).join(", ")}`);
		}
		if (languageGoal?.trim()) {
			profileBits.push(`Learning goal for ${language}: ${languageGoal.trim()}`);
		}
		if (profileBits.length > 0) {
			contextLines.push("Learner background:\n- " + profileBits.join("\n- "));
		}
	}

	if (matchingIsland) {
		const islandDetail = [
			`Active Conversational Island: "${matchingIsland.title}" — ${matchingIsland.topic}`,
			matchingIsland.keyPhrases && matchingIsland.keyPhrases.length > 0
				? `Island anchor phrases: ${matchingIsland.keyPhrases.slice(0, 6).join(", ")}`
				: "",
		]
			.filter(Boolean)
			.join("\n");
		contextLines.push(islandDetail);
	}

	if (input.proficiency?.notes?.trim()) {
		contextLines.push(`Tutor calibration note: ${input.proficiency.notes.trim()}`);
	}

	if (activeErrors.length > 0) {
		contextLines.push(
			"Subtly model natural correct usage for these recurring learner error areas (do NOT lecture):\n" +
				activeErrors
					.map((err) => {
						const example = err.exampleRight ? ` (e.g. "${err.exampleRight}")` : "";
						return `- ${err.pattern}${example}`;
					})
					.join("\n"),
		);
	}

	if (dueItems.length > 0) {
		contextLines.push(
			"Due SRS phrases to weave organically into the story (aim to include each 2x naturally when possible):\n" +
				dueItems
					.map((item) => {
						const lit = item.literal?.trim() ? ` [${item.literal.trim()}]` : "";
						return `- "${item.phrase}"${lit} — ${item.translation}`;
					})
					.join("\n"),
		);
	}

	if (recentTitles.length > 0) {
		contextLines.push(
			"Recent episode titles (DO NOT duplicate or closely repeat any of these; explore a fresh angle or next episode in the series):\n" +
				recentTitles.map((title) => `- ${title}`).join("\n"),
		);
	}

	return {
		systemPrompt,
		userPrompt: contextLines.join("\n\n"),
	};
}

const TRAILING_ATTACH_RE = /^[\s.,!?。、！？;:」』）)"'”’]+$/;
const WHITESPACE_ONLY_RE = /^\s+$/;

export function normalizeSegmentPhrases(
	text: string,
	rawPhrases: ReadonlyArray<RawPhraseSegment> | null | undefined,
	fallbackTranslation?: string,
): PhraseSegment[] {
	const trimmedOriginal = text.trim();
	if (!trimmedOriginal) {
		return [];
	}

	const validPhrases = (rawPhrases ?? []).filter(
		(phrase) => typeof phrase?.text === "string" && phrase.text.length > 0,
	);

	if (validPhrases.length === 0) {
		return [
			{
				text: trimmedOriginal,
				translation: fallbackTranslation?.trim() || trimmedOriginal,
			},
		];
	}

	const normalized: PhraseSegment[] = [];
	let cursor = 0;

	for (const raw of validPhrases) {
		let candidateText = raw.text;
		let idx = trimmedOriginal.indexOf(candidateText, cursor);
		if (idx === -1) {
			const trimmedCandidate = candidateText.trim();
			if (trimmedCandidate.length > 0 && trimmedCandidate !== candidateText) {
				idx = trimmedOriginal.indexOf(trimmedCandidate, cursor);
				if (idx !== -1) {
					candidateText = trimmedCandidate;
				}
			}
		}

		// Skip hallucinated or out-of-order phrases so we never break the exact-character invariant.
		if (idx === -1) {
			continue;
		}

		if (idx > cursor) {
			const gap = trimmedOriginal.slice(cursor, idx);
			if (normalized.length > 0 && (WHITESPACE_ONLY_RE.test(gap) || TRAILING_ATTACH_RE.test(gap))) {
				const last = normalized[normalized.length - 1];
				if (last) {
					last.text += gap;
				}
			} else if (gap.length > 0) {
				normalized.push({ text: gap, translation: "" });
			}
			cursor = idx;
		}

		const literal = raw.literal?.trim();
		const segment: PhraseSegment = {
			text: candidateText,
			translation: raw.translation?.trim() || "",
			...(literal ? { literal } : {}),
		};
		normalized.push(segment);
		cursor = idx + candidateText.length;
	}

	if (normalized.length === 0) {
		return [
			{
				text: trimmedOriginal,
				translation: fallbackTranslation?.trim() || trimmedOriginal,
			},
		];
	}

	if (cursor < trimmedOriginal.length) {
		const trailing = trimmedOriginal.slice(cursor);
		if (TRAILING_ATTACH_RE.test(trailing)) {
			const last = normalized[normalized.length - 1];
			if (last) {
				last.text += trailing;
			}
		} else {
			normalized.push({ text: trailing, translation: "" });
		}
	}

	return normalized;
}

const CJK_KANA_HANGUL_RE =
	/[\u1100-\u11FF\u3040-\u309F\u30A0-\u30FF\u3130-\u318F\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const SENTENCE_PUNCT_RE = /[.!?。！？]/;
const MINOR_PUNCT_RE = /[,;:、，；：\-—–()[\]{}「」『』"'""''¿¡]/;

export function computeTextSpeechWeight(text: string): number {
	let weight = 0;
	for (const ch of text) {
		if (WHITESPACE_ONLY_RE.test(ch)) {
			continue;
		}
		if (CJK_KANA_HANGUL_RE.test(ch)) {
			weight += 2.2;
		} else if (SENTENCE_PUNCT_RE.test(ch)) {
			weight += 0.5;
		} else if (MINOR_PUNCT_RE.test(ch)) {
			weight += 0.25;
		} else {
			weight += 1.0;
		}
	}
	return Math.max(1, weight);
}

export function allocateSegmentTimestamps<T extends { text: string }>(
	segments: ReadonlyArray<T>,
	totalDurationMs: number,
): Array<T & { startMs: number; endMs: number }> {
	const count = segments.length;
	if (count === 0) {
		return [];
	}

	const safeTotal = Math.max(0, Math.round(totalDurationMs));
	if (count === 1) {
		const only = segments[0]!;
		return [{ ...only, startMs: 0, endMs: safeTotal }];
	}

	const gapCount = count - 1;
	const pauseMs =
		safeTotal > 0 ? Math.min(INTER_SEGMENT_PAUSE_MS, Math.floor((safeTotal * 0.3) / gapCount)) : 0;
	const speechBudgetMs = Math.max(0, safeTotal - pauseMs * gapCount);

	const weights = segments.map((seg) => computeTextSpeechWeight(seg.text));
	const totalWeight = weights.reduce((acc, w) => acc + w, 0);

	const result: Array<T & { startMs: number; endMs: number }> = [];
	let cumWeight = 0;

	for (let i = 0; i < count; i += 1) {
		const seg = segments[i]!;
		const startFloat = (cumWeight / totalWeight) * speechBudgetMs + i * pauseMs;
		cumWeight += weights[i]!;
		const endFloat = (cumWeight / totalWeight) * speechBudgetMs + i * pauseMs;

		const startMs = i === 0 ? 0 : Math.min(safeTotal, Math.round(startFloat));
		const endMs =
			i === count - 1 ? safeTotal : Math.min(safeTotal, Math.max(startMs, Math.round(endFloat)));

		result.push({
			...seg,
			startMs,
			endMs,
		});
	}

	return result;
}

const MPEG1_LAYER3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_LAYER3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000];
const MPEG2_SAMPLE_RATES = [22050, 24000, 16000];
const MPEG25_SAMPLE_RATES = [11025, 12000, 8000];

function toUint8Array(data: Uint8Array | ArrayBuffer | null | undefined): Uint8Array | null {
	if (!data) {
		return null;
	}
	if (data instanceof Uint8Array) {
		return data;
	}
	return new Uint8Array(data);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
	return (
		(((bytes[offset] ?? 0) << 24) >>> 0) |
		((bytes[offset + 1] ?? 0) << 16) |
		((bytes[offset + 2] ?? 0) << 8) |
		(bytes[offset + 3] ?? 0)
	);
}

function parseMp3HeaderDurationMs(bytes: Uint8Array): number | null {
	if (bytes.byteLength < 4) {
		return null;
	}

	let startOffset = 0;
	// Skip ID3v2 header if present ("ID3")
	if (bytes.byteLength >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
		const id3Size =
			(((bytes[6] ?? 0) & 0x7f) << 21) |
			(((bytes[7] ?? 0) & 0x7f) << 14) |
			(((bytes[8] ?? 0) & 0x7f) << 7) |
			((bytes[9] ?? 0) & 0x7f);
		const hasFooter = ((bytes[5] ?? 0) & 0x10) !== 0;
		startOffset = 10 + id3Size + (hasFooter ? 10 : 0);
		if (startOffset >= bytes.byteLength - 4) {
			return null;
		}
	}

	// Detect trailing ID3v1 tag ("TAG")
	let endOffset = bytes.byteLength;
	if (
		bytes.byteLength - startOffset > 128 &&
		bytes[bytes.byteLength - 128] === 0x54 &&
		bytes[bytes.byteLength - 127] === 0x41 &&
		bytes[bytes.byteLength - 126] === 0x47
	) {
		endOffset = bytes.byteLength - 128;
	}

	const scanLimit = Math.min(endOffset - 4, startOffset + 4096);
	for (let i = startOffset; i <= scanLimit; i += 1) {
		const b0 = bytes[i] ?? 0;
		const b1 = bytes[i + 1] ?? 0;
		const b2 = bytes[i + 2] ?? 0;
		const b3 = bytes[i + 3] ?? 0;

		if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) {
			continue;
		}

		const versionBits = (b1 >> 3) & 0x03;
		const layerBits = (b1 >> 1) & 0x03;
		const bitrateIndex = (b2 >> 4) & 0x0f;
		const sampleRateIndex = (b2 >> 2) & 0x03;
		const padding = (b2 >> 1) & 0x01;
		const channelMode = (b3 >> 6) & 0x03;

		// Layer III only (layerBits === 1), exclude reserved version (1) and invalid indices
		if (versionBits === 1 || layerBits !== 1 || sampleRateIndex === 3) {
			continue;
		}

		const isMpeg1 = versionBits === 3;
		const bitrateKbps = isMpeg1
			? (MPEG1_LAYER3_BITRATES[bitrateIndex] ?? 0)
			: (MPEG2_LAYER3_BITRATES[bitrateIndex] ?? 0);
		const sampleRate =
			versionBits === 3
				? (MPEG1_SAMPLE_RATES[sampleRateIndex] ?? 0)
				: versionBits === 2
					? (MPEG2_SAMPLE_RATES[sampleRateIndex] ?? 0)
					: (MPEG25_SAMPLE_RATES[sampleRateIndex] ?? 0);

		if (bitrateKbps <= 0 || sampleRate <= 0) {
			continue;
		}

		const samplesPerFrame = isMpeg1 ? 1152 : 576;
		const frameLength =
			Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding;

		// If the payload is large enough to hold a second frame, verify a second frame sync
		// to avoid false positives on random 0xFF 0xE0 byte sequences.
		if (i + frameLength + 2 <= endOffset) {
			const next0 = bytes[i + frameLength] ?? 0;
			const next1 = bytes[i + frameLength + 1] ?? 0;
			if (next0 !== 0xff || (next1 & 0xe0) !== 0xe0) {
				continue;
			}
		}

		// Check for Xing / Info VBR header inside this first frame
		const sideInfoSize = isMpeg1 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17;
		const xingOffset = i + 4 + sideInfoSize;
		if (xingOffset + 12 <= endOffset) {
			const tag = String.fromCharCode(
				bytes[xingOffset] ?? 0,
				bytes[xingOffset + 1] ?? 0,
				bytes[xingOffset + 2] ?? 0,
				bytes[xingOffset + 3] ?? 0,
			);
			if (tag === "Xing" || tag === "Info") {
				const flags = readUint32BE(bytes, xingOffset + 4);
				if ((flags & 0x01) !== 0) {
					const frameCount = readUint32BE(bytes, xingOffset + 8);
					if (frameCount > 0) {
						return Math.round((frameCount * samplesPerFrame * 1000) / sampleRate);
					}
				}
			}
		}

		const audioBytes = Math.max(0, endOffset - i);
		if (audioBytes === 0) {
			return null;
		}
		return Math.max(100, Math.round((audioBytes * 8) / bitrateKbps));
	}

	return null;
}

export function estimateMp3DurationMs(
	mp3Bytes: Uint8Array | ArrayBuffer | null | undefined,
	segments: ReadonlyArray<{ text: string }>,
	cefr?: CefrLevel,
): number {
	const bytes = toUint8Array(mp3Bytes);
	if (bytes && bytes.byteLength >= 4) {
		const parsedMs = parseMp3HeaderDurationMs(bytes);
		if (parsedMs !== null && Number.isFinite(parsedMs) && parsedMs > 0) {
			return parsedMs;
		}
	}

	if (segments.length === 0) {
		return 0;
	}

	const totalWeight = segments.reduce((acc, seg) => acc + computeTextSpeechWeight(seg.text), 0);
	const speed = cefr ? getCefrTtsSpeed(cefr) : 0.95;
	// ~14.5 weighted chars/sec at 1.0x speed (~145-155 wpm in Latin; ~6.5 chars/sec in CJK)
	const weightedCharsPerSecond = 14.5 * speed;
	const speechMs = (totalWeight / weightedCharsPerSecond) * 1000;
	const pauseMs = Math.max(0, segments.length - 1) * INTER_SEGMENT_PAUSE_MS;
	return Math.max(1000, Math.round(speechMs + pauseMs));
}

export function ensureBriefingTables(sql: BriefingSqlStorage): void {
	sql.exec(`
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
}

function normalizeForMatch(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[\p{P}\p{S}\s]+/gu, "");
}

function detectRecycledLexicalIds(
	segments: ReadonlyArray<{ text: string }>,
	dueItems: ReadonlyArray<BriefingLexicalItemInput>,
): string[] {
	if (dueItems.length === 0 || segments.length === 0) {
		return [];
	}
	const fullNormalized = normalizeForMatch(segments.map((seg) => seg.text).join(" "));
	if (!fullNormalized) {
		return [];
	}
	const matched: string[] = [];
	for (const item of dueItems) {
		const needle = normalizeForMatch(item.normalizedPhrase || item.phrase);
		if (needle.length > 0 && fullNormalized.includes(needle)) {
			matched.push(item.id);
		}
	}
	return matched;
}

function safeParseJson<T>(raw: string, fallback: T): T {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

function rowToBriefing(row: BriefingRow): ListeningBriefing {
	const segments = safeParseJson<BriefingSegment[]>(row.segments_json, []);
	const recycledLexicalIds = safeParseJson<string[]>(row.recycled_lexical_ids_json, []);
	const cefr = (
		["A0", "A1", "A2", "B1", "B2", "C1", "C2"].includes(row.target_cefr) ? row.target_cefr : "A1"
	) as CefrLevel;

	return {
		id: row.id,
		languageKey: row.language_key,
		language: row.language,
		title: row.title,
		topic: row.topic,
		...(row.series_tag ? { seriesTag: row.series_tag } : {}),
		...(row.island_id ? { islandId: row.island_id } : {}),
		targetCefr: cefr,
		voice: row.voice,
		audioDurationMs: row.audio_duration_ms,
		hasAudio: row.has_audio === 1,
		segments: Array.isArray(segments) ? segments : [],
		comprehensionPrompt: row.comprehension_prompt,
		recycledLexicalIds: Array.isArray(recycledLexicalIds) ? recycledLexicalIds : [],
		createdAt: row.created_at,
		listenedAt: typeof row.listened_at === "number" ? row.listened_at : null,
	};
}

export function pruneBriefingAudio(
	sql: BriefingSqlStorage,
	keepLatest = DEFAULT_MAX_AUDIO_BLOBS,
): number {
	ensureBriefingTables(sql);
	const limit = Math.max(0, Math.floor(keepLatest));
	const rows = sql
		.exec<{ briefing_id: string }>(
			"SELECT briefing_id FROM openspeak_briefing_audio ORDER BY created_at DESC, briefing_id DESC",
		)
		.toArray();

	if (rows.length <= limit) {
		return 0;
	}

	const toDelete = rows.slice(limit);
	for (const row of toDelete) {
		sql.exec("DELETE FROM openspeak_briefing_audio WHERE briefing_id = ?", row.briefing_id);
	}
	return toDelete.length;
}

export function listBriefings(
	sql: BriefingSqlStorage,
	languageKey?: string | null,
	limit = 20,
): ListeningBriefing[] {
	ensureBriefingTables(sql);
	const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
	const normalizedKey = normalizeLanguageKey(languageKey);

	const baseSelect = `
		SELECT
			b.id,
			b.language_key,
			b.language,
			b.title,
			b.topic,
			b.series_tag,
			b.island_id,
			b.target_cefr,
			b.voice,
			b.audio_duration_ms,
			b.segments_json,
			b.comprehension_prompt,
			b.recycled_lexical_ids_json,
			b.created_at,
			b.listened_at,
			CASE WHEN a.briefing_id IS NOT NULL AND a.size_bytes > 0 THEN 1 ELSE 0 END AS has_audio
		FROM openspeak_briefings b
		LEFT JOIN openspeak_briefing_audio a ON a.briefing_id = b.id
	`;

	const rows = normalizedKey
		? sql
				.exec<BriefingRow>(
					`${baseSelect} WHERE b.language_key = ? ORDER BY b.created_at DESC, b.id DESC LIMIT ?`,
					normalizedKey,
					safeLimit,
				)
				.toArray()
		: sql
				.exec<BriefingRow>(`${baseSelect} ORDER BY b.created_at DESC, b.id DESC LIMIT ?`, safeLimit)
				.toArray();

	return rows.map(rowToBriefing);
}

export function getLatestBriefing(
	sql: BriefingSqlStorage,
	languageKey?: string | null,
): ListeningBriefing | null {
	return listBriefings(sql, languageKey, 1)[0] ?? null;
}

export function markBriefingListened(
	sql: BriefingSqlStorage,
	briefingId: string,
	now = Date.now(),
): MarkBriefingListenedResult {
	ensureBriefingTables(sql);
	const existing = sql
		.exec<{ id: string }>("SELECT id FROM openspeak_briefings WHERE id = ?", briefingId)
		.toArray();
	if (existing.length === 0) {
		return { ok: false, listenedAt: null };
	}
	sql.exec("UPDATE openspeak_briefings SET listened_at = ? WHERE id = ?", now, briefingId);
	return { ok: true, listenedAt: now };
}

function parseByteRange(
	rangeHeader: string,
	totalLength: number,
): { start: number; end: number } | null {
	const trimmed = rangeHeader.trim();
	const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
	if (!match) {
		return null;
	}

	const startStr = match[1] ?? "";
	const endStr = match[2] ?? "";

	if (startStr === "" && endStr === "") {
		return null;
	}

	if (totalLength <= 0) {
		return null;
	}

	// Suffix byte range: bytes=-N
	if (startStr === "") {
		const suffixLength = Number.parseInt(endStr, 10);
		if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
			return null;
		}
		const start = Math.max(0, totalLength - suffixLength);
		return { start, end: totalLength - 1 };
	}

	const start = Number.parseInt(startStr, 10);
	if (!Number.isFinite(start) || start < 0 || start >= totalLength) {
		return null;
	}

	// Open-ended byte range: bytes=start-
	if (endStr === "") {
		return { start, end: totalLength - 1 };
	}

	const requestedEnd = Number.parseInt(endStr, 10);
	if (!Number.isFinite(requestedEnd) || requestedEnd < start) {
		return null;
	}

	return {
		start,
		end: Math.min(requestedEnd, totalLength - 1),
	};
}

export function readBriefingAudio(
	sql: BriefingSqlStorage,
	briefingId: string,
): { audioBytes: Uint8Array; mimeType: string } | null {
	ensureBriefingTables(sql);
	const rows = sql
		.exec<BriefingAudioRow>(
			"SELECT mime_type, audio_bytes, size_bytes FROM openspeak_briefing_audio WHERE briefing_id = ?",
			briefingId,
		)
		.toArray();

	const row = rows[0];
	const audioBytes = toUint8Array(row?.audio_bytes);
	if (!row || !audioBytes || audioBytes.byteLength === 0) {
		return null;
	}
	return {
		audioBytes: audioBytes.slice(),
		mimeType: row.mime_type || "audio/mpeg",
	};
}

export function buildRangeAudioResponse(
	audio: { audioBytes: Uint8Array; mimeType: string } | null,
	rangeHeader: string | null | undefined,
	corsHeaders: Record<string, string> = {},
): Response {
	if (!audio || audio.audioBytes.byteLength === 0) {
		return new Response(JSON.stringify({ error: "Briefing audio not found" }), {
			status: 404,
			headers: {
				"Content-Type": "application/json",
				...corsHeaders,
			},
		});
	}

	const audioBytes = audio.audioBytes;
	const totalLength = audioBytes.byteLength;
	const mimeType = audio.mimeType || "audio/mpeg";
	const baseHeaders: Record<string, string> = {
		"Content-Type": mimeType,
		"Accept-Ranges": "bytes",
		"Cache-Control": "private, max-age=86400",
		...corsHeaders,
	};

	if (!rangeHeader || !rangeHeader.trim()) {
		const fullBody = audioBytes.slice();
		return new Response(fullBody, {
			status: 200,
			headers: {
				...baseHeaders,
				"Content-Length": String(totalLength),
			},
		});
	}

	const parsedRange = parseByteRange(rangeHeader, totalLength);
	if (!parsedRange) {
		return new Response(null, {
			status: 416,
			headers: {
				"Accept-Ranges": "bytes",
				"Content-Range": `bytes */${totalLength}`,
				...corsHeaders,
			},
		});
	}

	const chunk = audioBytes.slice(parsedRange.start, parsedRange.end + 1);
	return new Response(chunk, {
		status: 206,
		headers: {
			...baseHeaders,
			"Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${totalLength}`,
			"Content-Length": String(chunk.byteLength),
		},
	});
}

export function buildBriefingAudioResponse(
	sql: BriefingSqlStorage,
	briefingId: string,
	rangeHeader: string | null | undefined,
	corsHeaders: Record<string, string> = {},
): Response {
	return buildRangeAudioResponse(readBriefingAudio(sql, briefingId), rangeHeader, corsHeaders);
}

function makeBriefingId(now: number): string {
	const rand =
		typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
			? crypto.randomUUID().slice(0, 8)
			: Math.random().toString(36).slice(2, 10);
	return `brf-${now}-${rand}`;
}

export async function generateListeningBriefing(
	options: GenerateListeningBriefingOptions,
): Promise<ListeningBriefing> {
	const { sql } = options;
	if (!options.skipMetadataInsert) {
		ensureBriefingTables(sql);
	} else {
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
		`);
	}

	const apiKey = options.apiKey.trim();
	if (!apiKey) {
		throw new Error("OpenAI API key is required to generate a listening briefing.");
	}

	const language = options.language.trim();
	if (!language) {
		throw new Error("Target language is required to generate a listening briefing.");
	}

	const languageKey =
		normalizeLanguageKey(options.languageKey ?? language) ?? language.toLowerCase();
	const targetCefr: CefrLevel = options.targetCefr ?? options.proficiency?.cefr ?? "A1";
	const baseUrl = (options.baseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
	const subagentModel = options.subagentModel?.trim() || DEFAULT_SUBAGENT_MODEL;
	const ttsModel = options.ttsModel?.trim() || DEFAULT_TTS_MODEL;
	const fetchImpl: typeof fetch = options.fetchFn
		? options.fetchFn
		: (input, init) => globalThis.fetch(input, init);
	const now = options.now ?? Date.now();
	const maxAudioBlobs = options.maxAudioBlobs ?? DEFAULT_MAX_AUDIO_BLOBS;

	const recentTitles = options.skipMetadataInsert
		? (options.recentTitles ?? []).filter(Boolean).slice(0, 8)
		: sql
				.exec<{ title: string }>(
					"SELECT title FROM openspeak_briefings WHERE language_key = ? ORDER BY created_at DESC, id DESC LIMIT 8",
					languageKey,
				)
				.toArray()
				.map((row) => row.title)
				.filter(Boolean);

	const selectedDueItems = (options.dueItems ?? []).slice(0, 4);
	const { systemPrompt, userPrompt } = buildBriefingPrompts({
		language,
		targetCefr,
		profile: options.profile,
		proficiency: options.proficiency,
		dueItems: selectedDueItems,
		topicOverride: options.topic,
		seriesTag: options.seriesTag,
		islandId: options.islandId,
		recentTitles,
	});

	const scriptResponse = await fetchImpl(`${baseUrl}/chat/completions`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		signal: AbortSignal.timeout(35_000),
		body: JSON.stringify({
			model: subagentModel,
			reasoning_effort: "low",
			messages: [
				{ role: "system", content: systemPrompt },
				{ role: "user", content: userPrompt },
			],
			response_format: {
				type: "json_schema",
				json_schema: BRIEFING_JSON_SCHEMA,
			},
		}),
	});

	const scriptPayload = (await scriptResponse.json().catch(() => ({}))) as ChatCompletionsPayload;
	if (!scriptResponse.ok) {
		throw new Error(
			scriptPayload.error?.message ||
				`Briefing script generation failed (${scriptResponse.status}).`,
		);
	}

	const rawContent = scriptPayload.choices?.[0]?.message?.content;
	if (!rawContent) {
		throw new Error("Briefing script generator returned empty content.");
	}

	const parsed = JSON.parse(rawContent) as RawBriefingResponse;
	const rawSegments = Array.isArray(parsed.segments)
		? parsed.segments.filter((seg) => typeof seg?.text === "string" && seg.text.trim().length > 0)
		: [];

	if (rawSegments.length === 0) {
		throw new Error("Briefing script generator returned no valid segments.");
	}

	const normalizedSegments = rawSegments.map((seg, index) => {
		const cleanText = seg.text.trim();
		const cleanTranslation = seg.translation?.trim() || cleanText;
		return {
			id: `seg-${index + 1}`,
			text: cleanText,
			translation: cleanTranslation,
			phrases: normalizeSegmentPhrases(cleanText, seg.phrases, cleanTranslation),
		};
	});

	const voiceConfig = resolveTtsVoiceForLanguage(language, targetCefr);
	const narrationInput = normalizedSegments.map((seg) => seg.text).join("\n\n");

	let audioBytes: Uint8Array | null = null;
	let audioMimeType = "audio/wav";
	let exactAudioDurationMs: number | null = null;
	let hasAudio = false;

	try {
		const synthesized = await synthesizeViaRealtimeWebSocket({
			apiKey,
			baseUrl,
			model: ttsModel,
			text: narrationInput,
			language,
			cefr: targetCefr,
			style: "story",
			timeoutMs: 45_000,
			fetchFn: fetchImpl,
		});
		audioBytes = synthesized.audioBytes;
		audioMimeType = synthesized.mimeType;
		exactAudioDurationMs = synthesized.durationMs;
		hasAudio = audioBytes.byteLength > 0;
	} catch {
		// Graceful fallback: keep readable/clickable transcript even if Realtime TTS fails
		audioBytes = null;
		hasAudio = false;
	}

	const audioDurationMs =
		exactAudioDurationMs && exactAudioDurationMs > 0
			? exactAudioDurationMs
			: estimateMp3DurationMs(null, normalizedSegments, targetCefr);
	const timedSegments: BriefingSegment[] = allocateSegmentTimestamps(
		normalizedSegments,
		audioDurationMs,
	);

	const briefingId = makeBriefingId(now);
	const title = parsed.title?.trim() || `${language} Listening Story`;
	const topic = parsed.topic?.trim() || options.topic?.trim() || title;
	const seriesTag = options.seriesTag?.trim() || parsed.seriesTag?.trim() || "" || undefined;
	const islandId = options.islandId?.trim() || undefined;
	const comprehensionPrompt =
		parsed.comprehensionPrompt?.trim() || `What stood out to you in this ${language} story?`;
	const recycledLexicalIds = detectRecycledLexicalIds(timedSegments, selectedDueItems);

	if (!options.skipMetadataInsert) {
		sql.exec(
			`INSERT INTO openspeak_briefings (
			id,
			language_key,
			language,
			title,
			topic,
			series_tag,
			island_id,
			target_cefr,
			voice,
			audio_duration_ms,
			segments_json,
			comprehension_prompt,
			recycled_lexical_ids_json,
			created_at,
			listened_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			briefingId,
			languageKey,
			language,
			title,
			topic,
			seriesTag ?? null,
			islandId ?? null,
			targetCefr,
			voiceConfig.voice,
			audioDurationMs,
			JSON.stringify(timedSegments),
			comprehensionPrompt,
			JSON.stringify(recycledLexicalIds),
			now,
			null,
		);
	}

	if (hasAudio && audioBytes) {
		const exactBuffer = audioBytes.buffer.slice(
			audioBytes.byteOffset,
			audioBytes.byteOffset + audioBytes.byteLength,
		);
		sql.exec(
			`INSERT INTO openspeak_briefing_audio (
				briefing_id,
				mime_type,
				audio_bytes,
				size_bytes,
				created_at
			) VALUES (?, ?, ?, ?, ?)`,
			briefingId,
			audioMimeType,
			exactBuffer,
			audioBytes.byteLength,
			now,
		);
		pruneBriefingAudio(sql, maxAudioBlobs);
	}

	return {
		id: briefingId,
		languageKey,
		language,
		title,
		topic,
		...(seriesTag ? { seriesTag } : {}),
		...(islandId ? { islandId } : {}),
		targetCefr,
		voice: voiceConfig.voice,
		audioDurationMs,
		hasAudio,
		segments: timedSegments,
		comprehensionPrompt,
		recycledLexicalIds,
		createdAt: now,
		listenedAt: null,
	};
}
