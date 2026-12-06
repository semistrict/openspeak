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
} from '../types';
import { withUserRpc, type RpcRemoteStatePayload } from './rpcClient';

export interface AuthUser {
  id: string;
  email: string;
  role: 'admin' | 'member';
  provider?: 'bouncer' | 'magic-link';
}

/** A device login started through the Worker (the SDK keeps the device code sealed in `deviceToken`). */
export interface BouncerDeviceStartResult {
  deviceToken: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export type BouncerDevicePollResult =
  | { status: 'pending'; interval: number }
  | { status: 'approved'; token: string; user: AuthUser };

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

function hasRpcConfig(config: ModelEnvConfig, tokenOverride?: string): boolean {
  return Boolean(
    config.tokenServerUrl.trim().length > 0 && (tokenOverride ?? currentAuthToken).trim().length > 0,
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// ---- Public Auth Bootstrap Endpoints (Pre-session OAuth / Magic Link) ----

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
  const data = (await res.json().catch(() => ({}))) as {
    device_token?: string;
    user_code?: string;
    verification_uri?: string;
    verification_uri_complete?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
  };
  if (
    !res.ok ||
    !data.device_token ||
    !data.user_code ||
    !data.verification_uri ||
    typeof data.expires_in !== 'number'
  ) {
    throw new Error(data.error || `Could not start Bouncer sign-in (${res.status}).`);
  }
  return {
    deviceToken: data.device_token,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    verificationUriComplete:
      data.verification_uri_complete ??
      `${data.verification_uri}?code=${encodeURIComponent(data.user_code)}`,
    expiresIn: data.expires_in,
    interval: typeof data.interval === 'number' ? data.interval : 5,
  };
}

/**
 * Polls a device login once. On approval, trades the Bouncer session for an OpenSpeak session
 * token (the same bearer token a magic-link sign-in yields) and installs it.
 */
export async function pollBouncerDeviceLogin(
  config: ModelEnvConfig,
  params: { deviceToken: string; interval: number },
): Promise<BouncerDevicePollResult> {
  const pollUrl = endpoint(config, '/auth/bouncer/device/poll');
  const sessionUrl = endpoint(config, '/auth/bouncer-session');
  if (!pollUrl || !sessionUrl) {
    throw new Error('Server URL is not configured.');
  }
  const res = await fetch(pollUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_token: params.deviceToken,
      mode: 'token',
      interval: params.interval,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: 'pending' | 'approved' | 'error';
    interval?: number;
    session?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || data.status === 'error') {
    throw new Error(
      data.error_description || data.error || `Bouncer verification failed (${res.status}).`,
    );
  }
  if (data.status !== 'approved') {
    return {
      status: 'pending',
      interval: typeof data.interval === 'number' ? data.interval : params.interval,
    };
  }
  if (!data.session) {
    throw new Error('Bouncer approved the sign-in without a session.');
  }

  const sessionRes = await fetch(sessionUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${data.session}` },
  });
  const session = (await sessionRes.json().catch(() => ({}))) as {
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!sessionRes.ok || !session.token || !session.user) {
    throw new Error(session.error || `Could not finish Bouncer sign-in (${sessionRes.status}).`);
  }
  setServerAuthToken(session.token);
  return { status: 'approved', token: session.token, user: session.user };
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

// ---- Authenticated Per-User SQLite DO Calls over Cap'n Web (/rpc) ----

export async function fetchCurrentUser(
  config: ModelEnvConfig,
  tokenOverride?: string,
): Promise<AuthUser | null> {
  const token = (tokenOverride ?? currentAuthToken).trim();
  if (!hasRpcConfig(config, token)) {
    return null;
  }
  try {
    return await withUserRpc(config, token, undefined, session => session.getCurrentUser());
  } catch {
    return null;
  }
}

export async function listInvites(config: ModelEnvConfig): Promise<InviteRecord[]> {
  if (!hasRpcConfig(config)) {
    return [];
  }
  try {
    const invites = await withUserRpc(config, currentAuthToken, undefined, session =>
      session.listInvites(),
    );
    return Array.isArray(invites) ? invites : [];
  } catch {
    return [];
  }
}

export async function addInvite(
  config: ModelEnvConfig,
  email: string,
  role: 'admin' | 'member' = 'member',
): Promise<void> {
  await withUserRpc(config, currentAuthToken, undefined, session =>
    session.addInvite(email.trim(), role),
  );
}

export async function removeInvite(config: ModelEnvConfig, email: string): Promise<void> {
  await withUserRpc(config, currentAuthToken, undefined, session =>
    session.removeInvite(email.trim()),
  );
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

export function hydrateRemoteStatePayload(payload: RpcRemoteStatePayload): ChatState {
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
}

export async function fetchStateFromDO(
  config: ModelEnvConfig,
  apiKey?: string,
): Promise<ChatState | null> {
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const payload: RpcRemoteStatePayload = await withUserRpc(
      config,
      currentAuthToken,
      apiKey,
      session => session.getState(),
    );
    return hydrateRemoteStatePayload(payload);
  } catch {
    return null;
  }
}

export async function completeOnboardingOnDO(
  config: ModelEnvConfig,
  params: { language: string; cefr: CefrLevel; activeVoice?: string },
  apiKey?: string,
): Promise<ChatState | null> {
  if (!hasRpcConfig(config)) {
    return null;
  }
  const res = await withUserRpc(config, currentAuthToken, apiKey, session =>
    session.completeOnboarding(params),
  );
  return res.state ? hydrateRemoteStatePayload(res.state) : null;
}

export async function compactConversationOnDO(
  config: ModelEnvConfig,
  instructions?: string,
  apiKey?: string,
): Promise<ChatState | null> {
  if (!hasRpcConfig(config)) {
    return null;
  }
  const res = await withUserRpc(config, currentAuthToken, apiKey, session =>
    session.compactConversation(instructions),
  );
  return res.state ? hydrateRemoteStatePayload(res.state) : null;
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
  if (!hasRpcConfig(config) || message.status !== 'final' || !message.text.trim()) {
    return { ok: false };
  }
  const resolvedLanguageKey = normalizeLanguageKey(languageKey ?? message.languageKey) ?? undefined;
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.upsertMessage({
        id: message.id,
        role: message.role,
        text: message.text,
        timestamp: message.createdAt,
        phrases: message.phrases,
        fullTranslation: message.fullTranslation,
        ...(resolvedLanguageKey ? { languageKey: resolvedLanguageKey } : {}),
      }),
    );
    return {
      ok: data.ok ?? true,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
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
  if (!hasRpcConfig(config)) {
    return { ok: false };
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.updateMeta(meta),
    );
    return {
      ok: data.ok ?? true,
      pedagogyVersion:
        typeof data.pedagogyVersion === 'number' ? data.pedagogyVersion : undefined,
    };
  } catch {
    return { ok: false };
  }
}

export async function syncAmbientUtteranceToDO(
  config: ModelEnvConfig,
  utterance: AmbientUtterance,
  apiKey?: string,
): Promise<{ autoResetTriggered: boolean } | null> {
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.appendAmbientUtterance(utterance),
    );
    return { autoResetTriggered: Boolean(data.autoResetTriggered) };
  } catch {
    return null;
  }
}

export async function resetAmbientOnDO(config: ModelEnvConfig, apiKey?: string): Promise<void> {
  if (!hasRpcConfig(config)) {
    return;
  }
  try {
    await withUserRpc(config, currentAuthToken, apiKey, session => session.resetAmbient());
  } catch {
    // Best-effort durable mirror
  }
}

export async function clearStateOnDO(
  config: ModelEnvConfig,
  apiKey?: string,
  options?: { resetPedagogy?: boolean },
): Promise<void> {
  if (!hasRpcConfig(config)) {
    return;
  }
  try {
    await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.clearState({ resetPedagogy: Boolean(options?.resetPedagogy) }),
    );
  } catch {
    // Best-effort durable mirror
  }
}

export async function fetchPedagogyFromDO(
  config: ModelEnvConfig,
  apiKey?: string,
): Promise<PedagogySnapshot | null> {
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.getPedagogy(),
    );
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
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.patchProfile(patch),
    );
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
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.captureLexicalItem({
        ...input,
        languageKey: normalizeLanguageKey(input.languageKey) ?? input.languageKey,
      }),
    );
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
  if (!hasRpcConfig(config) || !normalized) {
    return [];
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.getDueLexicalItems({ languageKey: normalized, limit }),
    );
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
  if (!hasRpcConfig(config)) {
    throw new Error('Server URL and sign-in are required to generate listening briefings.');
  }
  const data = await withTimeout(
    withUserRpc(config, currentAuthToken, apiKey, session =>
      session.generateBriefing({
        ...input,
        languageKey: normalizeLanguageKey(input.languageKey ?? input.language) ?? undefined,
      }),
    ),
    55_000,
    'Story generation timed out. Please try again.',
  );
  if (!data.briefing) {
    throw new Error('Briefing generation failed.');
  }
  return data.briefing;
}

export async function listBriefingsFromDO(
  config: ModelEnvConfig,
  languageKey?: string,
  apiKey?: string,
): Promise<ListeningBriefing[]> {
  if (!hasRpcConfig(config)) {
    return [];
  }
  const normalized = normalizeLanguageKey(languageKey);
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.listBriefings(normalized ? { languageKey: normalized } : {}),
    );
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
  if (!hasRpcConfig(config)) {
    return { ok: false };
  }
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.markBriefingListened(briefingId),
    );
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
  if (!hasRpcConfig(config)) {
    throw new Error('Server URL and sign-in are required to fetch briefing audio.');
  }
  const audio = await withUserRpc(config, currentAuthToken, apiKey, session =>
    session.getBriefingAudio(briefingId),
  );
  if (!audio || audio.audioBytes.byteLength === 0) {
    throw new Error('Briefing audio not found.');
  }
  return {
    buffer: audio.audioBytes.slice().buffer,
    contentType: audio.mimeType || 'audio/wav',
  };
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
  if (!hasRpcConfig(config)) {
    return null;
  }
  const normalized = normalizeLanguageKey(languageKey);
  try {
    const data = await withUserRpc(config, currentAuthToken, apiKey, session =>
      session.assessProficiency(normalized ? { languageKey: normalized } : {}),
    );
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
  if (!hasRpcConfig(config)) {
    return null;
  }
  try {
    const data = await withTimeout(
      withUserRpc(config, currentAuthToken, apiKey, session =>
        session.translateTurn({
          messageId: input.messageId,
          ...(input.text ? { text: input.text } : {}),
          ...(input.language ? { language: input.language } : {}),
          languageKey: normalizeLanguageKey(input.languageKey ?? input.language) ?? undefined,
        }),
      ),
      30_000,
      'Translation timed out.',
    );
    return data.contextualTranslation ?? null;
  } catch {
    return null;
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
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to speak phrases aloud with native audio.');
  }
  const result = await withUserRpc(config, currentAuthToken, apiKey, session =>
    session.synthesizeSpeech({
      text: cleanText,
      language: input.language,
      ...(input.cefr ? { cefr: input.cefr } : {}),
    }),
  );
  return {
    buffer: result.audioBytes.slice().buffer,
    contentType: result.mimeType || 'audio/wav',
    model: result.model,
  };
}

export async function createRealtimeSessionOnDO(
  config: ModelEnvConfig,
  params: { model?: string; voice?: string; instructions?: string },
  apiKey?: string,
): Promise<{ value?: string; client_secret?: { value?: string }; error?: { message?: string } }> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to start a voice session.');
  }
  return withUserRpc(config, currentAuthToken, apiKey, session =>
    session.createRealtimeSession(params),
  );
}

export async function mapPhrasesOnDO(
  config: ModelEnvConfig,
  params: {
    model?: string;
    systemPrompt: string;
    userPrompt: string;
    schema: Record<string, unknown>;
    messageId?: string;
  },
  apiKey?: string,
): Promise<unknown> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to map phrases.');
  }
  return withTimeout(
    withUserRpc(config, currentAuthToken, apiKey, session => session.mapPhrases(params)),
    25_000,
    'Phrase translation timed out.',
  );
}

export async function designSceneOnDO(
  config: ModelEnvConfig,
  params: {
    model?: string;
    systemPrompt: string;
    userPrompt: string;
    schema: Record<string, unknown>;
  },
  apiKey?: string,
): Promise<unknown> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to design a scene.');
  }
  return withUserRpc(config, currentAuthToken, apiKey, session => session.designScene(params));
}

export async function compressContextOnDO(
  config: ModelEnvConfig,
  params: {
    model?: string;
    systemPrompt: string;
    userPrompt: string;
    schema: Record<string, unknown>;
  },
  apiKey?: string,
): Promise<unknown> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to compress context.');
  }
  return withUserRpc(config, currentAuthToken, apiKey, session =>
    session.compressContext(params),
  );
}

export async function askAmbientOnDO(
  config: ModelEnvConfig,
  params: {
    question?: string;
    targetLanguage?: string | null;
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
  },
  apiKey?: string,
): Promise<{ answer?: string }> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to ask about ambient audio.');
  }
  return withUserRpc(config, currentAuthToken, apiKey, session => session.askAmbient(params));
}

export async function transcribeAudioOnDO(
  config: ModelEnvConfig,
  params: {
    audioBytes: Uint8Array;
    mimeType: string;
    fileName: string;
    model?: string;
    language?: string;
    prompt?: string;
  },
  apiKey?: string,
): Promise<{ text: string; rawJson: string }> {
  if (!hasRpcConfig(config)) {
    throw new Error('Sign in to OpenSpeak to transcribe audio.');
  }
  return withUserRpc(config, currentAuthToken, apiKey, session =>
    session.transcribeAudio(params),
  );
}
