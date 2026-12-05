export interface PhraseSegment {
	text: string;
	translation: string;
	literal?: string;
}

/**
 * Legacy phrase mapping shape kept for backwards compatibility with older stored messages.
 */
export interface PhraseMapping {
	phrase: string;
	translation: string;
	literalNote?: string;
	direction: "foreign_to_english" | "english_to_foreign";
	startIndex: number;
	endIndex: number;
}

export interface ContextualTranslation {
	needsTranslation: boolean;
	targetLanguage: string;
	translation: string;
	naturalNote?: string;
	createdAt: number;
}

export interface StoredMessage {
	id: string;
	role: "user" | "assistant" | "ambient" | "system";
	text: string;
	timestamp: number;
	kind?: "speech" | "scene" | "language" | "ambient" | "ambient_qa";
	phrases?: PhraseSegment[] | PhraseMapping[];
	fullTranslation?: string;
	contextualTranslation?: ContextualTranslation;
	phrasesLoading?: boolean;
	languageKey?: string;
}

export interface AmbientUtterance {
	id: string;
	text: string;
	timestamp: number;
}

export interface AmbientContextState {
	utterances: AmbientUtterance[];
	summary: string;
	lastHeardAt: number | null;
	startedAt: number | null;
	resetCount: number;
	resetAfterMinutes: number;
	ambientConversationId?: number;
}

/**
 * Canonical conversation memory aligned with `@openspeak/core`, while keeping
 * optional legacy aliases (`knownVocabulary`, `compressedMessageCount`) for
 * backwards compatibility with existing worker code and stored rows.
 */
export interface ConversationMemory {
	summary: string;
	lastCompressedAt: number | null;
	compressedUpToIndex?: number;
	learnerProfile?: string;
	vocabularyLearned?: string[];
	recurringCorrections?: string[];
	compressionCount?: number;
	knownVocabulary?: string[];
	compressedMessageCount?: number;
}

export type CefrLevel = "A0" | "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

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

export type ErrorCategory =
	| "grammar"
	| "vocab"
	| "pronunciation"
	| "pragmatics"
	| "register";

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

export interface LearnerProfileIslandInput {
	id?: string;
	languageKey?: string;
	title: string;
	topic: string;
	keyPhrases?: string[];
	readiness?: "seed" | "building" | "fluent";
}

export interface LearnerProfilePatch {
	displayName?: string;
	nativeLanguage?: string;
	occupation?: string;
	addInterests?: string[];
	replaceInterests?: string[];
	addHobbies?: string[];
	replaceHobbies?: string[];
	languageKey?: string;
	languageGoal?: string;
	goalsByLanguage?: Record<string, string>;
	addIsland?: LearnerProfileIslandInput;
	removeIslandId?: string;
	correctionStyle?: CorrectionStyle;
	selfReportedCefr?: CefrLevel | null;
}

export type LexicalSource =
	| "phrase_hold"
	| "scene_item"
	| "ambient_qa"
	| "briefing_hold"
	| "assessor_gap";

export type LexicalState = "new" | "learning" | "review" | "mastered";

export type FsrsGrade = 1 | 2 | 3 | 4;

export type LexicalReviewOutcome = "again" | "hard" | "good" | "easy";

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

export interface PedagogySnapshot {
	profile: LearnerProfile;
	proficiencyByLanguage: Record<string, LanguageProficiency>;
	lexicalItems: LexicalItem[];
	activeBriefing: ListeningBriefing | null;
	pedagogyVersion: number;
}

export interface PedagogyContext {
	profile?: LearnerProfile | null;
	proficiency?: LanguageProficiency | null;
	dueLexicalItems?: LexicalItem[];
	activeBriefing?: ListeningBriefing | null;
}

export const EMPTY_LEARNER_PROFILE: LearnerProfile = {
	displayName: "",
	nativeLanguage: "English",
	occupation: "",
	interests: [],
	hobbies: [],
	goalsByLanguage: {},
	islands: [],
	correctionStyle: "gentle_recast",
	updatedAt: 0,
};

export interface LearningScene {
	id: string;
	title: string;
	settingDescription: string;
	language: string;
	designedByModel: string;
	createdAt: number;
	palette: {
		skyTop: string;
		skyBottom: string;
		groundColor: string;
		accentColor: string;
	};
	ambientProps: Array<{
		id: string;
		emoji: string;
		x: number;
		y: number;
		scale: number;
		animation: string;
		speed: string;
	}>;
	items: Array<{
		id: string;
		emoji: string;
		targetWord: string;
		translation: string;
		phonetic: string;
		examplePhrase: string;
		x: number;
		y: number;
		accentColor: string;
		animation: string;
		speed: string;
		state: string;
	}>;
}

export interface OpenSpeakState {
	sessionId: string;
	learningLanguage: string | null;
	activeVoice: string;
	messages: StoredMessage[];
	activeScene: LearningScene | null;
	memory: ConversationMemory;
	ambient: AmbientContextState;
	rootConversationId: number;
	ambientConversationId: number;
	profile?: LearnerProfile;
	proficiencyByLanguage?: Record<string, LanguageProficiency>;
	lexicalItems?: LexicalItem[];
	activeBriefing?: ListeningBriefing | null;
	pedagogyVersion?: number;
}
