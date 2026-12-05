import { mapMessagePhrases } from '../agents/phraseMapper';
import { designLearningScene } from '../agents/sceneDesigner';
import {
  createModelEnvConfig,
  ENV as DEFAULT_ENV,
  normalizeLanguageKey,
  resolveVoiceForLanguage,
  type ModelEnvConfig,
} from '../config/env';
import {
  appendAmbientUtterance,
  askAmbientSubagent,
  ensureFreshAmbientContext,
} from '../harness/ambientHarness';
import {
  compressConversationContext,
  detectSessionGap,
  getRecentMessagesForHydration,
} from '../harness/contextHarness';
import { cefrToMidpoint, createEmptyProficiency, getActiveProficiency } from '../pedagogy/proficiency';
import {
  createLexicalItem,
  extractCapturablePhrase,
  normalizePhraseKey,
  recordPhraseLookupLapse,
  selectDueLexicalItems,
} from '../pedagogy/srs';
import {
  applyRealtimeEventToMessages,
  type RealtimeServerEvent,
  type RealtimeToolCall,
} from '../realtime/protocol';
import {
  captureLexicalItemOnDO,
  clearStateOnDO,
  compactConversationOnDO,
  completeOnboardingOnDO,
  fetchCurrentUser,
  fetchStateFromDO,
  generateBriefingOnDO,
  getServerAuthToken,
  hydrateRemoteStatePayload,
  markBriefingListenedOnDO,
  patchLearnerProfileOnDO,
  resetAmbientOnDO,
  setServerAuthToken,
  syncAmbientUtteranceToDO,
  syncMessageToDO,
  syncMetaToDO,
  synthesizeSpeechOnDO,
  translateUserTurnOnDO,
  type AuthUser,
} from '../sync/doClient';
import { openLiveStateSubscription, type LiveRpcSubscription } from '../sync/rpcClient';
import {
  createEmptyAmbientContext,
  EMPTY_CHAT_STATE,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  type BriefingSegment,
  type CefrLevel,
  type ChatMessage,
  type ChatState,
  type ConnectionState,
  type ConversationalIsland,
  type ConversationMemory,
  type LearnerProfilePatch,
  type LearningScene,
  type LexicalItem,
  type LexicalSource,
  type ListeningBriefing,
  type PedagogyContext,
  type PhraseSegment,
  type SceneItem,
  type SessionMode,
  type VoiceInputMode,
} from '../types';

export const API_KEY_SECRET = 'openai_api_key';
export const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';

export interface VoiceConnectContext {
  learningLanguage: string | null;
  memory: ConversationMemory;
  scene: LearningScene | null;
  recentMessages: ChatMessage[];
  voiceOverride?: string | null;
  pedagogy?: PedagogyContext | null;
  voiceInputMode?: VoiceInputMode;
}

export interface VoiceTransportCallbacks {
  onStateChange: (state: ConnectionState) => void;
  onServerEvent: (event: RealtimeServerEvent) => void;
  onToolCall: (toolCall: RealtimeToolCall) => void;
  onLevels: (mic: number, speaker: number, speaking: boolean) => void;
  onAmbientTranscript: (text: string) => void;
  onError: (message: string) => void;
}

export interface VoiceTransportAdapter {
  connect(
    config: ModelEnvConfig,
    apiKey: string,
    context: VoiceConnectContext,
  ): Promise<string | null>;
  disconnect(): void;
  setMuted(muted: boolean): void;
  setVoiceInputMode?(mode: VoiceInputMode): void;
  beginPttTurn?(): void;
  endPttTurn?(): void;
  updateInstructions(
    learningLanguage: string | null,
    memory: ConversationMemory,
    scene: LearningScene | null,
    pedagogy?: PedagogyContext | null,
  ): void;
  sendToolOutput(
    callId: string,
    output: Record<string, unknown>,
    triggerResponse?: boolean,
  ): void;
  requestResponse?(): void;
  sendSceneItemTapCue(item: SceneItem, language: string): void;
  sendBriefingDiscussionCue(briefing: ListeningBriefing): void;
  sendWelcomeGreetingCue?(language: string, cefr: CefrLevel): void;
  deleteConversationItem?(itemId: string): void;
  startAmbient?(config: ModelEnvConfig, apiKey: string): Promise<boolean>;
  stopAmbient?(): void;
}

export interface AudioPlaybackAdapter {
  play(
    cacheKey: string,
    buffer: ArrayBuffer,
    contentType: string,
    onEnded: () => void,
    onError: () => void,
  ): Promise<void>;
  stop(): void;
}

export interface PlatformStorageAdapter {
  getEnv(): Promise<Record<string, string | undefined>>;
  getSecret(key: string): Promise<string>;
  setSecret(key: string, value: string): Promise<void>;
  log(tag: string, message: string): void;
  loadVoiceInputMode?(): VoiceInputMode;
  saveVoiceInputMode?(mode: VoiceInputMode): void;
  consumeAuthCallback?(): { token?: string; error?: string };
  isWebRuntime?: boolean;
  supportsPtt?: boolean;
  defaultVoiceInputMode?: VoiceInputMode;
}

export interface OpenSpeakViewState {
  hydrated: boolean;
  config: ModelEnvConfig;
  storedApiKey: string;
  effectiveApiKey: string;
  authUser: AuthUser | null;
  hasCredentials: boolean;
  liveConnected: boolean;
  chat: ChatState;
  connectionState: ConnectionState;
  sessionMode: SessionMode;
  voiceInputMode: VoiceInputMode;
  isMuted: boolean;
  isPttPressed: boolean;
  micLevel: number;
  speakerLevel: number;
  isAssistantSpeaking: boolean;
  sessionNow: number;
  isDesigningScene: boolean;
  isCompressing: boolean;
  isAskingAmbient: boolean;
  isGeneratingBriefing: boolean;
  speakingMessageId: string | null;
  loadingAudioMessageId: string | null;
  errorMessage: string | null;
}

function dedupeStrings(items: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) {
      continue;
    }
    const lower = clean.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    out.push(clean);
    if (out.length >= max) {
      break;
    }
  }
  return out;
}

function applyLocalProfilePatch(
  prev: ChatState,
  patch: LearnerProfilePatch,
  now = Date.now(),
): ChatState {
  const base = prev.profile ?? { ...EMPTY_LEARNER_PROFILE };
  const nextProfile = {
    ...base,
    interests: [...base.interests],
    hobbies: [...base.hobbies],
    goalsByLanguage: { ...base.goalsByLanguage },
    islands: [...base.islands],
  };

  if (typeof patch.displayName === 'string') {
    nextProfile.displayName = patch.displayName.trim().slice(0, 64);
  }
  if (typeof patch.nativeLanguage === 'string' && patch.nativeLanguage.trim()) {
    nextProfile.nativeLanguage = patch.nativeLanguage.trim().slice(0, 48);
  }
  if (typeof patch.occupation === 'string') {
    nextProfile.occupation = patch.occupation.trim().slice(0, 80);
  }
  if (Array.isArray(patch.replaceInterests)) {
    nextProfile.interests = dedupeStrings(patch.replaceInterests, 20);
  } else if (Array.isArray(patch.addInterests)) {
    nextProfile.interests = dedupeStrings([...nextProfile.interests, ...patch.addInterests], 20);
  }
  if (Array.isArray(patch.replaceHobbies)) {
    nextProfile.hobbies = dedupeStrings(patch.replaceHobbies, 15);
  } else if (Array.isArray(patch.addHobbies)) {
    nextProfile.hobbies = dedupeStrings([...nextProfile.hobbies, ...patch.addHobbies], 15);
  }
  if (patch.goalsByLanguage && typeof patch.goalsByLanguage === 'object') {
    for (const [rawLang, goal] of Object.entries(patch.goalsByLanguage)) {
      const key = normalizeLanguageKey(rawLang);
      if (!key) {
        continue;
      }
      const clean = goal.trim();
      if (clean) {
        nextProfile.goalsByLanguage[key] = clean.slice(0, 160);
      } else {
        delete nextProfile.goalsByLanguage[key];
      }
    }
  }
  const langKey = normalizeLanguageKey(patch.languageKey ?? prev.learningLanguage);
  if (langKey && typeof patch.languageGoal === 'string') {
    const clean = patch.languageGoal.trim();
    if (clean) {
      nextProfile.goalsByLanguage[langKey] = clean.slice(0, 160);
    } else {
      delete nextProfile.goalsByLanguage[langKey];
    }
  }
  if (patch.addIsland) {
    const islandLang = normalizeLanguageKey(patch.addIsland.languageKey ?? langKey);
    if (islandLang && patch.addIsland.title.trim()) {
      const id =
        patch.addIsland.id?.trim() || `isl_${now}_${Math.random().toString(36).slice(2, 6)}`;
      const nextIsland: ConversationalIsland = {
        id,
        languageKey: islandLang,
        title: patch.addIsland.title.trim().slice(0, 64),
        topic: (patch.addIsland.topic || patch.addIsland.title).trim().slice(0, 120),
        keyPhrases: dedupeStrings(patch.addIsland.keyPhrases ?? [], 12),
        readiness: patch.addIsland.readiness ?? 'seed',
        createdAt: now,
        lastPracticedAt: null,
      };
      const idx = nextProfile.islands.findIndex(i => i.id === id);
      if (idx >= 0) {
        nextProfile.islands[idx] = nextIsland;
      } else {
        nextProfile.islands = [nextIsland, ...nextProfile.islands].slice(0, 24);
      }
    }
  }
  if (patch.correctionStyle) {
    nextProfile.correctionStyle = patch.correctionStyle;
  }
  nextProfile.updatedAt = now;

  const nextProfMap = { ...(prev.proficiencyByLanguage ?? {}) };
  if (langKey && patch.selfReportedCefr) {
    const existing = nextProfMap[langKey];
    const displayName = prev.learningLanguage || existing?.displayName || langKey;
    if (existing) {
      const mid = cefrToMidpoint(patch.selfReportedCefr);
      nextProfMap[langKey] = {
        ...existing,
        selfReportedCefr: patch.selfReportedCefr,
        ...(existing.assessedUserTurns === 0
          ? {
              cefr: patch.selfReportedCefr,
              numericLevel: mid,
              subSkills: {
                speakingFluency: mid,
                lexicalRange: mid,
                grammarAccuracy: mid,
                listeningComprehension: mid,
                pragmatics: mid,
              },
            }
          : {}),
        updatedAt: now,
      };
    } else {
      nextProfMap[langKey] = createEmptyProficiency(langKey, displayName, {
        initialCefr: patch.selfReportedCefr,
        selfReportedCefr: patch.selfReportedCefr,
        now,
      });
    }
  }

  return {
    ...prev,
    profile: nextProfile,
    proficiencyByLanguage: nextProfMap,
  };
}

function upsertLocalLexicalItems(
  items: LexicalItem[],
  entry: {
    languageKey: string;
    phrase: string;
    translation: string;
    literal?: string;
    contextSentence?: string;
    source: LexicalSource;
  },
  now = Date.now(),
): LexicalItem[] {
  const normalized = normalizePhraseKey(entry.phrase);
  if (!normalized) {
    return items;
  }
  const idx = items.findIndex(
    i =>
      normalizeLanguageKey(i.languageKey) === entry.languageKey &&
      i.normalizedPhrase === normalized,
  );
  if (idx >= 0) {
    const existing = items[idx];
    if (!existing) {
      return items;
    }
    const lapsed = recordPhraseLookupLapse(existing, now);
    const updated: LexicalItem = {
      ...lapsed,
      translation: entry.translation || lapsed.translation,
      literal: entry.literal ?? lapsed.literal,
      contextSentence: entry.contextSentence ?? lapsed.contextSentence,
    };
    return items.map((item, i) => (i === idx ? updated : item));
  }
  const created = createLexicalItem({
    languageKey: entry.languageKey,
    phrase: entry.phrase,
    translation: entry.translation,
    literal: entry.literal,
    contextSentence: entry.contextSentence,
    source: entry.source,
    now,
  });
  return [created, ...items].slice(0, 200);
}

/**
 * Merges a canonical remote `pi-durable` snapshot from the DO with any in-flight
 * client-only streaming delta bubbles so live pushes never flicker active speech.
 */
function mergeRemoteWithStreaming(local: ChatState, remote: ChatState): ChatState {
  const remoteIds = new Set(remote.messages.map(m => m.id));
  const inFlightOnly = local.messages.filter(
    m => (m.status === 'streaming' || m.status === 'transcribing') && !remoteIds.has(m.id),
  );
  if (inFlightOnly.length === 0) {
    return remote;
  }
  return {
    ...remote,
    messages: [...remote.messages, ...inFlightOnly],
  };
}

export class OpenSpeakController {
  private storage: PlatformStorageAdapter;
  private transport: VoiceTransportAdapter | null = null;
  private audio: AudioPlaybackAdapter | null = null;
  private listeners = new Set<() => void>();
  private state: OpenSpeakViewState;

  private liveSub: LiveRpcSubscription | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private autoConnectAttempted = false;
  private silentAutoConnect = false;
  private pendingBriefingCue: ListeningBriefing | null = null;
  private pendingWelcomeCue: { language: string; cefr: CefrLevel } | null = null;
  private activeResponseInFlight = false;
  private activeResponseHasSpeech = false;
  private deferredToolResponseMode: 'none' | 'silent' | 'announce' = 'none';
  private handledToolCallIds = new Set<string>();

  private mappingInFlight = new Set<string>();
  private translatingInFlight = new Set<string>();
  private syncedMsgDigest = new Map<string, string>();
  private lastMetaDigest = '';
  private ttsAudioCache = new Map<string, { buffer: ArrayBuffer; contentType: string }>();

  constructor(storage: PlatformStorageAdapter) {
    this.storage = storage;
    const initialVoiceMode =
      storage.loadVoiceInputMode?.() ?? storage.defaultVoiceInputMode ?? 'ptt';
    this.state = {
      hydrated: false,
      config: DEFAULT_ENV,
      storedApiKey: '',
      effectiveApiKey: DEFAULT_ENV.apiKey,
      authUser: null,
      hasCredentials: Boolean(DEFAULT_ENV.apiKey),
      liveConnected: false,
      chat: EMPTY_CHAT_STATE,
      connectionState: 'disconnected',
      sessionMode: 'idle',
      voiceInputMode: initialVoiceMode,
      isMuted: false,
      isPttPressed: false,
      micLevel: 0,
      speakerLevel: 0,
      isAssistantSpeaking: false,
      sessionNow: Date.now(),
      isDesigningScene: false,
      isCompressing: false,
      isAskingAmbient: false,
      isGeneratingBriefing: false,
      speakingMessageId: null,
      loadingAudioMessageId: null,
      errorMessage: null,
    };
  }

  attachAdapters(transport: VoiceTransportAdapter, audio?: AudioPlaybackAdapter): void {
    this.transport = transport;
    this.audio = audio ?? null;
  }

  getSnapshot = (): OpenSpeakViewState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(patch: Partial<OpenSpeakViewState>): void {
    const nextConfig = patch.config ?? this.state.config;
    const nextStoredKey = patch.storedApiKey ?? this.state.storedApiKey;
    const nextAuthUser = patch.authUser !== undefined ? patch.authUser : this.state.authUser;
    const effectiveApiKey = nextStoredKey.trim() || nextConfig.apiKey;
    const hasCredentials = Boolean(
      effectiveApiKey.trim().length > 0 || (nextConfig.tokenServerUrl && nextAuthUser),
    );
    this.state = {
      ...this.state,
      ...patch,
      effectiveApiKey,
      hasCredentials,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private setChat(updater: (prev: ChatState) => ChatState): void {
    const nextChat = updater(this.state.chat);
    this.emit({ chat: nextChat });
    this.scheduleRemoteSync(nextChat);
  }

  buildPedagogyContext(
    chatOverride?: ChatState,
    languageOverride?: string | null,
    now = Date.now(),
  ): PedagogyContext {
    const chat = chatOverride ?? this.state.chat;
    const langKey = normalizeLanguageKey(languageOverride ?? chat.learningLanguage);
    const proficiency =
      (langKey ? chat.proficiencyByLanguage?.[langKey] : null) ?? getActiveProficiency(chat);
    const dueLexicalItems = langKey
      ? selectDueLexicalItems(chat.lexicalItems ?? [], langKey, now, 3)
      : [];
    const activeBriefing =
      chat.activeBriefing &&
      (!langKey || normalizeLanguageKey(chat.activeBriefing.languageKey) === langKey)
        ? chat.activeBriefing
        : null;
    const sessionGap = detectSessionGap(chat.messages, now, this.state.config.freshSessionGapMs);
    return {
      profile: chat.profile ?? EMPTY_LEARNER_PROFILE,
      proficiency: proficiency ?? null,
      dueLexicalItems,
      activeBriefing,
      sessionGap,
    };
  }

  // ---- Lifecycle & Live Cap'n Web WebSocket Subscription ----

  async boot(): Promise<void> {
    const [rawEnv, loadedKey, storedAuthToken] = await Promise.all([
      this.storage.getEnv(),
      this.storage.getSecret(API_KEY_SECRET),
      this.storage.getSecret(AUTH_TOKEN_SECRET),
    ]);
    if (this.disposed) {
      return;
    }

    const callback = this.storage.consumeAuthCallback?.() ?? {};
    let loadedAuthToken = storedAuthToken;
    if (callback.token) {
      loadedAuthToken = callback.token;
      void this.storage.setSecret(AUTH_TOKEN_SECRET, callback.token);
    }

    const nextConfig = createModelEnvConfig(rawEnv);
    let verifiedUser: AuthUser | null = null;
    if (nextConfig.tokenServerUrl && loadedAuthToken) {
      setServerAuthToken(loadedAuthToken);
      verifiedUser = await fetchCurrentUser(nextConfig, loadedAuthToken);
      if (!verifiedUser) {
        setServerAuthToken('');
        void this.storage.setSecret(AUTH_TOKEN_SECRET, '');
      }
    }
    if (this.disposed) {
      return;
    }

    this.emit({
      config: nextConfig,
      storedApiKey: loadedKey,
      authUser: verifiedUser,
      errorMessage: callback.error ?? null,
    });

    if (nextConfig.tokenServerUrl && verifiedUser) {
      await this.connectLiveSubscription();
    }

    if (this.disposed) {
      return;
    }
    this.emit({ hydrated: true });
    this.storage.log(
      'APP',
      `Hydrated (DO-only): auth=${verifiedUser?.email ?? 'signed-out'} msgs=${this.state.chat.messages.length} lang=${this.state.chat.learningLanguage ?? 'unset'}`,
    );
    this.maybeAutoConnectVoice();
  }

  private async connectLiveSubscription(): Promise<void> {
    this.closeLiveSubscription();
    const { config, effectiveApiKey, authUser } = this.state;
    const token = getServerAuthToken();
    if (!config.tokenServerUrl || !authUser || !token || this.disposed) {
      return;
    }

    try {
      const { initialState, subscription } = await openLiveStateSubscription(
        config,
        token,
        effectiveApiKey,
        payload => {
          const remote = hydrateRemoteStatePayload(payload);
          const { ambient } = ensureFreshAmbientContext(remote.ambient, this.state.config.ambientResetMs);
          this.indexSyncedRemote({ ...remote, ambient });
          const merged = mergeRemoteWithStreaming(this.state.chat, { ...remote, ambient });
          this.emit({ chat: merged, liveConnected: true });
        },
        () => {
          this.emit({ liveConnected: false });
          this.scheduleReconnectLive();
        },
      );
      if (this.disposed) {
        subscription.close();
        return;
      }
      this.liveSub = subscription;
      const remote = hydrateRemoteStatePayload(initialState);
      const { ambient } = ensureFreshAmbientContext(remote.ambient, config.ambientResetMs);
      this.indexSyncedRemote({ ...remote, ambient });
      this.emit({
        chat: mergeRemoteWithStreaming(this.state.chat, { ...remote, ambient }),
        liveConnected: true,
      });
    } catch (err) {
      this.storage.log('RPC:WARN', `Live WS subscribe fallback to HTTP batch: ${String(err)}`);
      const fallback = await fetchStateFromDO(config, effectiveApiKey);
      if (fallback && !this.disposed) {
        const { ambient } = ensureFreshAmbientContext(fallback.ambient, config.ambientResetMs);
        this.indexSyncedRemote({ ...fallback, ambient });
        this.emit({ chat: mergeRemoteWithStreaming(this.state.chat, { ...fallback, ambient }) });
      }
      this.scheduleReconnectLive();
    }
  }

  private scheduleReconnectLive(): void {
    if (this.disposed || this.reconnectTimer || !this.state.authUser) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && this.state.authUser) {
        void this.connectLiveSubscription();
      }
    }, 3_500);
  }

  private closeLiveSubscription(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.liveSub) {
      this.liveSub.close();
      this.liveSub = null;
    }
    if (this.state.liveConnected) {
      this.emit({ liveConnected: false });
    }
  }

  private indexSyncedRemote(remote: ChatState): void {
    for (const m of remote.messages) {
      if (m.status === 'final') {
        this.syncedMsgDigest.set(
          m.id,
          `${m.text}|${m.phrases?.length ?? 0}|${m.fullTranslation ?? ''}`,
        );
      }
    }
    this.lastMetaDigest = JSON.stringify({
      learningLanguage: remote.learningLanguage,
      activeVoice: remote.activeVoice,
      sceneId: remote.scene?.id ?? null,
      sceneStates: remote.scene?.items.map(i => `${i.id}:${i.state}`).join(',') ?? '',
      compressionCount: remote.memory.compressionCount,
      compressedUpToIndex: remote.memory.compressedUpToIndex,
    });
  }

  private scheduleRemoteSync(chat: ChatState): void {
    const { config, authUser, effectiveApiKey, hydrated } = this.state;
    if (!hydrated || !config.tokenServerUrl || !authUser) {
      return;
    }

    for (const msg of chat.messages) {
      if (msg.status !== 'final' || !msg.text.trim()) {
        continue;
      }
      const digest = `${msg.text}|${msg.phrases?.length ?? 0}|${msg.fullTranslation ?? ''}`;
      if (this.syncedMsgDigest.get(msg.id) === digest) {
        continue;
      }
      this.syncedMsgDigest.set(msg.id, digest);
      void syncMessageToDO(config, msg, effectiveApiKey, chat.learningLanguage);
    }

    const metaDigest = JSON.stringify({
      learningLanguage: chat.learningLanguage,
      activeVoice: chat.activeVoice,
      sceneId: chat.scene?.id ?? null,
      sceneStates: chat.scene?.items.map(i => `${i.id}:${i.state}`).join(',') ?? '',
      compressionCount: chat.memory.compressionCount,
      compressedUpToIndex: chat.memory.compressedUpToIndex,
    });
    if (metaDigest !== this.lastMetaDigest) {
      this.lastMetaDigest = metaDigest;
      void syncMetaToDO(
        config,
        {
          learningLanguage: chat.learningLanguage,
          activeVoice: chat.activeVoice,
          activeScene: chat.scene,
          memory: chat.memory,
        },
        effectiveApiKey,
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    this.closeLiveSubscription();
    this.transport?.disconnect();
    this.transport?.stopAmbient?.();
    this.audio?.stop();
    this.listeners.clear();
  }

  // ---- Auth & Credentials ----

  async handleSignedIn(token: string, user: AuthUser): Promise<void> {
    setServerAuthToken(token);
    void this.storage.setSecret(AUTH_TOKEN_SECRET, token);
    this.emit({ authUser: user, errorMessage: null });
    this.storage.log('AUTH', `Signed in as ${user.email} (${user.role})`);
    await this.connectLiveSubscription();
    this.maybeAutoConnectVoice();
  }

  handleSignOut(): void {
    this.closeLiveSubscription();
    this.transport?.disconnect();
    this.transport?.stopAmbient?.();
    setServerAuthToken('');
    void this.storage.setSecret(AUTH_TOKEN_SECRET, '');
    this.syncedMsgDigest.clear();
    this.lastMetaDigest = '';
    this.autoConnectAttempted = false;
    this.emit({
      authUser: null,
      chat: EMPTY_CHAT_STATE,
      connectionState: 'disconnected',
      sessionMode: 'idle',
      isPttPressed: false,
    });
    this.storage.log('AUTH', 'Signed out');
  }

  saveApiKey(nextKey: string): void {
    const trimmed = nextKey.trim();
    this.emit({ storedApiKey: trimmed });
    void this.storage.setSecret(API_KEY_SECRET, trimmed);
  }

  dismissError(): void {
    this.emit({ errorMessage: null });
  }

  // ---- Onboarding ----

  async completeOnboarding(language: string, cefr: CefrLevel): Promise<void> {
    const cleanLang = language.trim();
    if (!cleanLang) {
      return;
    }
    const now = Date.now();
    const langKey = normalizeLanguageKey(cleanLang) ?? cleanLang.toLowerCase();
    const { config, effectiveApiKey, authUser } = this.state;
    const resolvedVoice = resolveVoiceForLanguage(cleanLang, config);
    const seededProficiency = createEmptyProficiency(langKey, cleanLang, {
      initialCefr: cefr,
      selfReportedCefr: cefr,
      now,
    });

    const nextChat: ChatState = {
      ...this.state.chat,
      learningLanguage: cleanLang,
      activeVoice: resolvedVoice,
      proficiencyByLanguage: {
        ...(this.state.chat.proficiencyByLanguage ?? {}),
        [langKey]: seededProficiency,
      },
    };
    this.emit({ chat: nextChat });

    if (config.tokenServerUrl && authUser) {
      void completeOnboardingOnDO(
        config,
        { language: cleanLang, cefr, activeVoice: resolvedVoice },
        effectiveApiKey,
      );
    }

    // Connect immediately inside the user's Start tap gesture (unlocks Safari/iOS mic & audio)
    this.autoConnectAttempted = true;
    this.silentAutoConnect = false;
    this.pendingWelcomeCue = { language: cleanLang, cefr };
    await this.connectVoice();
  }

  // ---- Voice Session & PTT / VAD Controls ----

  private maybeAutoConnectVoice(): void {
    const { hydrated, hasCredentials, chat, sessionMode } = this.state;
    if (!hydrated || !hasCredentials || !chat.learningLanguage || sessionMode === 'ambient') {
      return;
    }
    if (this.autoConnectAttempted) {
      return;
    }
    this.autoConnectAttempted = true;
    this.silentAutoConnect = Boolean(this.storage.isWebRuntime);
    void this.connectVoice();
  }

  async connectVoice(): Promise<void> {
    this.emit({ errorMessage: null });
    if (!this.state.hasCredentials || !this.transport) {
      return;
    }
    if (this.state.sessionMode === 'ambient') {
      this.transport.stopAmbient?.();
    }
    if (this.state.connectionState === 'connected' || this.state.connectionState === 'connecting') {
      return;
    }

    const now = Date.now();
    this.emit({
      sessionNow: now,
      sessionMode: 'talk',
      isMuted: false,
      isPttPressed: false,
    });

    const snapshot = this.state.chat;
    const { config, effectiveApiKey } = this.state;
    const pedCtx = this.buildPedagogyContext(snapshot, undefined, now);
    const recent = getRecentMessagesForHydration(snapshot, config, now);

    const resolvedVoice = await this.transport.connect(config, effectiveApiKey, {
      learningLanguage: snapshot.learningLanguage,
      memory: snapshot.memory,
      scene: snapshot.scene,
      recentMessages: recent,
      voiceOverride: snapshot.activeVoice,
      pedagogy: pedCtx,
      voiceInputMode: this.state.voiceInputMode,
    });

    if (resolvedVoice && resolvedVoice !== this.state.chat.activeVoice) {
      this.setChat(prev => ({ ...prev, activeVoice: resolvedVoice }));
    }
  }

  disconnectVoice(): void {
    this.transport?.disconnect();
    this.emit({ sessionMode: 'idle', isMuted: false, isPttPressed: false });
  }

  async toggleTalk(): Promise<void> {
    if (this.state.connectionState === 'connected' || this.state.connectionState === 'connecting') {
      this.disconnectVoice();
      return;
    }
    this.silentAutoConnect = false;
    await this.connectVoice();
  }

  toggleMute(): void {
    const next = !this.state.isMuted;
    this.emit({ isMuted: next });
    this.transport?.setMuted(next);
  }

  setVoiceInputMode(mode: VoiceInputMode): void {
    this.emit({ voiceInputMode: mode, isPttPressed: false });
    this.storage.saveVoiceInputMode?.(mode);
    this.transport?.setVoiceInputMode?.(mode);
  }

  startPtt(): boolean {
    if (!this.state.hasCredentials) {
      return false;
    }
    this.silentAutoConnect = false;
    if (this.state.sessionMode === 'ambient') {
      this.transport?.stopAmbient?.();
    }
    if (this.state.connectionState !== 'connected') {
      if (this.state.connectionState !== 'connecting') {
        void this.connectVoice();
      }
      return true;
    }
    if (this.state.isPttPressed) {
      return true;
    }
    this.emit({ isPttPressed: true });
    this.transport?.beginPttTurn?.();
    return true;
  }

  stopPtt(): void {
    if (!this.state.isPttPressed) {
      return;
    }
    this.emit({ isPttPressed: false });
    this.transport?.endPttTurn?.();
  }

  refreshSessionClock(): void {
    const now = Date.now();
    this.emit({ sessionNow: now });
    const gap = detectSessionGap(this.state.chat.messages, now, this.state.config.freshSessionGapMs);
    if (gap.isFreshSession && this.state.connectionState === 'connected') {
      this.transport?.updateInstructions(
        this.state.chat.learningLanguage,
        this.state.chat.memory,
        this.state.chat.scene,
        this.buildPedagogyContext(this.state.chat, undefined, now),
      );
    }
  }

  // ---- Voice Transport Event Handlers ----

  handleConnectionStateChange(nextState: ConnectionState): void {
    this.emit({ connectionState: nextState });
    if (nextState === 'connected') {
      this.silentAutoConnect = false;
      if (this.pendingWelcomeCue) {
        const cue = this.pendingWelcomeCue;
        this.pendingWelcomeCue = null;
        setTimeout(() => {
          this.transport?.sendWelcomeGreetingCue?.(cue.language, cue.cefr);
        }, 180);
      } else if (this.pendingBriefingCue) {
        const queued = this.pendingBriefingCue;
        this.pendingBriefingCue = null;
        setTimeout(() => {
          this.transport?.sendBriefingDiscussionCue(queued);
        }, 150);
      }
    } else if (nextState === 'disconnected' || nextState === 'error') {
      this.pendingBriefingCue = null;
      this.pendingWelcomeCue = null;
      this.activeResponseInFlight = false;
      this.activeResponseHasSpeech = false;
      this.deferredToolResponseMode = 'none';
      this.handledToolCallIds.clear();
      if (this.state.sessionMode === 'talk') {
        this.emit({ sessionMode: 'idle', isPttPressed: false });
      }
    }
  }

  handleLevels(mic: number, speaker: number, speaking: boolean): void {
    this.emit({ micLevel: mic, speakerLevel: speaker, isAssistantSpeaking: speaking });
  }

  handleTransportError(message: string): void {
    if (this.silentAutoConnect) {
      this.silentAutoConnect = false;
      this.storage.log('WEBRTC:SILENT_AUTOCONNECT', message);
      return;
    }
    this.emit({ errorMessage: message });
  }

  private finishToolCall(
    callId: string,
    output: Record<string, unknown>,
    mode: 'silent' | 'announce',
  ): void {
    const transport = this.transport;
    if (!transport) {
      return;
    }
    // Always submit tool output without immediately triggering a colliding response.create.
    transport.sendToolOutput(callId, output, false);

    if (this.activeResponseInFlight) {
      // Wait for response.done before deciding whether a follow-up response is needed.
      if (mode === 'announce') {
        this.deferredToolResponseMode = 'announce';
      } else if (this.deferredToolResponseMode === 'none') {
        this.deferredToolResponseMode = 'silent';
      }
      return;
    }

    // Response already finished (e.g. async tool or tool-only turn).
    if (mode === 'announce' || !this.activeResponseHasSpeech) {
      transport.requestResponse?.();
    }
  }

  handleServerEvent(event: RealtimeServerEvent): void {
    if (event.type === 'response.created') {
      this.activeResponseInFlight = true;
      this.activeResponseHasSpeech = false;
      this.deferredToolResponseMode = 'none';
    } else if (
      event.type === 'response.output_audio.delta' ||
      event.type === 'response.audio.delta' ||
      event.type === 'response.output_audio_transcript.delta' ||
      event.type === 'response.audio_transcript.delta' ||
      event.type === 'response.output_audio_transcript.done' ||
      event.type === 'response.audio_transcript.done' ||
      event.type === 'response.output_text.delta' ||
      event.type === 'response.text.delta' ||
      event.type === 'response.output_text.done' ||
      event.type === 'response.text.done'
    ) {
      this.activeResponseHasSpeech = true;
    } else if (event.type === 'response.done') {
      this.activeResponseInFlight = false;
      const pendingMode = this.deferredToolResponseMode;
      this.deferredToolResponseMode = 'none';
      if (
        pendingMode === 'announce' ||
        (pendingMode === 'silent' && !this.activeResponseHasSpeech)
      ) {
        this.transport?.requestResponse?.();
      }
    }

    let newlyFinalized: ChatMessage[] = [];
    this.setChat(prev => {
      const prevById = new Map(prev.messages.map(m => [m.id, m]));
      const nextMessages = applyRealtimeEventToMessages(prev.messages, event);
      for (const m of nextMessages) {
        const before = prevById.get(m.id);
        if (m.status === 'final' && m.text.trim().length > 0 && before?.status !== 'final') {
          newlyFinalized.push(m);
        }
      }
      return { ...prev, messages: nextMessages };
    });

    for (const msg of newlyFinalized) {
      this.requestPhraseMap(msg);
      if (msg.role === 'user') {
        this.triggerContextualTranslation(msg);
      }
    }
  }

  handleToolCall(toolCall: RealtimeToolCall): void {
    const transport = this.transport;
    if (!transport) {
      return;
    }
    if (this.handledToolCallIds.has(toolCall.callId)) {
      return;
    }
    this.handledToolCallIds.add(toolCall.callId);
    const { config, effectiveApiKey } = this.state;

    if (toolCall.name === 'set_learning_language') {
      const lang = toolCall.args.language.trim();
      const voice = resolveVoiceForLanguage(lang, config);
      const nextChat: ChatState = {
        ...this.state.chat,
        learningLanguage: lang,
        activeVoice: voice,
      };
      this.setChat(() => nextChat);
      transport.updateInstructions(
        lang,
        nextChat.memory,
        nextChat.scene,
        this.buildPedagogyContext(nextChat, lang),
      );
      this.finishToolCall(
        toolCall.callId,
        {
          status: 'ok',
          language: lang,
          activeVoice: voice,
        },
        'silent',
      );
      return;
    }

    if (toolCall.name === 'interact_scene_item') {
      const nextItemState =
        toolCall.args.action === 'mark_learned' ? ('learned' as const) : ('highlighted' as const);
      this.setChat(prev => {
        if (!prev.scene) {
          return prev;
        }
        return {
          ...prev,
          scene: {
            ...prev.scene,
            items: prev.scene.items.map(it =>
              it.id === toolCall.args.itemId
                ? {
                    ...it,
                    state: nextItemState,
                    ...(toolCall.args.animation ? { animation: toolCall.args.animation } : {}),
                  }
                : it,
            ),
          },
        };
      });
      this.finishToolCall(toolCall.callId, { status: 'ok', state: nextItemState }, 'silent');
      return;
    }

    if (toolCall.name === 'create_learning_scene') {
      const lang = toolCall.args.language || this.state.chat.learningLanguage || 'Spanish';
      this.emit({ isDesigningScene: true, errorMessage: null });
      void (async () => {
        try {
          const scene = await designLearningScene(
            {
              topic: toolCall.args.topic,
              language: lang,
              focusWords: toolCall.args.focusWords,
              settingHint: toolCall.args.settingHint,
            },
            config,
            effectiveApiKey,
          );
          const nextChat: ChatState = { ...this.state.chat, learningLanguage: lang, scene };
          this.setChat(() => nextChat);
          transport.updateInstructions(
            lang,
            nextChat.memory,
            scene,
            this.buildPedagogyContext(nextChat, lang),
          );
          this.finishToolCall(
            toolCall.callId,
            {
              status: 'rendered',
              title: scene.title,
              items: scene.items.map(i => ({
                id: i.id,
                word: i.targetWord,
                translation: i.translation,
              })),
            },
            'announce',
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to design scene.';
          this.emit({ errorMessage: msg });
          this.finishToolCall(toolCall.callId, { status: 'error', message: msg }, 'announce');
        } finally {
          this.emit({ isDesigningScene: false });
        }
      })();
      return;
    }

    if (toolCall.name === 'ask_ambient_context') {
      void (async () => {
        try {
          const answer = await askAmbientSubagent(
            toolCall.args.question,
            this.state.chat.ambient,
            this.state.chat.learningLanguage,
            config,
            effectiveApiKey,
          );
          this.finishToolCall(toolCall.callId, { status: 'ok', answer }, 'announce');
        } catch (err) {
          this.finishToolCall(
            toolCall.callId,
            {
              status: 'error',
              message: err instanceof Error ? err.message : 'Ambient query failed.',
            },
            'announce',
          );
        }
      })();
      return;
    }

    if (toolCall.name === 'update_learner_profile') {
      const patch: LearnerProfilePatch = {
        displayName: toolCall.args.displayName,
        occupation: toolCall.args.occupation,
        addInterests: toolCall.args.addInterests,
        addHobbies: toolCall.args.addHobbies,
        languageKey: this.state.chat.learningLanguage ?? undefined,
        languageGoal: toolCall.args.languageGoal,
        addIsland: toolCall.args.addIsland,
        correctionStyle: toolCall.args.correctionStyle,
      };
      void this.saveProfile(patch);
      this.finishToolCall(toolCall.callId, { status: 'saved' }, 'silent');
      return;
    }

    if (toolCall.name === 'generate_listening_briefing') {
      const targetLanguage =
        toolCall.args.language || this.state.chat.learningLanguage || undefined;
      this.emit({ isGeneratingBriefing: true, errorMessage: null });
      void (async () => {
        try {
          const briefing = await generateBriefingOnDO(
            config,
            {
              language: targetLanguage,
              topic: toolCall.args.topic,
              seriesTag: toolCall.args.seriesTag,
              islandId: toolCall.args.islandId,
            },
            effectiveApiKey,
          );
          const nextChat: ChatState = { ...this.state.chat, activeBriefing: briefing };
          this.emit({ chat: nextChat });
          if (this.state.connectionState === 'connected') {
            transport.updateInstructions(
              nextChat.learningLanguage,
              nextChat.memory,
              nextChat.scene,
              this.buildPedagogyContext(nextChat),
            );
          }
          this.finishToolCall(
            toolCall.callId,
            {
              status: 'created',
              title: briefing.title,
              topic: briefing.topic,
              comprehensionPrompt: briefing.comprehensionPrompt,
            },
            'announce',
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to generate listening story.';
          this.emit({ errorMessage: msg });
          this.finishToolCall(toolCall.callId, { status: 'error', message: msg }, 'announce');
        } finally {
          this.emit({ isGeneratingBriefing: false });
        }
      })();
    }
  }

  // ---- Phrase Mapping, Contextual Translation & Speak Aloud ----

  requestPhraseMap(message: ChatMessage): void {
    const { config, effectiveApiKey } = this.state;
    if (!message.text.trim() || message.phrases || this.mappingInFlight.has(message.id)) {
      return;
    }
    if (!effectiveApiKey && !config.tokenServerUrl) {
      return;
    }
    this.mappingInFlight.add(message.id);
    void (async () => {
      try {
        const mapped = await mapMessagePhrases(
          message.text,
          this.state.chat.learningLanguage,
          config,
          effectiveApiKey,
          message.id,
        );
        if (mapped.phrases.length > 0) {
          this.setChat(prev => ({
            ...prev,
            messages: prev.messages.map(m =>
              m.id === message.id
                ? { ...m, phrases: mapped.phrases, fullTranslation: mapped.fullTranslation }
                : m,
            ),
          }));
        }
      } catch (err) {
        this.storage.log('PHRASE:WARN', String(err));
      } finally {
        this.mappingInFlight.delete(message.id);
      }
    })();
  }

  private triggerContextualTranslation(message: ChatMessage): void {
    const { config, effectiveApiKey, authUser } = this.state;
    const lang = this.state.chat.learningLanguage;
    const trimmed = message.text.trim();
    if (
      message.role !== 'user' ||
      message.status !== 'final' ||
      !trimmed ||
      trimmed.startsWith('[Scene ') ||
      trimmed.startsWith('[Tapped scene ') ||
      trimmed.startsWith('[Briefing ') ||
      trimmed.startsWith('[Onboarding ') ||
      !lang ||
      message.contextualTranslation ||
      !config.tokenServerUrl ||
      !authUser ||
      this.translatingInFlight.has(message.id)
    ) {
      return;
    }
    this.translatingInFlight.add(message.id);
    void (async () => {
      try {
        const result = await translateUserTurnOnDO(
          config,
          { messageId: message.id, text: message.text, language: lang },
          effectiveApiKey,
        );
        if (result) {
          this.emit({
            chat: {
              ...this.state.chat,
              messages: this.state.chat.messages.map(m =>
                m.id === message.id ? { ...m, contextualTranslation: result } : m,
              ),
            },
          });
        }
      } catch (err) {
        this.storage.log('TRANSLATE:WARN', String(err));
      } finally {
        this.translatingInFlight.delete(message.id);
      }
    })();
  }

  async speakText(messageId: string, text: string, language: string): Promise<void> {
    const clean = text.trim();
    if (!clean || !this.audio) {
      return;
    }
    if (this.state.speakingMessageId === messageId) {
      this.audio.stop();
      this.emit({ speakingMessageId: null });
      return;
    }
    this.audio.stop();
    this.emit({ speakingMessageId: null });

    const { config, effectiveApiKey, chat } = this.state;
    const resolvedLang = language || chat.learningLanguage || 'English';
    const activeCefr = getActiveProficiency(chat)?.cefr;
    const cacheKey = `${resolvedLang.toLowerCase()}|${activeCefr ?? ''}|${clean}`;

    try {
      let cached = this.ttsAudioCache.get(cacheKey);
      if (!cached) {
        this.emit({ loadingAudioMessageId: messageId });
        const synthesized = await synthesizeSpeechOnDO(
          config,
          { text: clean, language: resolvedLang, cefr: activeCefr },
          effectiveApiKey,
        );
        cached = { buffer: synthesized.buffer, contentType: synthesized.contentType };
        this.ttsAudioCache.set(cacheKey, cached);
      }
      this.emit({ loadingAudioMessageId: null, speakingMessageId: messageId });
      await this.audio.play(
        cacheKey,
        cached.buffer,
        cached.contentType,
        () => {
          if (this.state.speakingMessageId === messageId) {
            this.emit({ speakingMessageId: null });
          }
        },
        () => {
          if (this.state.speakingMessageId === messageId) {
            this.emit({ speakingMessageId: null });
          }
        },
      );
    } catch (err) {
      this.emit({
        loadingAudioMessageId: null,
        speakingMessageId: null,
        errorMessage: err instanceof Error ? err.message : 'Could not play audio.',
      });
    }
  }

  // ---- Stealth SRS, Scenes, Briefings, Ambient, Profile & Compaction ----

  captureLexicalEntry(entry: {
    phrase: string;
    translation: string;
    literal?: string;
    contextSentence?: string;
    source: LexicalSource;
    languageOverride?: string | null;
  }): void {
    const { config, effectiveApiKey, authUser, chat } = this.state;
    const langKey = normalizeLanguageKey(entry.languageOverride ?? chat.learningLanguage);
    if (!langKey || !entry.phrase.trim() || !entry.translation.trim()) {
      return;
    }
    const now = Date.now();
    const nextItems = upsertLocalLexicalItems(
      chat.lexicalItems ?? [],
      { ...entry, languageKey: langKey },
      now,
    );
    const updatedChat: ChatState = { ...chat, lexicalItems: nextItems };
    this.emit({ chat: updatedChat });

    if (this.state.connectionState === 'connected') {
      this.transport?.updateInstructions(
        updatedChat.learningLanguage,
        updatedChat.memory,
        updatedChat.scene,
        this.buildPedagogyContext(updatedChat),
      );
    }

    if (config.tokenServerUrl && authUser) {
      void captureLexicalItemOnDO(
        config,
        {
          languageKey: langKey,
          phrase: entry.phrase,
          translation: entry.translation,
          literal: entry.literal,
          contextSentence: entry.contextSentence,
          source: entry.source,
        },
        effectiveApiKey,
      );
    }
  }

  capturePhraseFromChat(message: ChatMessage, segment: PhraseSegment): void {
    const capturable = extractCapturablePhrase(
      segment,
      message.text,
      this.state.chat.learningLanguage,
    );
    if (!capturable) {
      return;
    }
    this.captureLexicalEntry({ ...capturable, source: 'phrase_hold' });
  }

  capturePhraseFromBriefing(segment: BriefingSegment | string, phrase: PhraseSegment): void {
    const contextText = typeof segment === 'string' ? segment : segment.text;
    const capturable = extractCapturablePhrase(
      phrase,
      contextText,
      this.state.chat.learningLanguage,
    );
    if (!capturable) {
      return;
    }
    this.captureLexicalEntry({ ...capturable, source: 'briefing_hold' });
  }

  selectSceneItem(item: SceneItem): void {
    const lang = this.state.chat.learningLanguage || this.state.chat.scene?.language || 'Spanish';
    this.captureLexicalEntry({
      phrase: item.targetWord,
      translation: item.translation,
      literal: item.phonetic || undefined,
      contextSentence: item.examplePhrase || undefined,
      source: 'scene_item',
      languageOverride: lang,
    });
    if (this.state.connectionState === 'connected') {
      this.transport?.sendSceneItemTapCue(item, lang);
    }
  }

  async generateBriefing(): Promise<void> {
    const { config, effectiveApiKey, authUser, chat, isGeneratingBriefing } = this.state;
    if (!config.tokenServerUrl || !authUser || isGeneratingBriefing) {
      return;
    }
    if (!chat.learningLanguage) {
      this.emit({ errorMessage: 'Choose a language first before creating a story.' });
      return;
    }
    this.emit({ isGeneratingBriefing: true, errorMessage: null });
    try {
      const briefing = await generateBriefingOnDO(
        config,
        { language: chat.learningLanguage },
        effectiveApiKey,
      );
      const nextChat: ChatState = { ...this.state.chat, activeBriefing: briefing };
      this.emit({ chat: nextChat });
      if (this.state.connectionState === 'connected') {
        this.transport?.updateInstructions(
          nextChat.learningLanguage,
          nextChat.memory,
          nextChat.scene,
          this.buildPedagogyContext(nextChat),
        );
      }
    } catch (err) {
      this.emit({
        errorMessage: err instanceof Error ? err.message : 'Failed to generate listening story.',
      });
    } finally {
      this.emit({ isGeneratingBriefing: false });
    }
  }

  markBriefingListened(briefingId: string): void {
    const now = Date.now();
    this.emit({
      chat: {
        ...this.state.chat,
        activeBriefing:
          this.state.chat.activeBriefing?.id === briefingId
            ? { ...this.state.chat.activeBriefing, listenedAt: now }
            : this.state.chat.activeBriefing,
      },
    });
    if (this.state.config.tokenServerUrl && this.state.authUser) {
      void markBriefingListenedOnDO(this.state.config, briefingId, this.state.effectiveApiKey);
    }
  }

  async discussBriefing(briefing: ListeningBriefing): Promise<void> {
    if (this.state.connectionState === 'connected') {
      this.transport?.sendBriefingDiscussionCue(briefing);
      return;
    }
    this.pendingBriefingCue = briefing;
    this.silentAutoConnect = false;
    await this.connectVoice();
  }

  async toggleAmbient(): Promise<void> {
    if (!this.transport?.startAmbient || !this.transport?.stopAmbient) {
      return;
    }
    if (this.state.sessionMode === 'ambient') {
      this.transport.stopAmbient();
      this.emit({ sessionMode: 'idle', micLevel: 0 });
      return;
    }
    if (this.state.connectionState === 'connected' || this.state.connectionState === 'connecting') {
      this.transport.disconnect();
    }
    this.emit({ errorMessage: null });
    const started = await this.transport.startAmbient(
      this.state.config,
      this.state.effectiveApiKey,
    );
    if (started) {
      this.emit({ sessionMode: 'ambient' });
    }
  }

  handleAmbientTranscript(text: string): void {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    const now = Date.now();
    const { config, effectiveApiKey } = this.state;
    const { ambient, utterance } = appendAmbientUtterance(
      this.state.chat.ambient,
      clean,
      config.ambientResetMs,
      now,
    );
    const msg: ChatMessage = {
      id: utterance.id,
      role: 'ambient',
      text: clean,
      createdAt: now,
      status: 'final',
    };
    this.emit({
      chat: {
        ...this.state.chat,
        ambient,
        messages: [...this.state.chat.messages, msg],
      },
    });
    if (config.tokenServerUrl) {
      void syncAmbientUtteranceToDO(config, utterance, effectiveApiKey);
    }
  }

  async askAmbient(question: string): Promise<void> {
    const q = question.trim();
    if (!q || this.state.isAskingAmbient) {
      return;
    }
    this.emit({ isAskingAmbient: true, errorMessage: null });
    const now = Date.now();
    const userMsg: ChatMessage = {
      id: `amb-q-${now}`,
      role: 'user',
      text: q,
      createdAt: now,
      status: 'final',
    };
    this.setChat(prev => ({ ...prev, messages: [...prev.messages, userMsg] }));

    try {
      const answer = await askAmbientSubagent(
        q,
        this.state.chat.ambient,
        this.state.chat.learningLanguage,
        this.state.config,
        this.state.effectiveApiKey,
      );
      const replyMsg: ChatMessage = {
        id: `amb-a-${Date.now()}`,
        role: 'assistant',
        text: answer,
        createdAt: Date.now(),
        status: 'final',
      };
      this.setChat(prev => ({ ...prev, messages: [...prev.messages, replyMsg] }));
      this.requestPhraseMap(replyMsg);
    } catch (err) {
      this.emit({
        errorMessage: err instanceof Error ? err.message : 'Ambient question failed.',
      });
    } finally {
      this.emit({ isAskingAmbient: false });
    }
  }

  async saveProfile(patch: LearnerProfilePatch): Promise<void> {
    const now = Date.now();
    const mergedLocal = applyLocalProfilePatch(this.state.chat, patch, now);
    this.emit({ chat: mergedLocal });

    if (this.state.connectionState === 'connected') {
      this.transport?.updateInstructions(
        mergedLocal.learningLanguage,
        mergedLocal.memory,
        mergedLocal.scene,
        this.buildPedagogyContext(mergedLocal),
      );
    }

    const { config, authUser, effectiveApiKey } = this.state;
    if (config.tokenServerUrl && authUser) {
      const remote = await patchLearnerProfileOnDO(config, patch, effectiveApiKey);
      if (remote) {
        const mergedRemote: ChatState = {
          ...this.state.chat,
          profile: remote.profile,
          proficiencyByLanguage:
            remote.proficiencyByLanguage ?? this.state.chat.proficiencyByLanguage,
          pedagogyVersion:
            typeof remote.pedagogyVersion === 'number'
              ? Math.max(this.state.chat.pedagogyVersion ?? 0, remote.pedagogyVersion)
              : this.state.chat.pedagogyVersion,
        };
        this.emit({ chat: mergedRemote });
        if (this.state.connectionState === 'connected') {
          this.transport?.updateInstructions(
            mergedRemote.learningLanguage,
            mergedRemote.memory,
            mergedRemote.scene,
            this.buildPedagogyContext(mergedRemote),
          );
        }
      }
    }
  }

  async compressNow(force = true): Promise<void> {
    if (this.state.isCompressing) {
      return;
    }
    const { config, authUser, effectiveApiKey, chat } = this.state;
    this.emit({ isCompressing: true, errorMessage: null });
    try {
      if (config.tokenServerUrl && authUser) {
        const compacted = await compactConversationOnDO(config, undefined, effectiveApiKey);
        if (compacted) {
          this.indexSyncedRemote(compacted);
          this.emit({ chat: compacted });
          if (this.state.connectionState === 'connected') {
            this.transport?.updateInstructions(
              compacted.learningLanguage,
              compacted.memory,
              compacted.scene,
              this.buildPedagogyContext(compacted),
            );
          }
        }
      } else {
        const res = await compressConversationContext(chat, config, effectiveApiKey, force);
        if (res) {
          this.setChat(prev => ({ ...prev, memory: res.memory }));
          for (const itemId of res.supersededItemIds) {
            this.transport?.deleteConversationItem?.(itemId);
          }
        }
      }
    } catch (err) {
      this.emit({
        errorMessage: err instanceof Error ? err.message : 'Context compression failed.',
      });
    } finally {
      this.emit({ isCompressing: false });
    }
  }

  clearChat(): void {
    if (this.state.connectionState === 'connected' || this.state.connectionState === 'connecting') {
      this.transport?.disconnect();
    }
    if (this.state.sessionMode === 'ambient') {
      this.transport?.stopAmbient?.();
    }
    this.syncedMsgDigest.clear();
    if (this.state.config.tokenServerUrl && this.state.authUser) {
      void clearStateOnDO(this.state.config, this.state.effectiveApiKey);
      void resetAmbientOnDO(this.state.config, this.state.effectiveApiKey);
    }
    this.emit({
      sessionMode: 'idle',
      isPttPressed: false,
      chat: {
        ...this.state.chat,
        messages: [],
        memory: EMPTY_MEMORY,
        ambient: createEmptyAmbientContext(),
        scene: null,
        activeBriefing: null,
      },
    });
  }
}
