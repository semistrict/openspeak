import { newHttpBatchRpcSession, newWebSocketRpcSession, type RpcPromise } from 'capnweb';
import type { ModelEnvConfig } from '../config/env';

/**
 * Ensures browser globals referenced by capnweb (`WritableStream`, `ReadableStream`,
 * `structuredClone`, `TextEncoder`, `TextDecoder`) exist on React Native Hermes.
 */
function ensureCapnWebRuntimeGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.WritableStream === 'undefined') {
    g.WritableStream = class WritableStreamPolyfill {};
  }
  if (typeof g.ReadableStream === 'undefined') {
    g.ReadableStream = class ReadableStreamPolyfill {};
  }
  if (typeof g.structuredClone !== 'function') {
    const clone = <T>(val: T): T => {
      if (val === null || typeof val !== 'object') {
        return val;
      }
      if (val instanceof Uint8Array) {
        return new Uint8Array(val) as unknown as T;
      }
      if (val instanceof Date) {
        return new Date(val.getTime()) as unknown as T;
      }
      if (Array.isArray(val)) {
        return val.map(item => clone(item)) as unknown as T;
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = clone(v);
      }
      return out as T;
    };
    g.structuredClone = clone;
  }
  if (typeof g.TextEncoder === 'undefined') {
    g.TextEncoder = class TextEncoderPolyfill {
      encode(input = ''): Uint8Array {
        const bytes: number[] = [];
        for (let i = 0; i < input.length; i += 1) {
          const code = input.charCodeAt(i);
          bytes.push(code < 0x80 ? code : 0x3f);
        }
        return new Uint8Array(bytes);
      }
    };
  }
  if (typeof g.TextDecoder === 'undefined') {
    g.TextDecoder = class TextDecoderPolyfill {
      decode(input?: Uint8Array): string {
        if (!input) {
          return '';
        }
        let out = '';
        for (let i = 0; i < input.length; i += 1) {
          out += String.fromCharCode(input[i] ?? 0);
        }
        return out;
      }
    };
  }
}

ensureCapnWebRuntimeGlobals();
import type {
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
  PedagogySnapshot,
  PhraseSegment,
} from '../types';

export interface RpcAuthUser {
  id: string;
  email: string;
  role: 'admin' | 'member';
}

export interface RpcInviteRecord {
  email: string;
  role: 'admin' | 'member';
  invited_by: string | null;
  created_at: number;
}

export interface RpcRemoteStatePayload {
  sessionId?: string;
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

export interface OpenSpeakUserSessionRpc {
  getCurrentUser(): Promise<RpcAuthUser>;
  subscribe(
    onState: (state: RpcRemoteStatePayload) => void,
  ): Promise<{ state: RpcRemoteStatePayload; unsubscribe: () => void }>;
  getState(): Promise<RpcRemoteStatePayload>;
  getPedagogy(): Promise<Partial<PedagogySnapshot>>;
  completeOnboarding(params: {
    language: string;
    cefr: CefrLevel;
    activeVoice?: string;
  }): Promise<{ ok: boolean; state: RpcRemoteStatePayload }>;
  compactConversation(
    instructions?: string,
  ): Promise<{ ok: boolean; taskId: number; state: RpcRemoteStatePayload }>;
  upsertMessage(msg: {
    id: string;
    role: 'user' | 'assistant' | 'ambient' | 'system';
    text: string;
    timestamp: number;
    phrases?: PhraseSegment[];
    fullTranslation?: string;
    languageKey?: string;
  }): Promise<{ ok: boolean; id: string; pedagogyVersion?: number }>;
  updateMeta(patch: {
    learningLanguage?: string | null;
    activeVoice?: string | null;
    activeScene?: LearningScene | null;
    memory?: ConversationMemory;
  }): Promise<{ ok: boolean; pedagogyVersion?: number }>;
  clearState(options?: { resetPedagogy?: boolean }): Promise<{ ok: boolean }>;
  patchProfile(patch: LearnerProfilePatch): Promise<{
    ok: boolean;
    profile?: Partial<LearnerProfile>;
    proficiencyByLanguage?: Record<string, LanguageProficiency>;
    pedagogyVersion?: number;
  }>;
  assessProficiency(params?: {
    languageKey?: string;
    language?: string;
    wait?: boolean;
  }): Promise<{
    ok: boolean;
    queued?: boolean;
    proficiency?: LanguageProficiency;
    pedagogyVersion?: number;
  }>;
  captureLexicalItem(input: {
    languageKey: string;
    phrase: string;
    translation: string;
    literal?: string;
    contextSentence?: string;
    category?: string;
    source: LexicalSource;
  }): Promise<{
    ok: boolean;
    item?: LexicalItem;
    isLapse?: boolean;
    pedagogyVersion?: number;
  }>;
  getDueLexicalItems(params: {
    languageKey?: string | null;
    limit?: number;
    markInjected?: boolean;
  }): Promise<{ items?: LexicalItem[] }>;
  generateBriefing(input?: {
    language?: string;
    languageKey?: string;
    topic?: string;
    seriesTag?: string;
    islandId?: string;
  }): Promise<{
    ok: boolean;
    briefing?: ListeningBriefing;
    pedagogyVersion?: number;
  }>;
  listBriefings(params?: {
    languageKey?: string | null;
    limit?: number;
  }): Promise<{ briefings?: ListeningBriefing[] }>;
  markBriefingListened(briefingId: string): Promise<{
    ok: boolean;
    listenedAt?: number | null;
    pedagogyVersion?: number;
  }>;
  getBriefingAudio(
    briefingId: string,
  ): Promise<{ audioBytes: Uint8Array; mimeType: string } | null>;
  createRealtimeSession(params: {
    model?: string;
    voice?: string;
    instructions?: string;
  }): Promise<{
    value?: string;
    client_secret?: { value?: string };
    error?: { message?: string };
  }>;
  designScene(params: {
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
    schema?: Record<string, unknown>;
  }): Promise<unknown>;
  mapPhrases(params: {
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
    schema?: Record<string, unknown>;
    messageId?: string;
  }): Promise<unknown>;
  compressContext(params: {
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
    schema?: Record<string, unknown>;
  }): Promise<unknown>;
  appendAmbientUtterance(utterance: AmbientUtterance): Promise<{
    ok: boolean;
    id: string;
    autoResetTriggered?: boolean;
  }>;
  resetAmbient(): Promise<{ ok: boolean }>;
  askAmbient(params: {
    question?: string;
    targetLanguage?: string | null;
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
  }): Promise<{ answer?: string }>;
  translateTurn(params: {
    messageId: string;
    text?: string;
    language?: string;
    languageKey?: string;
  }): Promise<{
    ok: boolean;
    messageId: string;
    contextualTranslation?: ContextualTranslation | null;
    cached?: boolean;
  }>;
  synthesizeSpeech(params: {
    text: string;
    language?: string;
    cefr?: CefrLevel;
  }): Promise<{
    audioBytes: Uint8Array;
    mimeType: string;
    cached: boolean;
    model?: string;
  }>;
  transcribeAudio(params: {
    audioBytes: Uint8Array;
    mimeType: string;
    fileName: string;
    model?: string;
    language?: string;
    prompt?: string;
  }): Promise<{ text: string; rawJson: string }>;
  listInvites(): Promise<RpcInviteRecord[]>;
  addInvite(email: string, role?: 'admin' | 'member'): Promise<{ email: string; role: 'admin' | 'member' }>;
  removeInvite(email: string): Promise<{ removed: string }>;
}

export interface OpenSpeakRootRpc {
  authenticate(token: string, apiKey?: string): OpenSpeakUserSessionRpc;
}

export function getRpcEndpoint(config: ModelEnvConfig): string | null {
  const base = config.tokenServerUrl.trim().replace(/\/+$/, '');
  if (!base) {
    return null;
  }
  return `${base}/rpc`;
}

export function getRpcWebSocketEndpoint(config: ModelEnvConfig): string | null {
  const httpUrl = getRpcEndpoint(config);
  if (!httpUrl) {
    return null;
  }
  if (httpUrl.startsWith('https://')) {
    return `wss://${httpUrl.slice('https://'.length)}`;
  }
  if (httpUrl.startsWith('http://')) {
    return `ws://${httpUrl.slice('http://'.length)}`;
  }
  return null;
}

export interface LiveRpcSubscription {
  close(): void;
}

/**
 * Opens a persistent Cap'n Web WebSocket session to `/rpc`, authenticates the user's
 * isolated SQLite Durable Object, and subscribes to live `pi-durable` commit pushes.
 */
export async function openLiveStateSubscription(
  config: ModelEnvConfig,
  token: string,
  apiKey: string | undefined,
  onState: (payload: RpcRemoteStatePayload) => void,
  onDisconnect?: (err?: unknown) => void,
): Promise<{ initialState: RpcRemoteStatePayload; subscription: LiveRpcSubscription }> {
  const wsUrl = getRpcWebSocketEndpoint(config);
  const trimmedToken = token.trim();
  if (!wsUrl || !trimmedToken) {
    throw new Error('Server WebSocket URL and sign-in are required.');
  }

  const root = newWebSocketRpcSession<OpenSpeakRootRpc>(wsUrl);
  let closed = false;
  let remoteUnsubscribe: (() => void) | null = null;

  const disposeRoot = () => {
    const disposeSym = (Symbol as { dispose?: symbol }).dispose;
    if (disposeSym) {
      try {
        (root as unknown as Record<symbol, (() => void) | undefined>)[disposeSym]?.();
      } catch {
        // ignore dispose errors
      }
    }
  };

  root.onRpcBroken?.((err: unknown) => {
    if (!closed) {
      closed = true;
      onDisconnect?.(err);
    }
  });

  try {
    const session = root.authenticate(trimmedToken, apiKey?.trim() || undefined);
    const { state, unsubscribe } = await session.subscribe(nextState => {
      if (!closed) {
        onState(nextState);
      }
    });
    remoteUnsubscribe = unsubscribe;
    return {
      initialState: state,
      subscription: {
        close() {
          if (closed) {
            return;
          }
          closed = true;
          try {
            remoteUnsubscribe?.();
          } catch {
            // ignore
          }
          disposeRoot();
        },
      },
    };
  } catch (err) {
    closed = true;
    disposeRoot();
    throw err;
  }
}

/**
 * Executes one or more pipelined Cap'n Web RPC calls against the authenticated
 * user's isolated per-user SQLite Durable Object in a single HTTP batch round-trip.
 */
export async function withUserRpc<T>(
  config: ModelEnvConfig,
  token: string,
  apiKey: string | undefined,
  fn: (session: RpcPromise<OpenSpeakUserSessionRpc>) => PromiseLike<T>,
): Promise<T> {
  const rpcUrl = getRpcEndpoint(config);
  const trimmedToken = token.trim();
  if (!rpcUrl || !trimmedToken) {
    throw new Error('Server URL and sign-in are required.');
  }
  const root = newHttpBatchRpcSession<OpenSpeakRootRpc>(rpcUrl);
  try {
    const session = root.authenticate(trimmedToken, apiKey?.trim() || undefined);
    return await fn(session);
  } finally {
    const disposeSym = (Symbol as { dispose?: symbol }).dispose;
    if (disposeSym) {
      (root as unknown as Record<symbol, (() => void) | undefined>)[disposeSym]?.();
    }
  }
}
