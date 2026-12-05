import type { ModelEnvConfig } from '../config/env';
import {
  getCefrPedagogyDirective,
  getCorrectionStyleDirective,
} from '../pedagogy/proficiency';
import { buildServerHeaders } from '../sync/doClient';
import type {
  ChatMessage,
  ChatState,
  ConversationMemory,
  LanguageProficiency,
  LearnerProfile,
  LearningScene,
  LexicalItem,
  ListeningBriefing,
  SessionGapInfo,
} from '../types';

export const DEFAULT_FRESH_SESSION_GAP_MS = 2 * 60 * 60 * 1000; // 2 hours

function isDifferentCalendarDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() !== b.getFullYear() ||
    a.getMonth() !== b.getMonth() ||
    a.getDate() !== b.getDate()
  );
}

function formatShortTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatShortDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export function formatSessionDividerLabel(
  sessionStartMs: number,
  previousMessageMs: number | null,
  now = Date.now(),
): string {
  const sameAsToday = !isDifferentCalendarDay(sessionStartMs, now);
  const timeStr = formatShortTime(sessionStartMs);

  if (previousMessageMs === null) {
    return sameAsToday
      ? `Today${timeStr ? ` · ${timeStr}` : ''}`
      : `${formatShortDate(sessionStartMs)}${timeStr ? ` · ${timeStr}` : ''}`;
  }

  const elapsedMs = Math.max(0, sessionStartMs - previousMessageMs);
  const hours = Math.round(elapsedMs / (60 * 60 * 1000));
  const newDay = isDifferentCalendarDay(previousMessageMs, sessionStartMs);

  if (newDay) {
    if (sameAsToday) {
      return `New day · Today${timeStr ? `, ${timeStr}` : ''}`;
    }
    return `New day · ${formatShortDate(sessionStartMs)}${timeStr ? `, ${timeStr}` : ''}`;
  }

  if (sameAsToday) {
    const gapTag = hours >= 2 ? `${hours}h later` : 'Fresh session';
    return `Fresh session · ${gapTag}${timeStr ? ` · ${timeStr}` : ''}`;
  }

  return `${formatShortDate(sessionStartMs)}${timeStr ? ` · ${timeStr}` : ''}`;
}

export function detectSessionGap(
  messages: ReadonlyArray<ChatMessage>,
  now = Date.now(),
  gapMs = DEFAULT_FRESH_SESSION_GAP_MS,
): SessionGapInfo {
  let lastMessageAt: number | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0) {
      lastMessageAt = m.createdAt;
      break;
    }
  }

  if (lastMessageAt === null) {
    return {
      isFreshSession: false,
      elapsedMs: 0,
      isNewDay: false,
      dividerLabel: '',
      contextNote: '',
      lastMessageAt: null,
    };
  }

  const elapsedMs = Math.max(0, now - lastMessageAt);
  if (elapsedMs < gapMs) {
    return {
      isFreshSession: false,
      elapsedMs,
      isNewDay: false,
      dividerLabel: '',
      contextNote: '',
      lastMessageAt,
    };
  }

  const isNewDay = isDifferentCalendarDay(lastMessageAt, now);
  const hours = Math.max(1, Math.round(elapsedMs / (60 * 60 * 1000)));
  const days = Math.floor(elapsedMs / (24 * 60 * 60 * 1000));
  const timeAgoPhrase =
    days >= 2
      ? `${days} days later`
      : isNewDay
        ? `a new day (~${hours} hours since last chat)`
        : `about ${hours} hours later`;

  const dividerLabel = formatSessionDividerLabel(now, lastMessageAt, now);
  const contextNote = `The learner just returned for a fresh session (${timeAgoPhrase}). You STILL remember everything about them from Conversation Memory and Learner Profile (do NOT re-ask which language they want to learn if one is already set). Treat this as a clean fresh start: do NOT pick up unfinished sentences from hours ago unless they bring them up, and greet them warmly for the new session when they speak.`;

  return {
    isFreshSession: true,
    elapsedMs,
    isNewDay,
    dividerLabel,
    contextNote,
    lastMessageAt,
  };
}

/**
 * Returns the index in `messages` where the current fresh session page begins.
 * - If `messages` is empty: returns 0.
 * - If the newest message is >= `gapMs` older than `now`: returns `messages.length`
 *   (the user just came back after a long break, so the fresh session starts on an empty page,
 *   with all earlier turns tucked above the fold and reachable by scrolling up).
 * - Otherwise walks backward and stops at the most recent consecutive break >= `gapMs`.
 */
export function findCurrentSessionStartIndex(
  messages: ReadonlyArray<{ createdAt: number }>,
  now = Date.now(),
  gapMs = DEFAULT_FRESH_SESSION_GAP_MS,
): number {
  if (messages.length === 0) {
    return 0;
  }

  const last = messages[messages.length - 1];
  if (last && now - last.createdAt >= gapMs) {
    return messages.length;
  }

  for (let i = messages.length - 1; i > 0; i -= 1) {
    const curr = messages[i];
    const prev = messages[i - 1];
    if (curr && prev && curr.createdAt - prev.createdAt >= gapMs) {
      return i;
    }
  }

  return 0;
}

export function formatSessionGapForInstructions(sessionGap?: SessionGapInfo | null): string {
  if (!sessionGap?.isFreshSession || !sessionGap.contextNote.trim()) {
    return '';
  }
  return `FRESH SESSION CONTEXT: ${sessionGap.contextNote.trim()}`;
}

export const CONTEXT_COMPRESSION_JSON_SCHEMA = {
  name: 'conversation_memory',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'learnerProfile', 'vocabularyLearned', 'recurringCorrections'],
    properties: {
      summary: { type: 'string' },
      learnerProfile: { type: 'string' },
      vocabularyLearned: {
        type: 'array',
        items: { type: 'string' },
      },
      recurringCorrections: {
        type: 'array',
        items: { type: 'string' },
      },
    },
  },
} as const;

interface RawMemoryResponse {
  summary: string;
  learnerProfile: string;
  vocabularyLearned: string[];
  recurringCorrections: string[];
}

export function shouldCompress(chat: ChatState, config: ModelEnvConfig): boolean {
  const finalCount = chat.messages.filter(m => m.status === 'final' && m.text.trim().length > 0).length;
  const uncompacted = finalCount - chat.memory.compressedUpToIndex;
  return uncompacted >= config.compressAfterTurns;
}

export function getRecentMessagesForHydration(
  chat: ChatState,
  config: ModelEnvConfig,
  now?: number,
): ChatMessage[] {
  const finalMessages = chat.messages.filter(
    m => m.status === 'final' && m.text.trim().length > 0,
  );
  if (finalMessages.length === 0) {
    return [];
  }
  const lastTs = finalMessages[finalMessages.length - 1]?.createdAt ?? 0;
  const effectiveNow = now ?? (lastTs > 1_000_000_000_000 ? Date.now() : lastTs);
  const gapMs = config.freshSessionGapMs ?? DEFAULT_FRESH_SESSION_GAP_MS;
  const sessionStart = findCurrentSessionStartIndex(finalMessages, effectiveNow, gapMs);
  return finalMessages.slice(sessionStart).slice(-config.recentTurnsWindow);
}

export function getSupersededItemIds(
  messages: ChatMessage[],
  previousIndex: number,
  newIndex: number,
): string[] {
  const slice = messages.slice(Math.max(0, previousIndex), Math.max(0, newIndex));
  return slice
    .map(m => m.itemId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

export function formatMemoryForInstructions(
  memory: ConversationMemory,
  scene: LearningScene | null,
): string {
  const parts: string[] = [];

  if (memory.summary.trim().length > 0) {
    parts.push(`Conversation memory (compressed from earlier turns): ${memory.summary.trim()}`);
  }
  if (memory.learnerProfile.trim().length > 0) {
    parts.push(`Learner profile: ${memory.learnerProfile.trim()}`);
  }
  if (memory.vocabularyLearned.length > 0) {
    parts.push(`Vocabulary practiced: ${memory.vocabularyLearned.slice(-30).join(', ')}`);
  }
  if (memory.recurringCorrections.length > 0) {
    parts.push(`Patterns to gently reinforce: ${memory.recurringCorrections.slice(-10).join('; ')}`);
  }
  if (scene) {
    const items = scene.items
      .map(i => `${i.id}="${i.targetWord}" (${i.translation}${i.state === 'learned' ? ', learned' : ''})`)
      .join(', ');
    parts.push(`Active on-screen scene "${scene.title}": ${items}`);
  }

  return parts.join('\n');
}

const MAX_PEDAGOGY_CHARS = 1250;

function clip(text: string, maxChars: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) {
    return clean;
  }
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function hasProfileDetails(profile: LearnerProfile): boolean {
  return (
    profile.displayName.trim().length > 0 ||
    profile.occupation.trim().length > 0 ||
    profile.interests.length > 0 ||
    profile.hobbies.length > 0 ||
    Object.keys(profile.goalsByLanguage).length > 0 ||
    profile.islands.length > 0 ||
    profile.correctionStyle !== 'gentle_recast'
  );
}

export function formatPedagogyForInstructions(
  profile?: LearnerProfile | null,
  proficiency?: LanguageProficiency | null,
  dueLexicalItems: LexicalItem[] = [],
  activeBriefing?: ListeningBriefing | null,
): string {
  const blocks: string[] = [];

  if (proficiency) {
    const levelLines: string[] = [
      `LEARNER LEVEL (${proficiency.displayName} ${proficiency.cefr}): ${getCefrPedagogyDirective(proficiency.cefr)}`,
    ];

    if (proficiency.notes.trim().length > 0) {
      levelLines.push(`Calibration note: ${clip(proficiency.notes, 140)}`);
    }

    const activeErrors = proficiency.recurringErrors
      .filter(err => err.resolvedAt == null)
      .slice(0, 3)
      .map(err => clip(err.pattern, 55));
    if (activeErrors.length > 0) {
      levelLines.push(`Recurring patterns to notice gently: ${activeErrors.join('; ')}`);
    }

    blocks.push(levelLines.join('\n'));
  }

  if (profile && (hasProfileDetails(profile) || proficiency)) {
    const aboutParts: string[] = [];
    if (profile.displayName.trim()) {
      aboutParts.push(`Name: ${clip(profile.displayName, 32)}`);
    }
    if (profile.occupation.trim()) {
      aboutParts.push(`Job: ${clip(profile.occupation, 48)}`);
    }
    if (profile.interests.length > 0) {
      aboutParts.push(`Interests: ${profile.interests.slice(0, 6).map(i => clip(i, 24)).join(', ')}`);
    }
    if (profile.hobbies.length > 0) {
      aboutParts.push(`Hobbies: ${profile.hobbies.slice(0, 4).map(h => clip(h, 24)).join(', ')}`);
    }
    const langKey = proficiency?.languageKey;
    const goal = langKey ? profile.goalsByLanguage[langKey] : undefined;
    if (goal && goal.trim().length > 0) {
      aboutParts.push(`Goal: ${clip(goal, 80)}`);
    }

    const profileLines: string[] = [];
    if (aboutParts.length > 0) {
      profileLines.push(`LEARNER PROFILE: ${aboutParts.join(' | ')}`);
    }

    const matchingIslands = (
      langKey
        ? profile.islands.filter(island => island.languageKey === langKey)
        : profile.islands
    ).slice(0, 2);
    if (matchingIslands.length > 0) {
      const islandSummary = matchingIslands
        .map(island => {
          const phrases = island.keyPhrases.slice(0, 2).join(', ');
          return phrases
            ? `${clip(island.title, 32)} (${clip(phrases, 40)})`
            : clip(island.title, 32);
        })
        .join('; ');
      profileLines.push(`Speaking islands: ${islandSummary}`);
    }

    profileLines.push(
      `CORRECTION STYLE (${profile.correctionStyle}): ${getCorrectionStyleDirective(
        profile.correctionStyle,
        proficiency?.cefr,
      )}`,
    );

    blocks.push(profileLines.join('\n'));
  }

  if (dueLexicalItems.length > 0) {
    const items = dueLexicalItems.slice(0, 3).map(item => {
      const meaning = clip(item.translation, 40);
      return `- "${clip(item.phrase, 40)}" (${meaning})`;
    });
    blocks.push(
      [
        'STEALTH VOCABULARY RECYCLING (weave 1-2 naturally; never quiz or announce):',
        ...items,
      ].join('\n'),
    );
  }

  if (activeBriefing) {
    blocks.push(
      `ACTIVE LISTENING BRIEFING ("${clip(activeBriefing.title, 48)}", ${activeBriefing.targetCefr}): Topic: ${clip(activeBriefing.topic, 70)}. Follow-up question: ${clip(activeBriefing.comprehensionPrompt, 100)}`,
    );
  }

  if (blocks.length === 0) {
    return '';
  }

  let combined = blocks.join('\n\n');
  if (combined.length > MAX_PEDAGOGY_CHARS) {
    combined = `${combined.slice(0, MAX_PEDAGOGY_CHARS - 1).trimEnd()}…`;
  }
  return combined;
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

export interface CompressionResult {
  memory: ConversationMemory;
  supersededItemIds: string[];
}

export async function compressConversationContext(
  chat: ChatState,
  config: ModelEnvConfig,
  apiKey: string,
  force = false,
  keepRecentOverride?: number,
): Promise<CompressionResult | null> {
  const keepRecent =
    typeof keepRecentOverride === 'number'
      ? Math.max(0, keepRecentOverride)
      : force
        ? Math.min(4, config.recentTurnsWindow)
        : config.recentTurnsWindow;
  const targetCompressEnd = Math.max(0, chat.messages.length - keepRecent);

  if (targetCompressEnd <= chat.memory.compressedUpToIndex) {
    return null;
  }

  const turnsToFold = chat.messages
    .slice(chat.memory.compressedUpToIndex, targetCompressEnd)
    .filter(m => m.text.trim().length > 0);

  if (turnsToFold.length === 0) {
    return null;
  }

  const systemPrompt = [
    'You are a context-compression harness for a voice language-learning assistant.',
    'Merge the existing memory with the newly archived conversation turns into a tight, high-signal durable memory.',
    'Preserve learner level, goals, topics discussed, vocabulary practiced (target word + brief meaning), and recurring mistakes to revisit later.',
    'Keep summary under 120 words, learnerProfile under 50 words, vocabularyLearned up to 35 concise entries, recurringCorrections up to 10 concise notes.',
  ].join(' ');

  const transcriptLines = turnsToFold
    .map(m => `${m.role === 'user' ? 'Learner' : 'Tutor'}: ${m.text.trim()}`)
    .join('\n');

  const userPrompt = [
    `Learning language: ${chat.learningLanguage ?? 'Not set yet'}`,
    `Existing memory: ${JSON.stringify({
      summary: chat.memory.summary,
      learnerProfile: chat.memory.learnerProfile,
      vocabularyLearned: chat.memory.vocabularyLearned,
      recurringCorrections: chat.memory.recurringCorrections,
    })}`,
    'Turns to fold into memory:',
    transcriptLines,
  ].join('\n\n');

  const model = config.sceneDesignerModel;
  const serverUrl = config.tokenServerUrl.trim();
  let parsed: RawMemoryResponse;

  if (serverUrl.length > 0) {
    const endpoint = serverUrl.endsWith('/')
      ? `${serverUrl}compress-context`
      : `${serverUrl}/compress-context`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        model,
        systemPrompt,
        userPrompt,
        schema: CONTEXT_COMPRESSION_JSON_SCHEMA,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Compression server error (${res.status}): ${text || res.statusText}`);
    }
    parsed = (await res.json()) as RawMemoryResponse;
  } else {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      throw new Error('OpenAI API key is required for context compression.');
    }
    const res = await fetch(`${config.apiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: CONTEXT_COMPRESSION_JSON_SCHEMA,
        },
      }),
    });

    const payload = (await res.json()) as ChatCompletionsPayload;
    if (!res.ok) {
      throw new Error(payload.error?.message ?? `Context compression failed (${res.status}).`);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('Context compression returned an empty response.');
    }
    parsed = JSON.parse(content) as RawMemoryResponse;
  }

  const nextMemory: ConversationMemory = {
    compressedUpToIndex: targetCompressEnd,
    summary: parsed.summary?.trim() ?? chat.memory.summary,
    learnerProfile: parsed.learnerProfile?.trim() ?? chat.memory.learnerProfile,
    vocabularyLearned: Array.isArray(parsed.vocabularyLearned)
      ? parsed.vocabularyLearned.slice(0, 40)
      : chat.memory.vocabularyLearned,
    recurringCorrections: Array.isArray(parsed.recurringCorrections)
      ? parsed.recurringCorrections.slice(0, 12)
      : chat.memory.recurringCorrections,
    lastCompressedAt: Date.now(),
    compressionCount: chat.memory.compressionCount + 1,
  };

  const supersededItemIds = getSupersededItemIds(
    chat.messages,
    chat.memory.compressedUpToIndex,
    targetCompressEnd,
  );

  return {
    memory: nextMemory,
    supersededItemIds,
  };
}
