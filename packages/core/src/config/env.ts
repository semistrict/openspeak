declare const process: { env?: Record<string, string | undefined> } | undefined;

export type NoiseReductionMode = 'near_field' | 'far_field' | 'none';
export type VoiceInputModeConfig = 'ptt' | 'vad';

export interface LanguageVoiceMap {
  japanese: string;
  french: string;
  german: string;
  hindi: string;
  korean: string;
}

export interface ModelEnvConfig {
  apiKey: string;
  realtimeModel: string;
  realtimeVoice: string;
  transcriptionModel: string;
  sceneDesignerModel: string;
  phraseMapperModel: string;
  ttsModel: string;
  languageVoices: LanguageVoiceMap;
  noiseReduction: NoiseReductionMode;
  voiceInputMode: VoiceInputModeConfig;
  turnDetection: 'semantic_vad' | 'server_vad';
  vadThreshold: number;
  vadSilenceMs: number;
  turnDetectionEagerness: 'low' | 'medium' | 'high';
  compressAfterTurns: number;
  recentTurnsWindow: number;
  ambientResetMs: number;
  freshSessionGapMs: number;
  assessEveryNTurns: number;
  srsPromptLimit: number;
  apiBaseUrl: string;
  realtimeWsUrl: string;
  tokenServerUrl: string;
}

function readEnv(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

function readNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function parseNoiseReduction(value: string | undefined): NoiseReductionMode {
  const trimmed = value?.trim();
  if (trimmed === 'far_field' || trimmed === 'none') {
    return trimmed;
  }
  return 'near_field';
}

function parseTurnDetection(value: string | undefined): 'semantic_vad' | 'server_vad' {
  return value?.trim() === 'semantic_vad' ? 'semantic_vad' : 'server_vad';
}

function parseEagerness(value: string | undefined): 'low' | 'medium' | 'high' {
  const trimmed = value?.trim();
  if (trimmed === 'medium' || trimmed === 'high') {
    return trimmed;
  }
  return 'low';
}

function parseVoiceInputMode(value: string | undefined): VoiceInputModeConfig {
  return value?.trim() === 'vad' ? 'vad' : 'ptt';
}

export function createModelEnvConfig(
  raw: Readonly<Record<string, string | undefined>>,
): ModelEnvConfig {
  return {
    apiKey: raw.OPENAI_API_KEY?.trim() ?? '',
    realtimeModel: readEnv(raw.OPENAI_REALTIME_MODEL, 'gpt-realtime-2.1'),
    realtimeVoice: readEnv(raw.OPENAI_REALTIME_VOICE, 'marin'),
    transcriptionModel: readEnv(raw.OPENAI_TRANSCRIPTION_MODEL, 'gpt-transcribe'),
    sceneDesignerModel: readEnv(raw.OPENAI_SCENE_DESIGNER_MODEL, 'gpt-6.2-sol'),
    phraseMapperModel: readEnv(raw.OPENAI_PHRASE_MAPPER_MODEL, 'gpt-6.2-sol'),
    ttsModel: readEnv(raw.OPENAI_TTS_MODEL, 'gpt-realtime-2.1-mini'),
    languageVoices: {
      japanese: readEnv(raw.OPENAI_VOICE_JA, 'harema'),
      french: readEnv(raw.OPENAI_VOICE_FR, 'brise'),
      german: readEnv(raw.OPENAI_VOICE_DE, 'nuri'),
      hindi: readEnv(raw.OPENAI_VOICE_HI, 'nira'),
      korean: readEnv(raw.OPENAI_VOICE_KO, 'noeul'),
    },
    noiseReduction: parseNoiseReduction(raw.OPENAI_NOISE_REDUCTION),
    voiceInputMode: parseVoiceInputMode(raw.OPENSPEAK_VOICE_INPUT_MODE),
    turnDetection: parseTurnDetection(raw.OPENAI_TURN_DETECTION),
    vadThreshold: readNumber(raw.OPENAI_VAD_THRESHOLD, 0.8, 0.1, 0.99),
    vadSilenceMs: Math.round(readNumber(raw.OPENAI_VAD_SILENCE_MS, 750, 200, 3000)),
    turnDetectionEagerness: parseEagerness(raw.OPENAI_TURN_DETECTION_EAGERNESS),
    compressAfterTurns: Math.round(readNumber(raw.OPENSPEAK_COMPRESS_AFTER_TURNS, 14, 4, 100)),
    recentTurnsWindow: Math.round(readNumber(raw.OPENSPEAK_RECENT_TURNS, 6, 2, 20)),
    ambientResetMs:
      Math.round(readNumber(raw.OPENSPEAK_AMBIENT_RESET_MINUTES, 60, 1, 720)) * 60_000,
    freshSessionGapMs:
      Math.round(readNumber(raw.OPENSPEAK_FRESH_SESSION_MINUTES, 120, 5, 1440)) * 60_000,
    assessEveryNTurns: Math.round(readNumber(raw.OPENSPEAK_ASSESS_EVERY_N_TURNS, 6, 1, 50)),
    srsPromptLimit: Math.round(readNumber(raw.OPENSPEAK_SRS_PROMPT_LIMIT, 3, 1, 8)),
    apiBaseUrl: readEnv(raw.OPENAI_API_BASE_URL, 'https://api.openai.com/v1').replace(/\/+$/, ''),
    realtimeWsUrl: readEnv(
      raw.OPENAI_REALTIME_WS_URL,
      'wss://api.openai.com/v1/realtime',
    ).replace(/\/+$/, ''),
    tokenServerUrl: raw.OPENSPEAK_TOKEN_SERVER_URL?.trim() ?? '',
  };
}

function readProcessEnv(): Record<string, string | undefined> {
  if (typeof process === 'undefined' || !process.env) {
    return {};
  }
  return {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_REALTIME_MODEL: process.env.OPENAI_REALTIME_MODEL,
    OPENAI_REALTIME_VOICE: process.env.OPENAI_REALTIME_VOICE,
    OPENAI_TRANSCRIPTION_MODEL: process.env.OPENAI_TRANSCRIPTION_MODEL,
    OPENAI_SCENE_DESIGNER_MODEL: process.env.OPENAI_SCENE_DESIGNER_MODEL,
    OPENAI_PHRASE_MAPPER_MODEL: process.env.OPENAI_PHRASE_MAPPER_MODEL,
    OPENAI_TTS_MODEL: process.env.OPENAI_TTS_MODEL,
    OPENAI_VOICE_JA: process.env.OPENAI_VOICE_JA,
    OPENAI_VOICE_FR: process.env.OPENAI_VOICE_FR,
    OPENAI_VOICE_DE: process.env.OPENAI_VOICE_DE,
    OPENAI_VOICE_HI: process.env.OPENAI_VOICE_HI,
    OPENAI_VOICE_KO: process.env.OPENAI_VOICE_KO,
    OPENAI_NOISE_REDUCTION: process.env.OPENAI_NOISE_REDUCTION,
    OPENSPEAK_VOICE_INPUT_MODE: process.env.OPENSPEAK_VOICE_INPUT_MODE,
    OPENAI_TURN_DETECTION: process.env.OPENAI_TURN_DETECTION,
    OPENAI_VAD_THRESHOLD: process.env.OPENAI_VAD_THRESHOLD,
    OPENAI_VAD_SILENCE_MS: process.env.OPENAI_VAD_SILENCE_MS,
    OPENAI_TURN_DETECTION_EAGERNESS: process.env.OPENAI_TURN_DETECTION_EAGERNESS,
    OPENSPEAK_COMPRESS_AFTER_TURNS: process.env.OPENSPEAK_COMPRESS_AFTER_TURNS,
    OPENSPEAK_RECENT_TURNS: process.env.OPENSPEAK_RECENT_TURNS,
    OPENSPEAK_AMBIENT_RESET_MINUTES: process.env.OPENSPEAK_AMBIENT_RESET_MINUTES,
    OPENSPEAK_FRESH_SESSION_MINUTES: process.env.OPENSPEAK_FRESH_SESSION_MINUTES,
    OPENSPEAK_ASSESS_EVERY_N_TURNS: process.env.OPENSPEAK_ASSESS_EVERY_N_TURNS,
    OPENSPEAK_SRS_PROMPT_LIMIT: process.env.OPENSPEAK_SRS_PROMPT_LIMIT,
    OPENAI_API_BASE_URL: process.env.OPENAI_API_BASE_URL,
    OPENAI_REALTIME_WS_URL: process.env.OPENAI_REALTIME_WS_URL,
    OPENSPEAK_TOKEN_SERVER_URL: process.env.OPENSPEAK_TOKEN_SERVER_URL,
  };
}

export const ENV: ModelEnvConfig = createModelEnvConfig(readProcessEnv());

export function resolveVoiceForLanguage(
  language: string | null,
  config: ModelEnvConfig = ENV,
): string {
  if (!language) {
    return config.realtimeVoice;
  }
  const normalized = language.trim().toLowerCase();
  if (normalized.includes('japan') || normalized.includes('日本語')) {
    return config.languageVoices.japanese;
  }
  if (
    normalized.includes('french') ||
    normalized.includes('français') ||
    normalized.includes('francais')
  ) {
    return config.languageVoices.french;
  }
  if (normalized.includes('german') || normalized.includes('deutsch')) {
    return config.languageVoices.german;
  }
  if (normalized.includes('hindi') || normalized.includes('हिन्दी')) {
    return config.languageVoices.hindi;
  }
  if (normalized.includes('korean') || normalized.includes('한국어')) {
    return config.languageVoices.korean;
  }
  return config.realtimeVoice;
}

const SUPPORTED_TTS_VOICES = new Set([
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar',
]);

export function normalizeLanguageKey(language: string | null | undefined): string | null {
  if (!language) {
    return null;
  }
  const normalized = language.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) {
    return null;
  }
  if (normalized === 'ja' || normalized === 'jp' || normalized.includes('japan') || normalized.includes('日本語')) {
    return 'japanese';
  }
  if (
    normalized === 'es' ||
    normalized.includes('spanish') ||
    normalized.includes('español') ||
    normalized.includes('espanol')
  ) {
    return 'spanish';
  }
  if (
    normalized === 'fr' ||
    normalized.includes('french') ||
    normalized.includes('français') ||
    normalized.includes('francais')
  ) {
    return 'french';
  }
  if (normalized === 'de' || normalized.includes('german') || normalized.includes('deutsch')) {
    return 'german';
  }
  if (normalized === 'hi' || normalized.includes('hindi') || normalized.includes('हिन्दी')) {
    return 'hindi';
  }
  if (normalized === 'ko' || normalized.includes('korean') || normalized.includes('한국어')) {
    return 'korean';
  }
  if (
    normalized === 'zh' ||
    normalized.includes('chinese') ||
    normalized.includes('mandarin') ||
    normalized.includes('中文') ||
    normalized.includes('普通话')
  ) {
    return 'chinese';
  }
  if (normalized === 'it' || normalized.includes('italian') || normalized.includes('italiano')) {
    return 'italian';
  }
  if (
    normalized === 'pt' ||
    normalized.includes('portug')
  ) {
    return 'portuguese';
  }
  if (normalized === 'ar' || normalized.includes('arabic') || normalized.includes('العربية')) {
    return 'arabic';
  }
  if (normalized === 'ru' || normalized.includes('russian') || normalized.includes('русский')) {
    return 'russian';
  }
  if (normalized === 'en' || normalized === 'english') {
    return 'english';
  }
  return normalized.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '') || null;
}

export function resolveTtsVoiceForLanguage(
  language: string | null,
  config: ModelEnvConfig = ENV,
): string {
  const realtimeVoice = resolveVoiceForLanguage(language, config).trim().toLowerCase();
  if (SUPPORTED_TTS_VOICES.has(realtimeVoice)) {
    return realtimeVoice;
  }
  const key = normalizeLanguageKey(language);
  switch (key) {
    case 'japanese':
      return 'shimmer';
    case 'french':
      return 'coral';
    case 'german':
      return 'sage';
    case 'hindi':
      return 'nova';
    case 'korean':
      return 'shimmer';
    default: {
      const fallback = config.realtimeVoice.trim().toLowerCase();
      return SUPPORTED_TTS_VOICES.has(fallback) ? fallback : 'coral';
    }
  }
}
