export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export type SessionMode = 'idle' | 'talk' | 'ambient';

export type MessageRole = 'user' | 'assistant' | 'ambient';

export type MessageStatus = 'streaming' | 'transcribing' | 'final';

export interface PhraseSegment {
  text: string;
  translation: string;
  literal?: string;
}

export interface ContextualTranslation {
  needsTranslation: boolean;
  targetLanguage: string;
  translation: string;
  naturalNote?: string;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  itemId?: string;
  role: MessageRole;
  text: string;
  createdAt: number;
  status: MessageStatus;
  phrases?: PhraseSegment[];
  fullTranslation?: string;
  contextualTranslation?: ContextualTranslation;
  languageKey?: string;
}

export type SceneAnimationType =
  | 'float'
  | 'bounce'
  | 'pulse'
  | 'sway'
  | 'orbit'
  | 'slide'
  | 'wiggle';

export type SceneAnimationSpeed = 'slow' | 'normal' | 'lively';

export type SceneItemState = 'idle' | 'highlighted' | 'learned';

export interface ScenePalette {
  skyTop: string;
  skyBottom: string;
  groundColor: string;
  accentColor: string;
}

export interface SceneAmbientProp {
  id: string;
  emoji: string;
  x: number;
  y: number;
  scale: number;
  animation: SceneAnimationType;
  speed: SceneAnimationSpeed;
}

export interface SceneItem {
  id: string;
  emoji: string;
  targetWord: string;
  translation: string;
  phonetic: string;
  examplePhrase: string;
  x: number;
  y: number;
  accentColor: string;
  animation: SceneAnimationType;
  speed: SceneAnimationSpeed;
  state: SceneItemState;
}

export interface LearningScene {
  id: string;
  title: string;
  settingDescription: string;
  language: string;
  designedByModel: string;
  createdAt: number;
  palette: ScenePalette;
  ambientProps: SceneAmbientProp[];
  items: SceneItem[];
}

export interface ConversationMemory {
  compressedUpToIndex: number;
  summary: string;
  learnerProfile: string;
  vocabularyLearned: string[];
  recurringCorrections: string[];
  lastCompressedAt: number | null;
  compressionCount: number;
}

export interface AmbientUtterance {
  id: string;
  text: string;
  timestamp: number;
}

export interface AmbientContext {
  sessionId: string;
  startedAt: number;
  lastHeardAt: number | null;
  utterances: AmbientUtterance[];
  compressedUpToIndex: number;
  summary: string;
  topics: string[];
}

export type CefrLevel = 'A0' | 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export interface SubSkillScores {
  speakingFluency: number;        // 0.0 - 6.0
  lexicalRange: number;           // 0.0 - 6.0
  grammarAccuracy: number;        // 0.0 - 6.0
  listeningComprehension: number; // 0.0 - 6.0
  pragmatics: number;             // 0.0 - 6.0 (register, idioms, naturalness)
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
  | 'grammar'
  | 'vocab'
  | 'pronunciation'
  | 'pragmatics'
  | 'register';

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

export type CorrectionStyle = 'gentle_recast' | 'explicit_brief' | 'flow_first';

export interface ConversationalIsland {
  id: string;
  languageKey: string;
  title: string;
  topic: string;
  keyPhrases: string[];
  readiness: 'seed' | 'building' | 'fluent';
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
  readiness?: 'seed' | 'building' | 'fluent';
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
  correctionStyle?: CorrectionStyle;
  selfReportedCefr?: CefrLevel | null;
}

export type LexicalSource =
  | 'phrase_hold'
  | 'scene_item'
  | 'ambient_qa'
  | 'briefing_hold'
  | 'assessor_gap';

export type LexicalState = 'new' | 'learning' | 'review' | 'mastered';

export type FsrsGrade = 1 | 2 | 3 | 4;

export type LexicalReviewOutcome = 'again' | 'hard' | 'good' | 'easy';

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

export type VoiceInputMode = 'ptt' | 'vad';

export interface SessionGapInfo {
  isFreshSession: boolean;
  elapsedMs: number;
  isNewDay: boolean;
  dividerLabel: string;
  contextNote: string;
  lastMessageAt: number | null;
}

export interface PedagogyContext {
  profile?: LearnerProfile | null;
  proficiency?: LanguageProficiency | null;
  dueLexicalItems?: LexicalItem[];
  activeBriefing?: ListeningBriefing | null;
  sessionGap?: SessionGapInfo | null;
}

export interface ChatState {
  learningLanguage: string | null;
  activeVoice: string | null;
  messages: ChatMessage[];
  memory: ConversationMemory;
  ambient: AmbientContext;
  scene: LearningScene | null;
  profile?: LearnerProfile;
  proficiencyByLanguage?: Record<string, LanguageProficiency>;
  lexicalItems?: LexicalItem[];
  activeBriefing?: ListeningBriefing | null;
  pedagogyVersion?: number;
}

export const EMPTY_MEMORY: ConversationMemory = {
  compressedUpToIndex: 0,
  summary: '',
  learnerProfile: '',
  vocabularyLearned: [],
  recurringCorrections: [],
  lastCompressedAt: null,
  compressionCount: 0,
};

export const EMPTY_LEARNER_PROFILE: LearnerProfile = {
  displayName: '',
  nativeLanguage: 'English',
  occupation: '',
  interests: [],
  hobbies: [],
  goalsByLanguage: {},
  islands: [],
  correctionStyle: 'gentle_recast',
  updatedAt: 0,
};

export function createEmptyAmbientContext(now = Date.now()): AmbientContext {
  return {
    sessionId: `amb-${now}`,
    startedAt: now,
    lastHeardAt: null,
    utterances: [],
    compressedUpToIndex: 0,
    summary: '',
    topics: [],
  };
}

export const EMPTY_CHAT_STATE: ChatState = {
  learningLanguage: null,
  activeVoice: null,
  messages: [],
  memory: EMPTY_MEMORY,
  ambient: createEmptyAmbientContext(0),
  scene: null,
  profile: EMPTY_LEARNER_PROFILE,
  proficiencyByLanguage: {},
  lexicalItems: [],
  activeBriefing: null,
  pedagogyVersion: 0,
};
