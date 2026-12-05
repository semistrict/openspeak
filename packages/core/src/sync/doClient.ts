import { normalizeLanguageKey, type ModelEnvConfig } from '../config/env';
import {
  createEmptyAmbientContext,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  type AmbientUtterance,
  type CefrLevel,
  type ChatMessage,
  type ChatState,
  type ContextualTranslation,
  type ConversationMemory,
  type LanguageProficiency,
  type LearnerProfile,
  type LearnerProfilePatch,
  type LearningScene,
  type LexicalItem,
  type LexicalSource,
  type ListeningBriefing,
  type PedagogySnapshot,
  type PhraseSegment,
} from '../types';

export interface AuthUser {
  id: string;
  email: string;
  role: 'admin' | 'member';
  provider?: 'bouncer' | 'magic-link';
}

export interface BouncerDeviceStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
  configId: string;
}

export type BouncerDevicePollResult =
  | { status: 'pending'; interval: number }
  | { status: 'approved'; token: string; user: AuthUser };

export async function startBouncerDeviceLogin(
  config: ModelEnvConfig,
): Promise<BouncerDeviceStartResult> {
  const url = endpoint(config, '/auth/bouncer/device/start');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = (await res.json().catch(() => ({}))) as Partial<BouncerDeviceStartResult> & {
    error?: string;
  };
  if (!res.ok || !data.deviceCode || !data.userCode) {
    throw new Error(data.error || `Could not start Bouncer sign-in (${res.status}).`);
  }
  return {
    deviceCode: data.deviceCode,
    userCode: data.userCode,
    verificationUri: data.verificationUri || 'https://bouncer.semistrict.com/device',
    verificationUriComplete:
      data.verificationUriComplete ||
      `https://bouncer.semistrict.com/device?user_code=${encodeURIComponent(data.userCode)}`,
    expiresIn: typeof data.expiresIn === 'number' ? data.expiresIn : 600,
    interval: typeof data.interval === 'number' ? data.interval : 3,
    configId: data.configId || '',
  };
}

export async function pollBouncerDeviceLogin(
  config: ModelEnvConfig,
  params: { deviceCode: string; configId?: string },
): Promise<BouncerDevicePollResult> {
  const url = endpoint(config, '/auth/bouncer/device/poll');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceCode: params.deviceCode,
      ...(params.configId ? { configId: params.configId } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: 'pending' | 'approved';
    interval?: number;
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Bouncer verification failed (${res.status}).`);
  }
  if (data.status === 'approved' && data.token && data.user) {
    setServerAuthToken(data.token);
    return { status: 'approved', token: data.token, user: data.user };
  }
  return {
    status: 'pending',
    interval: typeof data.interval === 'number' ? data.interval : 3,
  };
}

export interface InviteRecord {
  email: string;
  role: 'admin' | 'member';
  invited_by: string | null;
  created_at: number;
}

let currentAuthToken = '';

export function setServerAuthToken(token: string): void {
  currentAuthToken = token.trim();
}

export function getServerAuthToken(): string {
  return currentAuthToken;
}

function endpoint(config: ModelEnvConfig, path: string): string | null {
  const base = config.tokenServerUrl.trim().replace(/\/+$/, '');
  if (!base) {
    return null;
  }
  return `${base}${path}`;
}

export function buildServerHeaders(apiKey?: string, includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  if (currentAuthToken) {
    headers.Authorization = `Bearer ${currentAuthToken}`;
  }
  const trimmed = apiKey?.trim();
  if (trimmed) {
    headers['X-OpenAI-Api-Key'] = trimmed;
  }
  return headers;
}

export async function requestMagicLink(
  config: ModelEnvConfig,
  email: string,
  redirectUri?: string,
): Promise<{ ok: boolean; email: string; expiresInSeconds: number }> {
  const url = endpoint(config, '/auth/request');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), redirectUri }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    email?: string;
    expiresInSeconds?: number;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Sign-in email failed (${res.status}).`);
  }
  return {
    ok: Boolean(data.ok),
    email: data.email ?? email.trim(),
    expiresInSeconds: data.expiresInSeconds ?? 900,
  };
}

export async function verifyMagicCode(
  config: ModelEnvConfig,
  email: string,
  code: string,
): Promise<{ token: string; user: AuthUser }> {
  const url = endpoint(config, '/auth/verify');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim() }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!res.ok || !data.token || !data.user) {
    throw new Error(data.error || `Verification failed (${res.status}).`);
  }
  setServerAuthToken(data.token);
  return { token: data.token, user: data.user };
}

export async function fetchCurrentUser(
  config: ModelEnvConfig,
  tokenOverride?: string,
): Promise<AuthUser | null> {
  const url = endpoint(config, '/auth/me');
  const token = (tokenOverride ?? currentAuthToken).trim();
  if (!url || !token) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { user?: AuthUser };
    return data.user ?? null;
  } catch {
    return null;
  }
}

export async function listInvites(config: ModelEnvConfig): Promise<InviteRecord[]> {
  const url = endpoint(config, '/admin/invites');
  if (!url || !currentAuthToken) {
    return [];
  }
  const res = await fetch(url, {
    method: 'GET',
    headers: buildServerHeaders(undefined, false),
  });
  if (!res.ok) {
    return [];
  }
  const data = (await res.json()) as { invites?: InviteRecord[] };
  return Array.isArray(data.invites) ? data.invites : [];
}

export async function addInvite(
  config: ModelEnvConfig,
  email: string,
  role: 'admin' | 'member' = 'member',
): Promise<void> {
  const url = endpoint(config, '/admin/invites');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: buildServerHeaders(),
    body: JSON.stringify({ email: email.trim(), role }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Could not invite ${email}.`);
  }
}

export async function removeInvite(config: ModelEnvConfig, email: string): Promise<void> {
  const url = endpoint(config, '/admin/invites');
  if (!url) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(url, {
    method: 'DELETE',
    headers: buildServerHeaders(),
    body: JSON.stringify({ email: email.trim() }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Could not remove ${email}.`);
  }
}

interface RemoteStatePayload {
  learningLanguage?: string | null;
  activeVoice?: string | null;
  messages?: Array<{
    id: string;
    role: 'user' | 'assistant' | 'ambient' | 'system';
    text: string;
    timestamp: number;
    phrases?: PhraseSegment[];
    fullTranslation?: string;
    contextualTranslation?: ContextualTranslation;
    languageKey?: string;
  }>;
  activeScene?: LearningScene | null;
  memory?: Partial<ConversationMemory>;
  ambient?: {
    utterances?: AmbientUtterance[];
    summary?: string;
    lastHeardAt?: number | null;
    startedAt?: number | null;
  };
  profile?: Partial<LearnerProfile>;
  proficiencyByLanguage?: Record<string, LanguageProficiency>;
  lexicalItems?: LexicalItem[];
  activeBriefing?: ListeningBriefing | null;
  pedagogyVersion?: number;
}

function hydrateLearnerProfile(raw?: Partial<LearnerProfile> | null): LearnerProfile {
  if (!raw) {
    return { ...EMPTY_LEARNER_PROFILE };
  }
  return {
    ...EMPTY_LEARNER_PROFILE,
    ...raw,
    interests: Array.isArray(raw.interests) ? raw.interests : [],
    hobbies: Array.isArray(raw.hobbies) ? raw.hobbies : [],
    goalsByLanguage:
      raw.goalsByLanguage && typeof raw.goalsByLanguage === 'object'
        ? raw.goalsByLanguage
        : {},
    islands: Array.isArray(raw.islands) ? raw.islands : [],
  };
}

export async function fetchStateFromDO(
  config: ModelEnvConfig,
  apiKey?: string,
): Promise<ChatState | null> {
  const url = endpoint(config, '/state');
  if (!url || !currentAuthToken) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: buildServerHeaders(apiKey),
    });
    if (!res.ok) {
      return null;
    }
    const payload = (await res.json()) as RemoteStatePayload;
    const messages: ChatMessage[] = Array.isArray(payload.messages)
      ? payload.messages
          .filter(m => m.role === 'user' || m.role === 'assistant' || m.role === 'ambient')
          .map(m => ({
            id: m.id,
            role: m.role as ChatMessage['role'],
            text: m.text,
            createdAt: m.timestamp,
            status: 'final',
            phrases: Array.isArray(m.phrases) ? m.phrases : undefined,
            fullTranslation: m.fullTranslation,
            contextualTranslation: m.contextualTranslation,
            languageKey: m.languageKey,
          }))
      : [];

    const ambientBase = createEmptyAmbientContext(payload.ambient?.startedAt ?? Date.now());
    return {
      learningLanguage: payload.learningLanguage ?? null,
      activeVoice: payload.activeVoice ?? null,
      messages,
      memory: {
        ...EMPTY_MEMORY,
        ...(payload.memory ?? {}),
      },
      ambient: {
        ...ambientBase,
        startedAt: payload.ambient?.startedAt ?? ambientBase.startedAt,
        lastHeardAt: payload.ambient?.lastHeardAt ?? null,
        utterances: Array.isArray(payload.ambient?.utterances) ? payload.ambient.utterances : [],
        summary: payload.ambient?.summary ?? '',
      },
      scene: payload.activeScene ?? null,
      profile: hydrateLearnerProfile(payload.profile),
      proficiencyByLanguage:
        payload.proficiencyByLanguage && typeof payload.proficiencyByLanguage === 'object'
          ? payload.proficiencyByLanguage
          : {},
      lexicalItems: Array.isArray(payload.lexicalItems) ? payload.lexicalItems : [],
      activeBriefing: payload.activeBriefing ?? null,
      pedagogyVersion:
        typeof payload.pedagogyVersion === 'number' ? payload.pedagogyVersion : 0,
    };
  } catch {
    return null;
  }
}

export interface SyncMessageResult {
  ok: boolean;
  pedagogyVersion?: number;
}

export async function syncMessageToDO(
  config: ModelEnvConfig,
  message: ChatMessage,
  apiKey?: string,
  languageKey?: string | null,
): Promise<SyncMessageResult> {
  const url = endpoint(config, '/state/message');
  if (!url || !currentAuthToken || message.status !== 'final' || !message.text.trim()) {
    return { ok: false };
  }
  const resolvedLanguageKey = normalizeLanguageKey(languageKey ?? message.languageKey) ?? undefined;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        id: message.id,
        role: message.role,
        text: message.text,
        timestamp: message.createdAt,
        phrases: message.phrases,
        fullTranslation: message.fullTranslation,
        ...(resolvedLanguageKey ? { languageKey: resolvedLanguageKey } : {}),
      }),
    });
    if (!res.ok) {
      return { ok: false };
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      pedagogyVersion?: number;
    };
    return {
      ok: data.ok ?? true,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    // Best-effort durable mirror
    return { ok: false };
  }
}

export async function syncMetaToDO(
  config: ModelEnvConfig,
  meta: {
    learningLanguage?: string | null;
    activeVoice?: string | null;
    activeScene?: LearningScene | null;
    memory?: ConversationMemory;
  },
  apiKey?: string,
): Promise<SyncMessageResult> {
  const url = endpoint(config, '/state/meta');
  if (!url || !currentAuthToken) {
    return { ok: false };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify(meta),
    });
    if (!res.ok) {
      return { ok: false };
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      pedagogyVersion?: number;
    };
    return {
      ok: data.ok ?? true,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    // Best-effort durable mirror
    return { ok: false };
  }
}

export async function syncAmbientUtteranceToDO(
  config: ModelEnvConfig,
  utterance: AmbientUtterance,
  apiKey?: string,
): Promise<{ autoResetTriggered: boolean } | null> {
  const url = endpoint(config, '/ambient/utterance');
  if (!url || !currentAuthToken) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify(utterance),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { autoResetTriggered?: boolean };
    return { autoResetTriggered: Boolean(data.autoResetTriggered) };
  } catch {
    return null;
  }
}

export async function resetAmbientOnDO(config: ModelEnvConfig, apiKey?: string): Promise<void> {
  const url = endpoint(config, '/ambient/reset');
  if (!url || !currentAuthToken) {
    return;
  }
  try {
    await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
    });
  } catch {
    // Best-effort durable mirror
  }
}

export async function clearStateOnDO(
  config: ModelEnvConfig,
  apiKey?: string,
  options?: { resetPedagogy?: boolean },
): Promise<void> {
  const url = endpoint(config, '/state/clear');
  if (!url || !currentAuthToken) {
    return;
  }
  try {
    await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({ resetPedagogy: Boolean(options?.resetPedagogy) }),
    });
  } catch {
    // Best-effort durable mirror
  }
}

export async function fetchPedagogyFromDO(
  config: ModelEnvConfig,
  apiKey?: string,
): Promise<PedagogySnapshot | null> {
  const url = endpoint(config, '/state/pedagogy');
  if (!url || !currentAuthToken) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: buildServerHeaders(apiKey, false),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as Partial<PedagogySnapshot>;
    return {
      profile: hydrateLearnerProfile(data.profile),
      proficiencyByLanguage:
        data.proficiencyByLanguage && typeof data.proficiencyByLanguage === 'object'
          ? data.proficiencyByLanguage
          : {},
      lexicalItems: Array.isArray(data.lexicalItems) ? data.lexicalItems : [],
      activeBriefing: data.activeBriefing ?? null,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : 0,
    };
  } catch {
    return null;
  }
}

export async function patchLearnerProfileOnDO(
  config: ModelEnvConfig,
  patch: LearnerProfilePatch,
  apiKey?: string,
): Promise<{
  profile: LearnerProfile;
  proficiencyByLanguage?: Record<string, LanguageProficiency>;
  pedagogyVersion?: number;
} | null> {
  const url = endpoint(config, '/profile');
  if (!url || !currentAuthToken) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      profile?: Partial<LearnerProfile>;
      proficiencyByLanguage?: Record<string, LanguageProficiency>;
      pedagogyVersion?: number;
    };
    return {
      profile: hydrateLearnerProfile(data.profile),
      proficiencyByLanguage: data.proficiencyByLanguage,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    return null;
  }
}

export interface CaptureLexicalItemInput {
  languageKey: string;
  phrase: string;
  translation: string;
  literal?: string;
  contextSentence?: string;
  category?: string;
  source: LexicalSource;
}

export async function captureLexicalItemOnDO(
  config: ModelEnvConfig,
  input: CaptureLexicalItemInput,
  apiKey?: string,
): Promise<{
  item: LexicalItem;
  isLapse: boolean;
  pedagogyVersion?: number;
} | null> {
  const url = endpoint(config, '/srs/capture');
  if (!url || !currentAuthToken) {
    return null;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        ...input,
        languageKey: normalizeLanguageKey(input.languageKey) ?? input.languageKey,
      }),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      item?: LexicalItem;
      isLapse?: boolean;
      pedagogyVersion?: number;
    };
    if (!data.item) {
      return null;
    }
    return {
      item: data.item,
      isLapse: Boolean(data.isLapse),
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    return null;
  }
}

export async function fetchDueLexicalItemsFromDO(
  config: ModelEnvConfig,
  languageKey: string,
  limit = 3,
  apiKey?: string,
): Promise<LexicalItem[]> {
  const normalized = normalizeLanguageKey(languageKey);
  const url = endpoint(config, '/srs/due');
  if (!url || !currentAuthToken || !normalized) {
    return [];
  }
  try {
    const query = `?languageKey=${encodeURIComponent(normalized)}&limit=${encodeURIComponent(String(limit))}`;
    const res = await fetch(`${url}${query}`, {
      method: 'GET',
      headers: buildServerHeaders(apiKey, false),
    });
    if (!res.ok) {
      return [];
    }
    const data = (await res.json()) as { items?: LexicalItem[] };
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

export interface GenerateBriefingInput {
  language?: string;
  languageKey?: string;
  topic?: string;
  seriesTag?: string;
  islandId?: string;
}

export async function generateBriefingOnDO(
  config: ModelEnvConfig,
  input: GenerateBriefingInput = {},
  apiKey?: string,
): Promise<ListeningBriefing> {
  const url = endpoint(config, '/briefings/generate');
  if (!url || !currentAuthToken) {
    throw new Error('Server URL and sign-in are required to generate listening briefings.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50_000);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      signal: controller.signal,
      body: JSON.stringify({
        ...input,
        languageKey:
          normalizeLanguageKey(input.languageKey ?? input.language) ?? undefined,
      }),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Story generation timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as {
    briefing?: ListeningBriefing;
    error?: string;
  };
  if (!res.ok || !data.briefing) {
    throw new Error(data.error || `Briefing generation failed (${res.status}).`);
  }
  return data.briefing;
}

export async function listBriefingsFromDO(
  config: ModelEnvConfig,
  languageKey?: string,
  apiKey?: string,
): Promise<ListeningBriefing[]> {
  const url = endpoint(config, '/briefings');
  if (!url || !currentAuthToken) {
    return [];
  }
  const normalized = normalizeLanguageKey(languageKey);
  const fullUrl = normalized
    ? `${url}?languageKey=${encodeURIComponent(normalized)}`
    : url;
  try {
    const res = await fetch(fullUrl, {
      method: 'GET',
      headers: buildServerHeaders(apiKey, false),
    });
    if (!res.ok) {
      return [];
    }
    const data = (await res.json()) as { briefings?: ListeningBriefing[] };
    return Array.isArray(data.briefings) ? data.briefings : [];
  } catch {
    return [];
  }
}

export async function markBriefingListenedOnDO(
  config: ModelEnvConfig,
  briefingId: string,
  apiKey?: string,
): Promise<{ ok: boolean; listenedAt?: number; pedagogyVersion?: number }> {
  const url = endpoint(config, `/briefings/${encodeURIComponent(briefingId)}/listened`);
  if (!url || !currentAuthToken) {
    return { ok: false };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
    });
    if (!res.ok) {
      return { ok: false };
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      listenedAt?: number;
      pedagogyVersion?: number;
    };
    return {
      ok: data.ok ?? true,
      listenedAt: typeof data.listenedAt === 'number' ? data.listenedAt : undefined,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    return { ok: false };
  }
}

export function fetchBriefingAudioUrl(
  config: ModelEnvConfig,
  briefingId: string,
): string | null {
  return endpoint(config, `/briefings/${encodeURIComponent(briefingId)}/audio`);
}

export async function fetchBriefingAudioArrayBuffer(
  config: ModelEnvConfig,
  briefingId: string,
  apiKey?: string,
): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const url = fetchBriefingAudioUrl(config, briefingId);
  if (!url || !currentAuthToken) {
    throw new Error('Server URL and sign-in are required to fetch briefing audio.');
  }
  const res = await fetch(url, {
    method: 'GET',
    headers: buildServerHeaders(apiKey, false),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Failed to fetch briefing audio (${res.status}).`);
  }
  const buffer = await res.arrayBuffer();
  const contentType = res.headers.get('Content-Type') || 'audio/mpeg';
  return { buffer, contentType };
}

export async function triggerProficiencyAssessmentOnDO(
  config: ModelEnvConfig,
  languageKey?: string,
  apiKey?: string,
): Promise<{
  queued: boolean;
  proficiency?: LanguageProficiency;
  pedagogyVersion?: number;
} | null> {
  const url = endpoint(config, '/proficiency/assess');
  if (!url || !currentAuthToken) {
    return null;
  }
  const normalized = normalizeLanguageKey(languageKey);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify(normalized ? { languageKey: normalized } : {}),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      queued?: boolean;
      proficiency?: LanguageProficiency;
      pedagogyVersion?: number;
    };
    return {
      queued: Boolean(data.queued),
      proficiency: data.proficiency,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    return null;
  }
}

export interface TranslateUserTurnInput {
  messageId: string;
  text?: string;
  language?: string;
  languageKey?: string;
}

export async function translateUserTurnOnDO(
  config: ModelEnvConfig,
  input: TranslateUserTurnInput,
  apiKey?: string,
): Promise<ContextualTranslation | null> {
  const url = endpoint(config, '/translate-turn');
  if (!url || !currentAuthToken) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      signal: controller.signal,
      body: JSON.stringify({
        messageId: input.messageId,
        ...(input.text ? { text: input.text } : {}),
        ...(input.language ? { language: input.language } : {}),
        languageKey:
          normalizeLanguageKey(input.languageKey ?? input.language) ?? undefined,
      }),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json().catch(() => ({}))) as {
      contextualTranslation?: ContextualTranslation | null;
    };
    return data.contextualTranslation ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface SynthesizeSpeechInput {
  text: string;
  language: string;
  cefr?: CefrLevel;
}

export async function synthesizeSpeechOnDO(
  config: ModelEnvConfig,
  input: SynthesizeSpeechInput,
  apiKey?: string,
): Promise<{ buffer: ArrayBuffer; contentType: string; model?: string }> {
  const cleanText = input.text.trim();
  if (!cleanText) {
    throw new Error('Text is required for speech playback.');
  }

  const url = endpoint(config, '/tts');
  if (!url || !currentAuthToken) {
    throw new Error('Sign in to OpenSpeak to speak phrases aloud with native audio.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: buildServerHeaders(apiKey),
    body: JSON.stringify({
      text: cleanText,
      language: input.language,
      ...(input.cefr ? { cefr: input.cefr } : {}),
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Speech synthesis failed (${res.status}).`);
  }
  const buffer = await res.arrayBuffer();
  const contentType = res.headers.get('Content-Type') || 'audio/wav';
  const model = res.headers.get('X-OpenSpeak-TTS-Model') || undefined;
  return { buffer, contentType, model };
}
