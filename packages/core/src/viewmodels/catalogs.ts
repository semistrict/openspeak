import { normalizeLanguageKey } from '../config/env';
import type { AuthUser } from '../sync/doClient';
import type {
  CefrLevel,
  ConnectionState,
  CorrectionStyle,
  LexicalItem,
  SessionMode,
  VoiceInputMode,
} from '../types';

export interface OnboardingLanguageOption {
  value: string;
  native: string;
  label: string;
}

export const ONBOARDING_LANGUAGES: readonly OnboardingLanguageOption[] = [
  { value: 'Spanish', native: 'Español', label: 'Spanish' },
  { value: 'Japanese', native: '日本語', label: 'Japanese' },
  { value: 'French', native: 'Français', label: 'French' },
  { value: 'German', native: 'Deutsch', label: 'German' },
  { value: 'Italian', native: 'Italiano', label: 'Italian' },
  { value: 'Korean', native: '한국어', label: 'Korean' },
  { value: 'Portuguese', native: 'Português', label: 'Portuguese' },
  { value: 'Chinese', native: '中文', label: 'Chinese' },
];

export interface OnboardingLevelOption {
  cefr: CefrLevel;
  title: string;
  sub: string;
}

export const ONBOARDING_LEVELS: readonly OnboardingLevelOption[] = [
  { cefr: 'A0', title: 'Brand new', sub: 'Start from zero' },
  { cefr: 'A2', title: 'Some basics', sub: 'Simple chats' },
  { cefr: 'B2', title: 'Conversational', sub: 'Natural flow' },
];

export const SELF_REPORT_CEFR_OPTIONS: readonly CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1'];

export const CORRECTION_STYLE_OPTIONS: ReadonlyArray<{
  value: CorrectionStyle;
  label: string;
}> = [
  { value: 'gentle_recast', label: 'Gentle' },
  { value: 'explicit_brief', label: 'Direct' },
  { value: 'flow_first', label: 'Flow' },
];

export const SUB_SKILL_KEYS = [
  { key: 'speakingFluency', label: 'Fluency' },
  { key: 'lexicalRange', label: 'Vocab' },
  { key: 'grammarAccuracy', label: 'Grammar' },
  { key: 'listeningComprehension', label: 'Listening' },
  { key: 'pragmatics', label: 'Pragmatics' },
] as const;

export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatConfidenceLabel(confidence: number, assessedTurns: number): string {
  if (assessedTurns === 0) {
    return 'Initial estimate';
  }
  if (confidence < 0.35) {
    return `Early · ${assessedTurns} turns`;
  }
  if (confidence < 0.65) {
    return `Calibrating · ${assessedTurns} turns`;
  }
  return `Confident · ${assessedTurns} turns`;
}

export function formatAccountHeaderLabel(
  authUser: AuthUser | null,
  hasCredentials: boolean,
): string {
  if (authUser) {
    if (authUser.email.startsWith('usr_')) {
      return 'Account';
    }
    return authUser.email.split('@')[0] || 'Account';
  }
  return hasCredentials ? 'Settings' : 'Sign In';
}

export function formatAccountDisplay(authUser: AuthUser | null): {
  title: string;
  initial: string;
  subtitle: string;
} {
  if (!authUser) {
    return { title: '', initial: '?', subtitle: '' };
  }
  const isRawId = authUser.email.startsWith('usr_');
  const title = isRawId ? 'Bouncer Account' : authUser.email;
  const initial = (isRawId ? 'B' : authUser.email.trim()[0] || 'U').toUpperCase();
  const providerLabel = authUser.provider === 'bouncer' ? 'Signed in with Bouncer' : 'Signed in';
  return {
    title,
    initial,
    subtitle: `${providerLabel} · ${authUser.role}`,
  };
}

export function computeSrsStats(
  lexicalItems: LexicalItem[] | undefined,
  activeLangKey: string | null,
  now = Date.now(),
): { total: number; due: number } {
  const items = lexicalItems ?? [];
  const scoped = activeLangKey
    ? items.filter(i => normalizeLanguageKey(i.languageKey) === activeLangKey)
    : items;
  const due = scoped.filter(i => i.state !== 'mastered' && i.dueAt <= now).length;
  return { total: scoped.length, due };
}

export function resolveVoiceMeterLabel(params: {
  sessionMode: SessionMode;
  connectionState: ConnectionState;
  isAssistantSpeaking: boolean;
  voiceInputMode: VoiceInputMode;
  isPttPressed: boolean;
  isMuted: boolean;
  includeSpaceHint?: boolean;
}): string {
  if (params.sessionMode === 'ambient') {
    return 'Ambient listening (silent mode · 1h auto-reset)';
  }
  if (params.connectionState === 'connecting') {
    return 'Connecting tutor…';
  }
  if (params.isAssistantSpeaking) {
    return 'Tutor speaking…';
  }
  if (params.voiceInputMode === 'ptt') {
    if (params.isPttPressed) {
      return 'Listening… release to send';
    }
    return params.includeSpaceHint ? 'Ready · Hold to Talk (or Space)' : 'Ready · Hold to Talk';
  }
  return params.isMuted ? 'Mic muted' : 'Listening…';
}

export function resolvePrimaryVoiceButtonLabel(params: {
  connectionState: ConnectionState;
  voiceInputMode: VoiceInputMode;
  sessionMode: SessionMode;
  isPttPressed: boolean;
  hasCredentials: boolean;
}): string {
  if (params.voiceInputMode === 'ptt' && params.sessionMode !== 'ambient') {
    if (params.connectionState === 'connecting') {
      return 'Connecting…';
    }
    if (params.connectionState === 'connected') {
      return params.isPttPressed ? 'Release to Send' : 'Hold to Talk';
    }
    return params.hasCredentials ? 'Hold to Talk' : 'Sign In to Talk';
  }
  if (params.connectionState === 'connected') {
    return 'Stop Talking';
  }
  if (params.connectionState === 'connecting') {
    return 'Connecting…';
  }
  return 'Start Talking';
}
