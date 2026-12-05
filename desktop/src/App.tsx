import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  appendAmbientUtterance,
  applyRealtimeEventToMessages,
  askAmbientSubagent,
  captureLexicalItemOnDO,
  cefrToMidpoint,
  clearStateOnDO,
  compressAmbientContext,
  compressConversationContext,
  createEmptyAmbientContext,
  createEmptyProficiency,
  createLexicalItem,
  createModelEnvConfig,
  designLearningScene,
  detectSessionGap,
  EMPTY_CHAT_STATE,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  ensureFreshAmbientContext,
  ENV as DEFAULT_ENV,
  extractCapturablePhrase,
  fetchCurrentUser,
  fetchPedagogyFromDO,
  fetchStateFromDO,
  generateBriefingOnDO,
  getActiveProficiency,
  getRecentMessagesForHydration,
  mapMessagePhrases,
  markBriefingListenedOnDO,
  normalizeLanguageKey,
  normalizePhraseKey,
  patchLearnerProfileOnDO,
  recordPhraseLookupLapse,
  resetAmbientOnDO,
  resolveVoiceForLanguage,
  selectDueLexicalItems,
  setServerAuthToken,
  shouldCompress,
  shouldCompressAmbient,
  syncAmbientUtteranceToDO,
  syncMessageToDO,
  syncMetaToDO,
  synthesizeSpeechOnDO,
  translateUserTurnOnDO,
  type AuthUser,
  type BriefingSegment,
  type CefrLevel,
  type ChatMessage,
  type ChatState,
  type ConnectionState,
  type ConversationalIsland,
  type LearnerProfile,
  type LearnerProfilePatch,
  type LexicalItem,
  type LexicalSource,
  type ListeningBriefing,
  type ModelEnvConfig,
  type PedagogyContext,
  type PhraseSegment,
  type RealtimeServerEvent,
  type RealtimeToolCall,
  type SceneItem,
  type SessionMode,
  type VoiceInputMode,
} from '@openspeak/core';
import { BriefingCard } from './components/BriefingCard';
import { ChatView } from './components/ChatView';
import { CloseIcon, HeadphonesIcon, LoadingDotsIcon, MicIcon, MicOffIcon } from './components/Icons';
import { OnboardingStage } from './components/OnboardingStage';
import { SceneStage } from './components/SceneStage';
import { SettingsModal } from './components/SettingsModal';
import type { BuddyMood } from './components/VoiceBuddy';
import {
  consumeBouncerCallbackHash,
  isIosSafariNotInstalled,
  isWebRuntime,
} from './platform/webBridge';
import { DesktopAmbientListener, DesktopRealtimeClient } from './webrtc/realtimeClient';

const API_KEY_SECRET = 'openai_api_key';
const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';
const VOICE_MODE_STORAGE_KEY = 'openspeak_voice_input_mode_v1';

function loadSavedVoiceInputMode(fallback: VoiceInputMode = 'ptt'): VoiceInputMode {
  try {
    const raw = window.localStorage.getItem(VOICE_MODE_STORAGE_KEY);
    if (raw === 'ptt' || raw === 'vad') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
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

function hasRemoteState(remote: ChatState | null): boolean {
  if (!remote) {
    return false;
  }
  return (
    remote.messages.length > 0 ||
    remote.learningLanguage !== null ||
    remote.ambient.utterances.length > 0 ||
    Object.keys(remote.proficiencyByLanguage ?? {}).length > 0 ||
    (remote.lexicalItems?.length ?? 0) > 0 ||
    Boolean(remote.activeBriefing) ||
    (remote.pedagogyVersion ?? 0) > 0
  );
}

function buildPedagogyContextForState(
  state: ChatState,
  cfg: ModelEnvConfig,
  learningLanguageOverride?: string | null,
  now = Date.now(),
): PedagogyContext {
  const targetLang =
    learningLanguageOverride !== undefined ? learningLanguageOverride : state.learningLanguage;
  const langKey = normalizeLanguageKey(targetLang);
  const proficiency =
    langKey && state.proficiencyByLanguage
      ? state.proficiencyByLanguage[langKey] ?? null
      : null;
  const activeTopicText = [state.scene?.title, state.activeBriefing?.topic]
    .filter(Boolean)
    .join(' ');
  const dueLexicalItems = selectDueLexicalItems(
    state.lexicalItems ?? [],
    langKey,
    now,
    cfg.srsPromptLimit,
    activeTopicText ? { activeTopicText } : undefined,
  );
  const sessionGap = detectSessionGap(state.messages, now, cfg.freshSessionGapMs);
  return {
    profile: state.profile ?? EMPTY_LEARNER_PROFILE,
    proficiency,
    dueLexicalItems,
    activeBriefing: state.activeBriefing ?? null,
    sessionGap,
  };
}

function mergeTags(existing: string[], additions: string[] | undefined, max: number): string[] {
  if (!additions || additions.length === 0) {
    return existing;
  }
  const seen = new Set(existing.map(t => t.toLowerCase()));
  const next = [...existing];
  for (const raw of additions) {
    const clean = raw.trim();
    if (!clean || seen.has(clean.toLowerCase())) {
      continue;
    }
    seen.add(clean.toLowerCase());
    next.push(clean);
    if (next.length >= max) {
      break;
    }
  }
  return next;
}

function applyLocalProfilePatch(
  prev: ChatState,
  patch: LearnerProfilePatch,
  now = Date.now(),
): ChatState {
  const curProfile = prev.profile ?? EMPTY_LEARNER_PROFILE;
  const langKey = normalizeLanguageKey(patch.languageKey ?? prev.learningLanguage);

  const nextInterests = Array.isArray(patch.replaceInterests)
    ? patch.replaceInterests.map(t => t.trim()).filter(Boolean).slice(0, 20)
    : mergeTags(curProfile.interests, patch.addInterests, 20);

  const nextHobbies = Array.isArray(patch.replaceHobbies)
    ? patch.replaceHobbies.map(t => t.trim()).filter(Boolean).slice(0, 15)
    : mergeTags(curProfile.hobbies, patch.addHobbies, 15);

  const nextGoals: Record<string, string> = {
    ...curProfile.goalsByLanguage,
    ...(patch.goalsByLanguage ?? {}),
  };
  if (langKey && typeof patch.languageGoal === 'string') {
    const cleanGoal = patch.languageGoal.trim();
    if (cleanGoal) {
      nextGoals[langKey] = cleanGoal;
    } else {
      delete nextGoals[langKey];
    }
  }

  let nextIslands = curProfile.islands;
  if (patch.addIsland) {
    const islandLang =
      normalizeLanguageKey(patch.addIsland.languageKey ?? langKey) ?? langKey ?? 'general';
    const slug =
      patch.addIsland.id?.trim() ||
      `island-${patch.addIsland.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32)}`;
    const newIsland: ConversationalIsland = {
      id: slug || `island-${now}`,
      languageKey: islandLang,
      title: patch.addIsland.title.trim(),
      topic: patch.addIsland.topic.trim(),
      keyPhrases: (patch.addIsland.keyPhrases ?? []).map(p => p.trim()).filter(Boolean).slice(0, 8),
      readiness: patch.addIsland.readiness ?? 'seed',
      createdAt: now,
      lastPracticedAt: null,
    };
    const filtered = curProfile.islands.filter(i => i.id !== newIsland.id);
    nextIslands = [newIsland, ...filtered].slice(0, 20);
  }

  const nextProfile: LearnerProfile = {
    ...curProfile,
    displayName:
      typeof patch.displayName === 'string' ? patch.displayName.trim() : curProfile.displayName,
    nativeLanguage:
      typeof patch.nativeLanguage === 'string' && patch.nativeLanguage.trim()
        ? patch.nativeLanguage.trim()
        : curProfile.nativeLanguage,
    occupation:
      typeof patch.occupation === 'string' ? patch.occupation.trim() : curProfile.occupation,
    interests: nextInterests,
    hobbies: nextHobbies,
    goalsByLanguage: nextGoals,
    islands: nextIslands,
    correctionStyle: patch.correctionStyle ?? curProfile.correctionStyle,
    updatedAt: now,
  };

  let nextProfByLang = prev.proficiencyByLanguage ?? {};
  if (patch.selfReportedCefr && langKey) {
    const existing = nextProfByLang[langKey];
    if (!existing) {
      nextProfByLang = {
        ...nextProfByLang,
        [langKey]: createEmptyProficiency(langKey, prev.learningLanguage ?? undefined, {
          selfReportedCefr: patch.selfReportedCefr,
          now,
        }),
      };
    } else if (existing.assessedUserTurns === 0) {
      const seeded = createEmptyProficiency(langKey, existing.displayName, {
        selfReportedCefr: patch.selfReportedCefr,
        now,
      });
      nextProfByLang = {
        ...nextProfByLang,
        [langKey]: {
          ...seeded,
          totalUserTurns: existing.totalUserTurns,
          milestones: existing.milestones,
          recurringErrors: existing.recurringErrors,
        },
      };
    } else {
      const midpoint = cefrToMidpoint(patch.selfReportedCefr);
      nextProfByLang = {
        ...nextProfByLang,
        [langKey]: {
          ...existing,
          selfReportedCefr: patch.selfReportedCefr,
          cefr: patch.selfReportedCefr,
          numericLevel: midpoint,
          updatedAt: now,
        },
      };
    }
  }

  return {
    ...prev,
    profile: nextProfile,
    proficiencyByLanguage: nextProfByLang,
  };
}

function upsertLocalLexicalItems(
  existingItems: LexicalItem[],
  params: {
    languageKey: string;
    phrase: string;
    translation: string;
    literal?: string;
    contextSentence?: string;
    source: LexicalSource;
  },
  now = Date.now(),
): LexicalItem[] {
  const norm = normalizePhraseKey(params.phrase);
  if (!norm) {
    return existingItems;
  }
  const idx = existingItems.findIndex(
    item =>
      normalizeLanguageKey(item.languageKey) === params.languageKey &&
      item.normalizedPhrase === norm,
  );
  if (idx >= 0) {
    const current = existingItems[idx];
    if (!current) {
      return existingItems;
    }
    const updated =
      params.source === 'phrase_hold' || params.source === 'briefing_hold'
        ? recordPhraseLookupLapse(current, now)
        : { ...current, lastSeenAt: now };
    const next = [...existingItems];
    next[idx] = updated;
    return next;
  }
  const created = createLexicalItem({
    languageKey: params.languageKey,
    phrase: params.phrase,
    translation: params.translation,
    literal: params.literal,
    contextSentence: params.contextSentence,
    source: params.source,
    now,
  });
  return [created, ...existingItems].slice(0, 200);
}

export function App() {
  const [config, setConfig] = useState<ModelEnvConfig>(DEFAULT_ENV);
  const [storedApiKey, setStoredApiKey] = useState('');
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT_STATE);
  const [hydrated, setHydrated] = useState(false);

  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [sessionMode, setSessionMode] = useState<SessionMode>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [speakerLevel, setSpeakerLevel] = useState(0);
  const [isAssistantSpeaking, setIsAssistantSpeaking] = useState(false);
  const [isDesigningScene, setIsDesigningScene] = useState(false);
  const [isGeneratingBriefing, setIsGeneratingBriefing] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isAskingAmbient, setIsAskingAmbient] = useState(false);
  const [askText, setAskText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [voiceInputMode, setVoiceInputMode] = useState<VoiceInputMode>(() =>
    loadSavedVoiceInputMode('ptt'),
  );
  const [isPttPressed, setIsPttPressed] = useState(false);
  const [sessionNow, setSessionNow] = useState(() => Date.now());
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingAudioMessageId, setLoadingAudioMessageId] = useState<string | null>(null);

  const configRef = useRef(config);
  configRef.current = config;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const authUserRef = useRef(authUser);
  authUserRef.current = authUser;
  const effectiveApiKey = storedApiKey.trim() || config.apiKey;
  const apiKeyRef = useRef(effectiveApiKey);
  apiKeyRef.current = effectiveApiKey;
  const connectionStateRef = useRef(connectionState);
  connectionStateRef.current = connectionState;
  const voiceInputModeRef = useRef(voiceInputMode);
  voiceInputModeRef.current = voiceInputMode;
  const showSettingsRef = useRef(showSettings);
  showSettingsRef.current = showSettings;
  const isPttPressedRef = useRef(isPttPressed);
  isPttPressedRef.current = isPttPressed;
  const autoConnectAttemptedRef = useRef(false);
  const silentAutoConnectRef = useRef(false);

  const clientRef = useRef<DesktopRealtimeClient | null>(null);
  const ambientRef = useRef<DesktopAmbientListener | null>(null);
  const mappingInFlightRef = useRef<Set<string>>(new Set());
  const translatingInFlightRef = useRef<Set<string>>(new Set());
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsBlobCacheRef = useRef<Map<string, string>>(new Map());
  const compressingRef = useRef(false);
  const ambientCompressingRef = useRef(false);
  const pedagogyRefreshInFlightRef = useRef(false);
  const pendingBriefingCueRef = useRef<ListeningBriefing | null>(null);
  const pendingWelcomeCueRef = useRef<{ language: string; cefr: CefrLevel } | null>(null);
  const syncedMsgDigestRef = useRef<Map<string, string>>(new Map());
  const lastMetaDigestRef = useRef('');

  const activeProficiency = useMemo(() => getActiveProficiency(chat), [chat]);
  const pedagogyContext = useMemo(
    () => buildPedagogyContextForState(chat, config, undefined, sessionNow),
    [chat, config, sessionNow],
  );
  const pedagogyContextRef = useRef(pedagogyContext);
  pedagogyContextRef.current = pedagogyContext;

  // Hydrate env, secrets, auth session, and durable DO state on boot
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [rawEnv, loadedKey, storedAuthToken, localChatRaw] = await Promise.all([
        window.openspeak.getEnv(),
        window.openspeak.getSecret(API_KEY_SECRET),
        window.openspeak.getSecret(AUTH_TOKEN_SECRET),
        window.openspeak.loadChat(),
      ]);
      if (cancelled) {
        return;
      }

      const bouncerCallback = consumeBouncerCallbackHash();
      let loadedAuthToken = storedAuthToken;
      if (bouncerCallback.token) {
        loadedAuthToken = bouncerCallback.token;
        void window.openspeak.setSecret(AUTH_TOKEN_SECRET, bouncerCallback.token);
      }
      if (bouncerCallback.error) {
        setErrorMessage(bouncerCallback.error);
      }
      const nextConfig = createModelEnvConfig(rawEnv);
      setConfig(nextConfig);
      configRef.current = nextConfig;

      let localChat = EMPTY_CHAT_STATE;
      if (localChatRaw) {
        try {
          const parsed = JSON.parse(localChatRaw) as Partial<ChatState>;
          localChat = {
            learningLanguage:
              typeof parsed.learningLanguage === 'string' ? parsed.learningLanguage : null,
            activeVoice: typeof parsed.activeVoice === 'string' ? parsed.activeVoice : null,
            messages: Array.isArray(parsed.messages) ? parsed.messages : [],
            memory: { ...EMPTY_MEMORY, ...(parsed.memory ?? {}) },
            ambient: { ...createEmptyAmbientContext(0), ...(parsed.ambient ?? {}) },
            scene: parsed.scene ?? null,
            profile: hydrateLearnerProfile(parsed.profile),
            proficiencyByLanguage:
              parsed.proficiencyByLanguage && typeof parsed.proficiencyByLanguage === 'object'
                ? parsed.proficiencyByLanguage
                : {},
            lexicalItems: Array.isArray(parsed.lexicalItems) ? parsed.lexicalItems : [],
            activeBriefing: parsed.activeBriefing ?? null,
            pedagogyVersion: typeof parsed.pedagogyVersion === 'number' ? parsed.pedagogyVersion : 0,
          };
        } catch {
          localChat = EMPTY_CHAT_STATE;
        }
      }

      let verifiedUser: AuthUser | null = null;
      if (nextConfig.tokenServerUrl && loadedAuthToken) {
        setServerAuthToken(loadedAuthToken);
        verifiedUser = await fetchCurrentUser(nextConfig, loadedAuthToken);
        if (!verifiedUser) {
          setServerAuthToken('');
          void window.openspeak.setSecret(AUTH_TOKEN_SECRET, '');
        }
      }
      if (cancelled) {
        return;
      }

      const keyForRemote = loadedKey.trim() || nextConfig.apiKey;
      const remoteChat =
        nextConfig.tokenServerUrl && verifiedUser
          ? await fetchStateFromDO(nextConfig, keyForRemote)
          : null;
      if (cancelled) {
        return;
      }

      const chosen = hasRemoteState(remoteChat) && remoteChat ? remoteChat : localChat;

      const { ambient } = ensureFreshAmbientContext(chosen.ambient, nextConfig.ambientResetMs);
      for (const m of chosen.messages) {
        if (m.status === 'final') {
          syncedMsgDigestRef.current.set(
            m.id,
            `${m.text}|${m.phrases?.length ?? 0}|${m.fullTranslation ?? ''}`,
          );
        }
      }

      setStoredApiKey(loadedKey);
      setAuthUser(verifiedUser);
      setChat({ ...chosen, ambient });
      setHydrated(true);

      void window.openspeak.log(
        'APP',
        `Hydrated: auth=${verifiedUser?.email ?? 'signed-out'} messages=${chosen.messages.length} lang=${chosen.learningLanguage ?? 'unset'}`,
      );
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshPedagogyIfNewer = useCallback((nextVersion?: number) => {
    if (typeof nextVersion !== 'number') {
      return;
    }
    if (nextVersion <= (chatRef.current.pedagogyVersion ?? 0)) {
      return;
    }
    if (pedagogyRefreshInFlightRef.current) {
      return;
    }
    const cfg = configRef.current;
    if (!cfg.tokenServerUrl || !authUserRef.current) {
      return;
    }
    pedagogyRefreshInFlightRef.current = true;
    void (async () => {
      try {
        const snapshot = await fetchPedagogyFromDO(cfg, apiKeyRef.current);
        if (!snapshot) {
          return;
        }
        const merged: ChatState = {
          ...chatRef.current,
          profile: snapshot.profile,
          proficiencyByLanguage: snapshot.proficiencyByLanguage,
          lexicalItems: snapshot.lexicalItems,
          activeBriefing: snapshot.activeBriefing ?? chatRef.current.activeBriefing ?? null,
          pedagogyVersion: Math.max(
            chatRef.current.pedagogyVersion ?? 0,
            snapshot.pedagogyVersion,
          ),
        };
        setChat(prev => ({
          ...prev,
          profile: snapshot.profile,
          proficiencyByLanguage: snapshot.proficiencyByLanguage,
          lexicalItems: snapshot.lexicalItems,
          activeBriefing: snapshot.activeBriefing ?? prev.activeBriefing ?? null,
          pedagogyVersion: Math.max(prev.pedagogyVersion ?? 0, snapshot.pedagogyVersion),
        }));
        if (connectionStateRef.current === 'connected') {
          clientRef.current?.updateInstructions(
            merged.learningLanguage,
            merged.memory,
            merged.scene,
            buildPedagogyContextForState(merged, cfg),
          );
        }
      } catch (err) {
        void window.openspeak.log('PEDAGOGY:WARN', String(err));
      } finally {
        pedagogyRefreshInFlightRef.current = false;
      }
    })();
  }, []);

  // Persist locally + mirror durably to Cloudflare DO
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    const timer = window.setTimeout(() => {
      void window.openspeak.saveChat(JSON.stringify(chat, null, 2));
      const cfg = configRef.current;
      if (cfg.tokenServerUrl && authUser) {
        for (const msg of chat.messages) {
          if (msg.status !== 'final' || !msg.text.trim()) {
            continue;
          }
          const digest = `${msg.text}|${msg.phrases?.length ?? 0}|${msg.fullTranslation ?? ''}`;
          if (syncedMsgDigestRef.current.get(msg.id) !== digest) {
            syncedMsgDigestRef.current.set(msg.id, digest);
            void syncMessageToDO(cfg, msg, apiKeyRef.current, chat.learningLanguage).then(res => {
              if (res.pedagogyVersion !== undefined) {
                refreshPedagogyIfNewer(res.pedagogyVersion);
              }
              if (msg.role === 'user' && !msg.contextualTranslation && chat.learningLanguage) {
                triggerContextualTranslation(msg);
              }
            });
          }
        }
        const metaDigest = JSON.stringify({
          learningLanguage: chat.learningLanguage,
          activeVoice: chat.activeVoice,
          sceneId: chat.scene?.id ?? null,
          sceneItems: chat.scene?.items.map(i => `${i.id}:${i.state}`) ?? [],
          memoryCount: chat.memory.compressionCount,
          memorySummary: chat.memory.summary,
        });
        if (metaDigest !== lastMetaDigestRef.current) {
          lastMetaDigestRef.current = metaDigest;
          void syncMetaToDO(
            cfg,
            {
              learningLanguage: chat.learningLanguage,
              activeVoice: chat.activeVoice,
              activeScene: chat.scene,
              memory: chat.memory,
            },
            apiKeyRef.current,
          ).then(res => {
            if (res.pedagogyVersion !== undefined) {
              refreshPedagogyIfNewer(res.pedagogyVersion);
            }
          });
        }
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [authUser, chat, hydrated, refreshPedagogyIfNewer]);

  const hasCredentials =
    config.tokenServerUrl.length > 0 ? authUser !== null : effectiveApiKey.length > 0;

  const handleSignedIn = useCallback((token: string, user: AuthUser) => {
    setServerAuthToken(token);
    setAuthUser(user);
    void window.openspeak.setSecret(AUTH_TOKEN_SECRET, token);
    void window.openspeak.log('AUTH', `Signed in as ${user.email} (${user.role})`);
    void (async () => {
      const cfg = configRef.current;
      const remoteChat = await fetchStateFromDO(cfg, apiKeyRef.current);
      if (hasRemoteState(remoteChat) && remoteChat) {
        const { ambient } = ensureFreshAmbientContext(remoteChat.ambient, cfg.ambientResetMs);
        syncedMsgDigestRef.current.clear();
        for (const m of remoteChat.messages) {
          if (m.status === 'final') {
            syncedMsgDigestRef.current.set(
              m.id,
              `${m.text}|${m.phrases?.length ?? 0}|${m.fullTranslation ?? ''}`,
            );
          }
        }
        setChat({ ...remoteChat, ambient });
      }
    })();
  }, []);

  const handleSignOut = useCallback(() => {
    setServerAuthToken('');
    setAuthUser(null);
    void window.openspeak.setSecret(AUTH_TOKEN_SECRET, '');
    void window.openspeak.log('AUTH', 'Signed out');
  }, []);

  const triggerPhraseMapping = useCallback((message: ChatMessage) => {
    const cfg = configRef.current;
    if (!message.text.trim() || message.phrases || mappingInFlightRef.current.has(message.id)) {
      return;
    }
    if (!apiKeyRef.current && !cfg.tokenServerUrl) {
      return;
    }
    mappingInFlightRef.current.add(message.id);
    void (async () => {
      try {
        const mapped = await mapMessagePhrases(
          message.text,
          chatRef.current.learningLanguage,
          cfg,
          apiKeyRef.current,
          message.id,
        );
        if (mapped.phrases.length > 0) {
          setChat(prev => ({
            ...prev,
            messages: prev.messages.map(m =>
              m.id === message.id
                ? { ...m, phrases: mapped.phrases, fullTranslation: mapped.fullTranslation }
                : m,
            ),
          }));
        }
      } catch (err) {
        void window.openspeak.log('PHRASE:WARN', String(err));
      } finally {
        mappingInFlightRef.current.delete(message.id);
      }
    })();
  }, []);

  const triggerContextualTranslation = useCallback((message: ChatMessage) => {
    const cfg = configRef.current;
    const lang = chatRef.current.learningLanguage;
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
      !cfg.tokenServerUrl ||
      !authUserRef.current ||
      translatingInFlightRef.current.has(message.id)
    ) {
      return;
    }
    translatingInFlightRef.current.add(message.id);
    void (async () => {
      try {
        const result = await translateUserTurnOnDO(
          cfg,
          {
            messageId: message.id,
            text: message.text,
            language: lang,
          },
          apiKeyRef.current,
        );
        if (result) {
          void window.openspeak.log(
            'TRANSLATE',
            `msg=${message.id} needs=${result.needsTranslation} text="${result.translation.slice(0, 60)}"`,
          );
          setChat(prev => ({
            ...prev,
            messages: prev.messages.map(m =>
              m.id === message.id ? { ...m, contextualTranslation: result } : m,
            ),
          }));
        }
      } catch (err) {
        void window.openspeak.log('TRANSLATE:WARN', String(err));
      } finally {
        translatingInFlightRef.current.delete(message.id);
      }
    })();
  }, []);

  const handleSpeakTranslation = useCallback(
    async (messageId: string, text: string, language: string) => {
      const clean = text.trim();
      if (!clean) {
        return;
      }
      // Toggle off if already speaking this exact translation
      if (speakingMessageId === messageId && ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current.currentTime = 0;
        setSpeakingMessageId(null);
        return;
      }
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current = null;
      }
      setSpeakingMessageId(null);

      const cfg = configRef.current;
      const resolvedLang = language || chatRef.current.learningLanguage || 'English';
      const activeCefr = getActiveProficiency(chatRef.current)?.cefr;
      const cacheKey = `${resolvedLang.toLowerCase()}|${activeCefr ?? ''}|${clean}`;

      try {
        let blobUrl = ttsBlobCacheRef.current.get(cacheKey);
        if (!blobUrl) {
          setLoadingAudioMessageId(messageId);
          const { buffer, contentType, model } = await synthesizeSpeechOnDO(
            cfg,
            { text: clean, language: resolvedLang, cefr: activeCefr },
            apiKeyRef.current,
          );
          void window.openspeak.log(
            'TTS',
            `model=${model ?? 'unknown'} bytes=${buffer.byteLength} lang=${resolvedLang} text="${clean.slice(0, 48)}"`,
          );
          const blob = new Blob([buffer], { type: contentType });
          blobUrl = URL.createObjectURL(blob);
          ttsBlobCacheRef.current.set(cacheKey, blobUrl);
        }
        const audio = new Audio(blobUrl);
        ttsAudioRef.current = audio;
        audio.onended = () => {
          if (ttsAudioRef.current === audio) {
            setSpeakingMessageId(null);
          }
        };
        audio.onerror = () => {
          if (ttsAudioRef.current === audio) {
            setSpeakingMessageId(null);
          }
        };
        setLoadingAudioMessageId(null);
        setSpeakingMessageId(messageId);
        await audio.play();
      } catch (err) {
        setLoadingAudioMessageId(null);
        setSpeakingMessageId(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not play translation audio.',
        );
      }
    },
    [speakingMessageId],
  );

  // Release any cached translation TTS blob URLs on unmount
  useEffect(() => {
    const cache = ttsBlobCacheRef.current;
    return () => {
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current = null;
      }
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  // Background bidirectional phrase mapping for finalized messages
  useEffect(() => {
    if (!hydrated || !hasCredentials) {
      return;
    }
    const unmapped = chat.messages.filter(
      m => m.status === 'final' && m.text.trim().length > 0 && !m.phrases,
    );
    for (const msg of unmapped.slice(-3)) {
      triggerPhraseMapping(msg);
    }
  }, [chat.messages, hasCredentials, hydrated, triggerPhraseMapping]);

  const runCompression = useCallback(async (force = false) => {
    const cfg = configRef.current;
    if (compressingRef.current || (!apiKeyRef.current && !cfg.tokenServerUrl)) {
      return;
    }
    const current = chatRef.current;
    if (!force && !shouldCompress(current, cfg)) {
      return;
    }
    compressingRef.current = true;
    setIsCompressing(true);
    try {
      const result = await compressConversationContext(current, cfg, apiKeyRef.current);
      if (result) {
        setChat(prev => ({ ...prev, memory: result.memory }));
        if (connectionStateRef.current === 'connected') {
          clientRef.current?.updateInstructions(
            current.learningLanguage,
            result.memory,
            current.scene,
            buildPedagogyContextForState(current, cfg),
          );
          if (result.supersededItemIds.length > 0) {
            clientRef.current?.deleteItems(result.supersededItemIds);
          }
        }
      }
    } catch (err) {
      void window.openspeak.log('COMPRESS:WARN', String(err));
    } finally {
      compressingRef.current = false;
      setIsCompressing(false);
    }
  }, []);

  useEffect(() => {
    if (!hydrated || !hasCredentials) {
      return;
    }
    if (shouldCompress(chat, config)) {
      void runCompression(false);
    }
  }, [chat, config, hasCredentials, hydrated, runCompression]);

  // Background ambient compression (for direct mode; DO also runs pi-durable compaction)
  useEffect(() => {
    if (!hydrated || !hasCredentials || ambientCompressingRef.current) {
      return;
    }
    if (!shouldCompressAmbient(chat.ambient)) {
      return;
    }
    ambientCompressingRef.current = true;
    void (async () => {
      try {
        const compressed = await compressAmbientContext(
          chat.ambient,
          chat.learningLanguage,
          configRef.current,
          apiKeyRef.current,
        );
        if (compressed) {
          setChat(prev => ({ ...prev, ambient: compressed }));
        }
      } catch {
        // ignore
      } finally {
        ambientCompressingRef.current = false;
      }
    })();
  }, [chat.ambient, chat.learningLanguage, hasCredentials, hydrated]);

  const handleServerEvent = useCallback((event: RealtimeServerEvent) => {
    setChat(prev => {
      const nextMessages = applyRealtimeEventToMessages(prev.messages, event);
      if (nextMessages === prev.messages) {
        return prev;
      }
      return { ...prev, messages: nextMessages };
    });
  }, []);

  const handleAmbientTranscript = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    const now = Date.now();
    const cfg = configRef.current;
    const { ambient, utterance } = appendAmbientUtterance(
      chatRef.current.ambient,
      clean,
      cfg.ambientResetMs,
      now,
    );
    const msg: ChatMessage = {
      id: utterance.id,
      role: 'ambient',
      text: clean,
      createdAt: now,
      status: 'final',
    };
    setChat(prev => ({
      ...prev,
      ambient,
      messages: [...prev.messages, msg],
    }));
    if (cfg.tokenServerUrl) {
      void syncAmbientUtteranceToDO(cfg, utterance, apiKeyRef.current);
    }
  }, []);

  const captureLexicalEntry = useCallback(
    (entry: {
      phrase: string;
      translation: string;
      literal?: string;
      contextSentence?: string;
      source: LexicalSource;
      languageOverride?: string | null;
    }) => {
      const cfg = configRef.current;
      const snapshot = chatRef.current;
      const langKey = normalizeLanguageKey(entry.languageOverride ?? snapshot.learningLanguage);
      if (!langKey || !entry.phrase.trim() || !entry.translation.trim()) {
        return;
      }

      const now = Date.now();
      const nextItems = upsertLocalLexicalItems(
        snapshot.lexicalItems ?? [],
        {
          languageKey: langKey,
          phrase: entry.phrase,
          translation: entry.translation,
          literal: entry.literal,
          contextSentence: entry.contextSentence,
          source: entry.source,
        },
        now,
      );

      const updatedSnapshot: ChatState = {
        ...snapshot,
        lexicalItems: nextItems,
      };
      setChat(prev => ({
        ...prev,
        lexicalItems: upsertLocalLexicalItems(
          prev.lexicalItems ?? [],
          {
            languageKey: langKey,
            phrase: entry.phrase,
            translation: entry.translation,
            literal: entry.literal,
            contextSentence: entry.contextSentence,
            source: entry.source,
          },
          now,
        ),
      }));

      if (connectionStateRef.current === 'connected') {
        clientRef.current?.updateInstructions(
          updatedSnapshot.learningLanguage,
          updatedSnapshot.memory,
          updatedSnapshot.scene,
          buildPedagogyContextForState(updatedSnapshot, cfg),
        );
      }

      if (cfg.tokenServerUrl && authUserRef.current) {
        void captureLexicalItemOnDO(
          cfg,
          {
            languageKey: langKey,
            phrase: entry.phrase,
            translation: entry.translation,
            literal: entry.literal,
            contextSentence: entry.contextSentence,
            source: entry.source,
          },
          apiKeyRef.current,
        ).then(res => {
          if (!res) {
            return;
          }
          setChat(prev => {
            const items = prev.lexicalItems ?? [];
            const matchIdx = items.findIndex(
              i =>
                i.id === res.item.id ||
                (normalizeLanguageKey(i.languageKey) ===
                  normalizeLanguageKey(res.item.languageKey) &&
                  i.normalizedPhrase === res.item.normalizedPhrase),
            );
            const nextList =
              matchIdx >= 0
                ? items.map((item, idx) => (idx === matchIdx ? res.item : item))
                : [res.item, ...items].slice(0, 200);
            return {
              ...prev,
              lexicalItems: nextList,
              pedagogyVersion:
                typeof res.pedagogyVersion === 'number'
                  ? Math.max(prev.pedagogyVersion ?? 0, res.pedagogyVersion)
                  : prev.pedagogyVersion,
            };
          });
        });
      }
    },
    [],
  );

  const handleChatPhraseHold = useCallback(
    (message: ChatMessage, segment: PhraseSegment) => {
      const capturable = extractCapturablePhrase(
        segment,
        message.text,
        chatRef.current.learningLanguage,
      );
      if (!capturable) {
        return;
      }
      captureLexicalEntry({
        phrase: capturable.phrase,
        translation: capturable.translation,
        literal: capturable.literal,
        contextSentence: capturable.contextSentence,
        source: 'phrase_hold',
      });
    },
    [captureLexicalEntry],
  );

  const handleBriefingPhraseHold = useCallback(
    (segment: BriefingSegment, phrase: PhraseSegment) => {
      const capturable = extractCapturablePhrase(
        phrase,
        segment.text,
        chatRef.current.learningLanguage,
      );
      if (!capturable) {
        return;
      }
      captureLexicalEntry({
        phrase: capturable.phrase,
        translation: capturable.translation,
        literal: capturable.literal,
        contextSentence: capturable.contextSentence,
        source: 'briefing_hold',
      });
    },
    [captureLexicalEntry],
  );

  const handleSaveProfile = useCallback(async (patch: LearnerProfilePatch) => {
    const cfg = configRef.current;
    const now = Date.now();
    const mergedLocal = applyLocalProfilePatch(chatRef.current, patch, now);
    setChat(prev => applyLocalProfilePatch(prev, patch, now));

    if (connectionStateRef.current === 'connected') {
      clientRef.current?.updateInstructions(
        mergedLocal.learningLanguage,
        mergedLocal.memory,
        mergedLocal.scene,
        buildPedagogyContextForState(mergedLocal, cfg),
      );
    }

    if (cfg.tokenServerUrl && authUserRef.current) {
      const remote = await patchLearnerProfileOnDO(cfg, patch, apiKeyRef.current);
      if (remote) {
        const mergedRemote: ChatState = {
          ...chatRef.current,
          profile: remote.profile,
          proficiencyByLanguage:
            remote.proficiencyByLanguage ?? chatRef.current.proficiencyByLanguage,
          pedagogyVersion:
            typeof remote.pedagogyVersion === 'number'
              ? Math.max(chatRef.current.pedagogyVersion ?? 0, remote.pedagogyVersion)
              : chatRef.current.pedagogyVersion,
        };
        setChat(prev => ({
          ...prev,
          profile: remote.profile,
          proficiencyByLanguage: remote.proficiencyByLanguage ?? prev.proficiencyByLanguage,
          pedagogyVersion:
            typeof remote.pedagogyVersion === 'number'
              ? Math.max(prev.pedagogyVersion ?? 0, remote.pedagogyVersion)
              : prev.pedagogyVersion,
        }));
        if (connectionStateRef.current === 'connected') {
          clientRef.current?.updateInstructions(
            mergedRemote.learningLanguage,
            mergedRemote.memory,
            mergedRemote.scene,
            buildPedagogyContextForState(mergedRemote, cfg),
          );
        }
      }
    }
  }, []);

  const handleGenerateBriefing = useCallback(async () => {
    const cfg = configRef.current;
    const lang = chatRef.current.learningLanguage;
    if (!lang || isGeneratingBriefing) {
      return;
    }
    if (!cfg.tokenServerUrl || !authUserRef.current) {
      setShowSettings(true);
      return;
    }
    setIsGeneratingBriefing(true);
    setErrorMessage(null);
    const t0 = Date.now();
    void window.openspeak.log('BRIEFING', `Generating story for language=${lang}`);
    try {
      const briefing = await generateBriefingOnDO(cfg, { language: lang }, apiKeyRef.current);
      void window.openspeak.log(
        'BRIEFING',
        `Ready in ${Date.now() - t0}ms id=${briefing.id} title="${briefing.title}" hasAudio=${briefing.hasAudio} durationMs=${briefing.audioDurationMs}`,
      );
      const nextState: ChatState = {
        ...chatRef.current,
        activeBriefing: briefing,
      };
      setChat(prev => ({ ...prev, activeBriefing: briefing }));
      if (connectionStateRef.current === 'connected') {
        clientRef.current?.updateInstructions(
          nextState.learningLanguage,
          nextState.memory,
          nextState.scene,
          buildPedagogyContextForState(nextState, cfg),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to craft listening story.';
      void window.openspeak.log('BRIEFING:ERR', `${msg} (${Date.now() - t0}ms)`);
      setErrorMessage(msg);
    } finally {
      setIsGeneratingBriefing(false);
    }
  }, [isGeneratingBriefing]);

  const handleBriefingListened = useCallback(
    (briefing: ListeningBriefing) => {
      const now = Date.now();
      setChat(prev =>
        prev.activeBriefing?.id === briefing.id
          ? { ...prev, activeBriefing: { ...prev.activeBriefing, listenedAt: now } }
          : prev,
      );
      const cfg = configRef.current;
      if (cfg.tokenServerUrl && authUserRef.current) {
        void markBriefingListenedOnDO(cfg, briefing.id, apiKeyRef.current).then(res => {
          if (res.pedagogyVersion !== undefined) {
            refreshPedagogyIfNewer(res.pedagogyVersion);
          }
        });
      }
    },
    [refreshPedagogyIfNewer],
  );

  const handleDiscussBriefing = useCallback(
    async (briefing: ListeningBriefing) => {
      setErrorMessage(null);
      if (connectionStateRef.current === 'connected') {
        clientRef.current?.sendBriefingDiscussionCue(briefing);
        return;
      }
      if (!hasCredentials) {
        setShowSettings(true);
        return;
      }
      if (sessionMode === 'ambient') {
        ambientRef.current?.stop();
      }
      pendingBriefingCueRef.current = briefing;
      setSessionMode('talk');
      setIsMuted(false);
      const snapshot: ChatState = {
        ...chatRef.current,
        activeBriefing: briefing,
      };
      const cfg = configRef.current;
      const now = Date.now();
      setSessionNow(now);
      const recent = getRecentMessagesForHydration(snapshot, cfg, now);
      const resolvedVoice = await clientRef.current?.connect(cfg, apiKeyRef.current, {
        learningLanguage: snapshot.learningLanguage,
        memory: snapshot.memory,
        scene: snapshot.scene,
        recentMessages: recent,
        voiceOverride: snapshot.activeVoice,
        pedagogy: buildPedagogyContextForState(snapshot, cfg, undefined, now),
        voiceInputMode: voiceInputModeRef.current,
      });
      if (resolvedVoice) {
        setChat(prev => ({ ...prev, activeVoice: resolvedVoice }));
      }
    },
    [hasCredentials, sessionMode],
  );

  const handleToolCall = useCallback((toolCall: RealtimeToolCall) => {
    const client = clientRef.current;
    const cfg = configRef.current;
    if (!client) {
      return;
    }

    if (toolCall.name === 'set_learning_language') {
      const nextLanguage = toolCall.args.language;
      const nextVoice = resolveVoiceForLanguage(nextLanguage, cfg);
      const prevVoice =
        chatRef.current.activeVoice ||
        resolveVoiceForLanguage(chatRef.current.learningLanguage, cfg);
      const snapshot = chatRef.current;
      const nextPedagogy = buildPedagogyContextForState(snapshot, cfg, nextLanguage);

      setChat(prev => ({
        ...prev,
        learningLanguage: nextLanguage,
        activeVoice: nextVoice,
      }));

      if (nextVoice !== prevVoice && connectionStateRef.current === 'connected') {
        const recent = getRecentMessagesForHydration(snapshot, cfg);
        client.sendToolOutput(
          toolCall.callId,
          { status: 'ok', learningLanguage: nextLanguage, switchingVoiceTo: nextVoice },
          false,
        );
        window.setTimeout(() => {
          void client.connect(cfg, apiKeyRef.current, {
            learningLanguage: nextLanguage,
            memory: snapshot.memory,
            scene: snapshot.scene,
            recentMessages: recent,
            voiceOverride: nextVoice,
            pedagogy: nextPedagogy,
          });
        }, 200);
      } else {
        client.updateInstructions(nextLanguage, snapshot.memory, snapshot.scene, nextPedagogy);
        client.sendToolOutput(toolCall.callId, {
          status: 'ok',
          learningLanguage: nextLanguage,
          voice: nextVoice,
        });
      }
      return;
    }

    if (toolCall.name === 'create_learning_scene') {
      const targetLanguage =
        toolCall.args.language || chatRef.current.learningLanguage || 'the language being practiced';
      setIsDesigningScene(true);
      setErrorMessage(null);
      void (async () => {
        try {
          const scene = await designLearningScene(
            {
              topic: toolCall.args.topic,
              language: targetLanguage,
              focusWords: toolCall.args.focusWords,
              settingHint: toolCall.args.settingHint,
            },
            cfg,
            apiKeyRef.current,
          );
          setChat(prev => ({ ...prev, scene }));
          client.sendToolOutput(toolCall.callId, {
            status: 'created',
            title: scene.title,
            settingDescription: scene.settingDescription,
            items: scene.items.map(i => ({
              id: i.id,
              targetWord: i.targetWord,
              translation: i.translation,
              phonetic: i.phonetic,
            })),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to design scene.';
          setErrorMessage(msg);
          client.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
        } finally {
          setIsDesigningScene(false);
        }
      })();
      return;
    }

    if (toolCall.name === 'interact_scene_item') {
      const { itemId, action, animation } = toolCall.args;
      const learnedItem =
        action === 'mark_learned'
          ? chatRef.current.scene?.items.find(i => i.id === itemId) ?? null
          : null;
      const sceneLanguage = chatRef.current.scene?.language ?? chatRef.current.learningLanguage;

      setChat(prev => {
        if (!prev.scene) {
          return prev;
        }
        return {
          ...prev,
          scene: {
            ...prev.scene,
            items: prev.scene.items.map(item => {
              if (item.id === itemId) {
                return {
                  ...item,
                  animation: animation ?? (action === 'celebrate' ? 'bounce' : item.animation),
                  state:
                    action === 'mark_learned'
                      ? 'learned'
                      : action === 'highlight' || action === 'celebrate'
                        ? 'highlighted'
                        : item.state,
                };
              }
              if (action === 'highlight' && item.state === 'highlighted') {
                return { ...item, state: 'idle' };
              }
              return item;
            }),
          },
        };
      });

      if (learnedItem && learnedItem.targetWord.trim()) {
        captureLexicalEntry({
          phrase: learnedItem.targetWord,
          translation: learnedItem.translation,
          literal: learnedItem.phonetic,
          contextSentence: learnedItem.examplePhrase,
          source: 'scene_item',
          languageOverride: sceneLanguage,
        });
      }

      client.sendToolOutput(toolCall.callId, { status: 'updated', itemId, action }, false);
      return;
    }

    if (toolCall.name === 'ask_ambient_context') {
      const question = toolCall.args.question;
      void (async () => {
        try {
          const answer = await askAmbientSubagent(
            question,
            chatRef.current.ambient,
            chatRef.current.learningLanguage,
            cfg,
            apiKeyRef.current,
          );
          client.sendToolOutput(toolCall.callId, { status: 'ok', answer });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Ambient lookup failed.';
          client.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
        }
      })();
      return;
    }

    if (toolCall.name === 'update_learner_profile') {
      const langKey = normalizeLanguageKey(chatRef.current.learningLanguage) ?? undefined;
      const patch: LearnerProfilePatch = {
        ...toolCall.args,
        ...(langKey ? { languageKey: langKey } : {}),
      };
      const now = Date.now();
      const mergedLocal = applyLocalProfilePatch(chatRef.current, patch, now);
      setChat(prev => applyLocalProfilePatch(prev, patch, now));

      if (connectionStateRef.current === 'connected') {
        client.updateInstructions(
          mergedLocal.learningLanguage,
          mergedLocal.memory,
          mergedLocal.scene,
          buildPedagogyContextForState(mergedLocal, cfg),
        );
      }

      if (cfg.tokenServerUrl && authUserRef.current) {
        void patchLearnerProfileOnDO(cfg, patch, apiKeyRef.current).then(remote => {
          if (!remote) {
            return;
          }
          setChat(prev => ({
            ...prev,
            profile: remote.profile,
            proficiencyByLanguage: remote.proficiencyByLanguage ?? prev.proficiencyByLanguage,
            pedagogyVersion:
              typeof remote.pedagogyVersion === 'number'
                ? Math.max(prev.pedagogyVersion ?? 0, remote.pedagogyVersion)
                : prev.pedagogyVersion,
          }));
        });
      }

      client.sendToolOutput(toolCall.callId, { status: 'saved' });
      return;
    }

    if (toolCall.name === 'generate_listening_briefing') {
      const targetLanguage =
        toolCall.args.language || chatRef.current.learningLanguage || undefined;
      setIsGeneratingBriefing(true);
      setErrorMessage(null);
      void (async () => {
        try {
          const briefing = await generateBriefingOnDO(
            cfg,
            {
              language: targetLanguage,
              topic: toolCall.args.topic,
              seriesTag: toolCall.args.seriesTag,
              islandId: toolCall.args.islandId,
            },
            apiKeyRef.current,
          );
          const nextState: ChatState = {
            ...chatRef.current,
            activeBriefing: briefing,
          };
          setChat(prev => ({ ...prev, activeBriefing: briefing }));
          if (connectionStateRef.current === 'connected') {
            client.updateInstructions(
              nextState.learningLanguage,
              nextState.memory,
              nextState.scene,
              buildPedagogyContextForState(nextState, cfg),
            );
          }
          client.sendToolOutput(toolCall.callId, {
            status: 'created',
            title: briefing.title,
            topic: briefing.topic,
            comprehensionPrompt: briefing.comprehensionPrompt,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to generate listening briefing.';
          setErrorMessage(msg);
          client.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
        } finally {
          setIsGeneratingBriefing(false);
        }
      })();
    }
  }, [captureLexicalEntry]);

  // Initialize WebRTC & Ambient controllers once
  useEffect(() => {
    const rt = new DesktopRealtimeClient({
      onStateChange: state => {
        setConnectionState(state);
        if (state === 'connected') {
          silentAutoConnectRef.current = false;
          if (pendingWelcomeCueRef.current) {
            const cue = pendingWelcomeCueRef.current;
            pendingWelcomeCueRef.current = null;
            window.setTimeout(() => {
              clientRef.current?.sendWelcomeGreetingCue(cue.language, cue.cefr);
            }, 180);
          } else if (pendingBriefingCueRef.current) {
            const queued = pendingBriefingCueRef.current;
            pendingBriefingCueRef.current = null;
            window.setTimeout(() => {
              clientRef.current?.sendBriefingDiscussionCue(queued);
            }, 150);
          }
        }
        if (state === 'disconnected' || state === 'error') {
          pendingBriefingCueRef.current = null;
          pendingWelcomeCueRef.current = null;
          setSessionMode(prev => (prev === 'talk' ? 'idle' : prev));
        }
      },
      onServerEvent: handleServerEvent,
      onToolCall: handleToolCall,
      onLevels: (mic, speaker, speaking) => {
        setMicLevel(mic);
        setSpeakerLevel(speaker);
        setIsAssistantSpeaking(speaking);
      },
      onError: message => {
        if (silentAutoConnectRef.current) {
          silentAutoConnectRef.current = false;
          void window.openspeak.log('WEBRTC:SILENT_AUTOCONNECT', message);
          return;
        }
        setErrorMessage(message);
      },
    });

    const amb = new DesktopAmbientListener({
      onTranscript: handleAmbientTranscript,
      onMicLevel: level => setMicLevel(level),
      onError: message => setErrorMessage(message),
    });

    clientRef.current = rt;
    ambientRef.current = amb;

    return () => {
      rt.disconnect();
      amb.stop();
    };
  }, [handleAmbientTranscript, handleServerEvent, handleToolCall]);

  const connectVoiceSession = useCallback(async () => {
    setErrorMessage(null);
    if (!hasCredentials) {
      return;
    }
    if (sessionMode === 'ambient') {
      ambientRef.current?.stop();
    }
    if (connectionStateRef.current === 'connected' || connectionStateRef.current === 'connecting') {
      return;
    }
    const now = Date.now();
    setSessionNow(now);
    setSessionMode('talk');
    setIsMuted(false);
    setIsPttPressed(false);
    const snapshot = chatRef.current;
    const cfg = configRef.current;
    const pedCtx = buildPedagogyContextForState(snapshot, cfg, undefined, now);
    const recent = getRecentMessagesForHydration(snapshot, cfg, now);

    // If returning after >= 2h away and prior turns haven't been folded yet, fold them in the background
    if (
      pedCtx.sessionGap?.isFreshSession &&
      snapshot.messages.length > snapshot.memory.compressedUpToIndex &&
      !compressingRef.current &&
      (apiKeyRef.current || cfg.tokenServerUrl)
    ) {
      void (async () => {
        compressingRef.current = true;
        try {
          const result = await compressConversationContext(
            snapshot,
            cfg,
            apiKeyRef.current,
            true,
            0,
          );
          if (result) {
            setChat(prev => ({ ...prev, memory: result.memory }));
            if (connectionStateRef.current === 'connected') {
              clientRef.current?.updateInstructions(
                chatRef.current.learningLanguage,
                result.memory,
                chatRef.current.scene,
                buildPedagogyContextForState(
                  { ...chatRef.current, memory: result.memory },
                  cfg,
                  undefined,
                  Date.now(),
                ),
              );
            }
          }
        } catch {
          // Non-blocking background memory fold
        } finally {
          compressingRef.current = false;
        }
      })();
    }

    const resolvedVoice = await clientRef.current?.connect(cfg, apiKeyRef.current, {
      learningLanguage: snapshot.learningLanguage,
      memory: snapshot.memory,
      scene: snapshot.scene,
      recentMessages: recent,
      voiceOverride: snapshot.activeVoice,
      pedagogy: pedCtx,
      voiceInputMode: voiceInputModeRef.current,
    });
    if (resolvedVoice) {
      setChat(prev => ({ ...prev, activeVoice: resolvedVoice }));
    }
  }, [hasCredentials, sessionMode]);

  // Automatically connect Realtime voice (in PTT standby by default) once app hydrates with credentials & a chosen language
  useEffect(() => {
    if (!hydrated || !hasCredentials || !chat.learningLanguage || sessionMode === 'ambient') {
      return;
    }
    if (autoConnectAttemptedRef.current) {
      return;
    }
    autoConnectAttemptedRef.current = true;
    silentAutoConnectRef.current = isWebRuntime();
    void connectVoiceSession();
  }, [chat.learningLanguage, connectVoiceSession, hasCredentials, hydrated, sessionMode]);

  const handleCompleteOnboarding = useCallback(
    (language: string, cefr: CefrLevel) => {
      const cleanLang = language.trim();
      if (!cleanLang) {
        return;
      }
      const now = Date.now();
      const langKey = normalizeLanguageKey(cleanLang) ?? cleanLang.toLowerCase();
      const cfg = configRef.current;
      const resolvedVoice = resolveVoiceForLanguage(cleanLang, cfg);

      const seededProficiency = createEmptyProficiency(langKey, cleanLang, {
        initialCefr: cefr,
        selfReportedCefr: cefr,
        now,
      });

      const nextChat: ChatState = {
        ...chatRef.current,
        learningLanguage: cleanLang,
        activeVoice: resolvedVoice,
        proficiencyByLanguage: {
          ...(chatRef.current.proficiencyByLanguage ?? {}),
          [langKey]: seededProficiency,
        },
      };
      chatRef.current = nextChat;
      setChat(nextChat);

      if (cfg.tokenServerUrl && authUserRef.current) {
        void syncMetaToDO(
          cfg,
          { learningLanguage: cleanLang, activeVoice: resolvedVoice },
          apiKeyRef.current,
        );
        void patchLearnerProfileOnDO(
          cfg,
          { languageKey: langKey, selfReportedCefr: cefr },
          apiKeyRef.current,
        );
      }

      // Connect immediately inside the user's Start tap gesture (guarantees iOS/Safari audio & mic unlock!)
      autoConnectAttemptedRef.current = true;
      silentAutoConnectRef.current = false;
      pendingWelcomeCueRef.current = { language: cleanLang, cefr };
      void connectVoiceSession();
    },
    [connectVoiceSession],
  );

  // Keep fresh-session boundary live when returning to an open window hours later
  useEffect(() => {
    const refreshClock = () => {
      const now = Date.now();
      setSessionNow(now);
      const snapshot = chatRef.current;
      const cfg = configRef.current;
      const gap = detectSessionGap(snapshot.messages, now, cfg.freshSessionGapMs);
      if (gap.isFreshSession && connectionStateRef.current === 'connected') {
        clientRef.current?.updateInstructions(
          snapshot.learningLanguage,
          snapshot.memory,
          snapshot.scene,
          buildPedagogyContextForState(snapshot, cfg, undefined, now),
        );
      }
    };
    window.addEventListener('focus', refreshClock);
    const interval = window.setInterval(refreshClock, 60_000);
    return () => {
      window.removeEventListener('focus', refreshClock);
      window.clearInterval(interval);
    };
  }, []);

  const handlePttStart = useCallback(() => {
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    if (connectionStateRef.current !== 'connected') {
      if (connectionStateRef.current !== 'connecting') {
        void connectVoiceSession();
      }
      return;
    }
    if (clientRef.current?.startPushToTalk()) {
      setIsPttPressed(true);
    }
  }, [connectVoiceSession, hasCredentials]);

  const handlePttStop = useCallback(() => {
    if (!isPttPressedRef.current) {
      return;
    }
    setIsPttPressed(false);
    clientRef.current?.stopPushToTalk();
  }, []);

  // Release PTT safely on pointerup/blur and support Hold-Space shortcut on desktop
  useEffect(() => {
    const onGlobalRelease = () => {
      if (isPttPressedRef.current) {
        handlePttStop();
      }
    };
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) {
        return false;
      }
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code !== 'Space' ||
        e.repeat ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        showSettingsRef.current ||
        voiceInputModeRef.current !== 'ptt' ||
        isTypingTarget(e.target)
      ) {
        return;
      }
      e.preventDefault();
      handlePttStart();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && isPttPressedRef.current) {
        e.preventDefault();
        handlePttStop();
      }
    };
    window.addEventListener('pointerup', onGlobalRelease);
    window.addEventListener('pointercancel', onGlobalRelease);
    window.addEventListener('blur', onGlobalRelease);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('pointerup', onGlobalRelease);
      window.removeEventListener('pointercancel', onGlobalRelease);
      window.removeEventListener('blur', onGlobalRelease);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handlePttStart, handlePttStop]);

  const handleChangeVoiceInputMode = useCallback((nextMode: VoiceInputMode) => {
    setVoiceInputMode(nextMode);
    voiceInputModeRef.current = nextMode;
    setIsPttPressed(false);
    setIsMuted(false);
    try {
      window.localStorage.setItem(VOICE_MODE_STORAGE_KEY, nextMode);
    } catch {
      // ignore storage errors
    }
    if (connectionStateRef.current === 'connected') {
      const snapshot = chatRef.current;
      clientRef.current?.setVoiceInputMode(
        nextMode,
        snapshot.learningLanguage,
        snapshot.memory,
        snapshot.scene,
        snapshot.activeVoice,
        pedagogyContextRef.current,
      );
    }
  }, []);

  const handleToggleTalk = useCallback(async () => {
    setErrorMessage(null);
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    if (sessionMode === 'ambient') {
      ambientRef.current?.stop();
      setSessionMode('idle');
    }
    if (connectionState === 'connected' || connectionState === 'connecting') {
      clientRef.current?.disconnect();
      setSessionMode('idle');
      setIsMuted(false);
      setIsPttPressed(false);
      return;
    }
    await connectVoiceSession();
  }, [connectVoiceSession, connectionState, hasCredentials, sessionMode]);

  const handleToggleAmbient = useCallback(async () => {
    setErrorMessage(null);
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    if (connectionState === 'connected' || connectionState === 'connecting') {
      clientRef.current?.disconnect();
    }
    if (sessionMode === 'ambient') {
      ambientRef.current?.stop();
      setSessionMode('idle');
      if (voiceInputModeRef.current === 'ptt') {
        void connectVoiceSession();
      }
      return;
    }
    const ok = await ambientRef.current?.start(configRef.current, apiKeyRef.current);
    if (ok) {
      setSessionMode('ambient');
    }
  }, [connectionState, hasCredentials, sessionMode]);

  const handleToggleMute = useCallback(() => {
    setIsMuted(prev => {
      const next = !prev;
      clientRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const handleSelectSceneItem = useCallback((item: SceneItem) => {
    setChat(prev => {
      if (!prev.scene) {
        return prev;
      }
      return {
        ...prev,
        scene: {
          ...prev.scene,
          items: prev.scene.items.map(i => ({
            ...i,
            state: i.id === item.id ? 'highlighted' : i.state === 'highlighted' ? 'idle' : i.state,
          })),
        },
      };
    });
    if (connectionStateRef.current === 'connected') {
      clientRef.current?.sendSceneTapCue(item);
    }
  }, []);

  const handleAskAmbient = useCallback(async () => {
    const q = askText.trim();
    if (!q || isAskingAmbient) {
      return;
    }
    setAskText('');
    const now = Date.now();
    const userMsg: ChatMessage = {
      id: `q-${now}`,
      role: 'user',
      text: q,
      createdAt: now,
      status: 'final',
    };
    setChat(prev => ({ ...prev, messages: [...prev.messages, userMsg] }));

    if (sessionMode === 'talk' && connectionState === 'connected') {
      clientRef.current?.sendTextMessage(q);
      return;
    }

    setIsAskingAmbient(true);
    try {
      const answer = await askAmbientSubagent(
        q,
        chatRef.current.ambient,
        chatRef.current.learningLanguage,
        configRef.current,
        apiKeyRef.current,
      );
      const replyMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: answer,
        createdAt: Date.now(),
        status: 'final',
      };
      setChat(prev => ({ ...prev, messages: [...prev.messages, replyMsg] }));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Ambient question failed.');
    } finally {
      setIsAskingAmbient(false);
    }
  }, [askText, connectionState, isAskingAmbient, sessionMode]);

  const handleSaveApiKey = useCallback((nextKey: string) => {
    const trimmed = nextKey.trim();
    setStoredApiKey(trimmed);
    void window.openspeak.setSecret(API_KEY_SECRET, trimmed);
  }, []);

  const handleClearChat = useCallback(() => {
    if (connectionState === 'connected' || connectionState === 'connecting') {
      clientRef.current?.disconnect();
    }
    if (sessionMode === 'ambient') {
      ambientRef.current?.stop();
    }
    setSessionMode('idle');
    syncedMsgDigestRef.current.clear();
    if (configRef.current.tokenServerUrl) {
      void clearStateOnDO(configRef.current, apiKeyRef.current);
      void resetAmbientOnDO(configRef.current, apiKeyRef.current);
    }
    setChat(prev => ({
      ...prev,
      learningLanguage: prev.learningLanguage,
      activeVoice: prev.activeVoice,
      messages: [],
      memory: EMPTY_MEMORY,
      ambient: createEmptyAmbientContext(),
      scene: null,
      activeBriefing: null,
    }));
  }, [connectionState, sessionMode]);

  const buddyMood: BuddyMood = useMemo(() => {
    if (errorMessage) {
      return 'error';
    }
    if (sessionMode === 'ambient') {
      return 'ambient';
    }
    if (connectionState === 'connecting') {
      return 'connecting';
    }
    if (connectionState === 'connected') {
      if (isAssistantSpeaking) {
        return 'speaking';
      }
      return voiceInputMode === 'ptt' ? (isPttPressed ? 'listening' : 'idle') : 'listening';
    }
    return 'idle';
  }, [connectionState, errorMessage, isAssistantSpeaking, isPttPressed, sessionMode, voiceInputMode]);

  const activeLevel = isAssistantSpeaking ? speakerLevel : micLevel;
  const meterHeights = [0.35, 0.7, 1, 0.75, 0.4].map(w =>
    Math.max(4, Math.round(4 + activeLevel * 10 * w)),
  );

  if (isWebRuntime() && hydrated && !authUser) {
    const showInstallTip = isIosSafariNotInstalled();
    return (
      <div className="app-shell">
        <div className="auth-gate">
          <img className="auth-gate-logo" src="./icon.png" alt="OpenSpeak" />
          <h1 className="auth-gate-title">OpenSpeak</h1>
          <p className="auth-gate-sub">
            Your playful real-time voice language tutor. Sign in to start speaking.
          </p>
          {errorMessage ? (
            <div className="banner error" style={{ margin: 0, width: '100%' }}>
              <span>{errorMessage}</span>
              <button
                className="banner-close"
                onClick={() => setErrorMessage(null)}
                aria-label="Dismiss error"
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ) : null}
          <a className="btn-primary auth-gate-btn" href="/auth/bouncer/login">
            Sign in with Bouncer
          </a>
          {showInstallTip ? (
            <div className="auth-gate-tip">
              Tip: In Safari, tap <strong>Share</strong> → <strong>Add to Home Screen</strong> to
              install OpenSpeak like an app.
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="header">
        <div className="header-left">
          <div className="brand-mark">
            <img className="brand-logo" src="./icon.png" alt="" />
            <span className="brand-title">OpenSpeak</span>
          </div>
          {chat.learningLanguage ? (
            <button
              type="button"
              className={`lang-pill clickable ${
                sessionMode === 'ambient'
                  ? 'ambient'
                  : connectionState === 'connected'
                    ? 'live'
                    : ''
              }`}
              onClick={() => setShowSettings(true)}
              title="Open Learning & Profile"
            >
              <span>{chat.learningLanguage}</span>
              {activeProficiency ? (
                <span className="lang-pill-cefr">· {activeProficiency.cefr}</span>
              ) : null}
            </button>
          ) : null}
        </div>
        <div className="header-actions">
          <button
            className={`icon-btn ${!hasCredentials ? 'highlight' : ''}`}
            onClick={() => setShowSettings(true)}
            title={authUser?.email || 'Settings'}
          >
            {authUser
              ? authUser.email.startsWith('usr_')
                ? 'Account'
                : authUser.email.split('@')[0]
              : !hasCredentials
                ? 'Sign In'
                : 'Settings'}
          </button>
        </div>
      </header>

      {errorMessage ? (
        <div className="banner error">
          <span>{errorMessage}</span>
          <button className="banner-close" onClick={() => setErrorMessage(null)} aria-label="Dismiss error">
            <CloseIcon size={12} />
          </button>
        </div>
      ) : null}

      {hydrated && hasCredentials && !chat.learningLanguage && chat.messages.length === 0 ? (
        <OnboardingStage
          buddyMood={buddyMood}
          activeLevel={activeLevel}
          busy={connectionState === 'connecting'}
          onComplete={handleCompleteOnboarding}
        />
      ) : (
        <>
          <ChatView
            messages={chat.messages}
            connectionState={connectionState}
            sessionMode={sessionMode}
            learningLanguage={chat.learningLanguage}
            hasCredentials={hasCredentials}
            buddyMood={buddyMood}
            activeLevel={activeLevel}
            freshSessionGapMs={config.freshSessionGapMs}
            sessionNow={sessionNow}
            voiceInputMode={voiceInputMode}
            isPttPressed={isPttPressed}
            speakingMessageId={speakingMessageId}
            loadingAudioMessageId={loadingAudioMessageId}
            briefingId={chat.activeBriefing?.id ?? null}
            briefingCreatedAt={chat.activeBriefing?.createdAt ?? null}
            briefingNode={
              chat.activeBriefing ? (
                <BriefingCard
                  briefing={chat.activeBriefing}
                  config={config}
                  apiKey={effectiveApiKey}
                  speakingMessageId={speakingMessageId}
                  loadingAudioMessageId={loadingAudioMessageId}
                  onSpeakPhrase={(id, text, lang) => void handleSpeakTranslation(id, text, lang)}
                  onDiscuss={briefing => void handleDiscussBriefing(briefing)}
                  onListened={handleBriefingListened}
                  onPhraseHold={handleBriefingPhraseHold}
                />
              ) : null
            }
            sceneId={chat.scene?.id ?? null}
            sceneCreatedAt={chat.scene?.createdAt ?? null}
            sceneNode={
              chat.scene ? (
                <SceneStage
                  scene={chat.scene}
                  onSelectItem={handleSelectSceneItem}
                />
              ) : null
            }
            statusBanner={
              isGeneratingBriefing
                ? 'Crafting your story…'
                : isDesigningScene
                  ? 'Designing interactive scene…'
                  : null
            }
            onSpeakTranslation={(id, text, lang) => void handleSpeakTranslation(id, text, lang)}
            onRequestPhraseMap={triggerPhraseMapping}
            onPhraseHold={handleChatPhraseHold}
          />

          <footer className="voice-bar">
            {sessionMode === 'ambient' || chat.ambient.utterances.length > 0 ? (
              <div className="ask-row">
                <input
                  className="ask-input"
                  placeholder={
                    sessionMode === 'ambient'
                      ? 'Ask about what’s playing…'
                      : 'Ask about overheard TV show…'
                  }
                  value={askText}
                  onChange={e => setAskText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      void handleAskAmbient();
                    }
                  }}
                />
                <button
                  className="ask-btn"
                  disabled={!askText.trim() || isAskingAmbient}
                  onClick={() => void handleAskAmbient()}
                >
                  {isAskingAmbient ? '…' : 'Ask'}
                </button>
              </div>
            ) : null}

            {connectionState === 'connected' || connectionState === 'connecting' || sessionMode === 'ambient' ? (
              <div className="meter-strip">
                <span className="meter-label">
                  {sessionMode === 'ambient'
                    ? 'Ambient listening (silent mode · 1h auto-reset)'
                    : connectionState === 'connecting'
                      ? 'Connecting tutor…'
                      : isAssistantSpeaking
                        ? 'Tutor speaking…'
                        : voiceInputMode === 'ptt'
                          ? isPttPressed
                            ? 'Listening… release to send'
                            : 'Ready · Hold to Talk (or Space)'
                          : isMuted
                            ? 'Mic muted'
                            : 'Listening…'}
                </span>
                <div className="meter-bars">
                  {meterHeights.map((h, i) => (
                    <span key={i} className="meter-bar" style={{ height: h }} />
                  ))}
                </div>
              </div>
            ) : null}

            <div className="controls-row">
              {voiceInputMode === 'ptt' && sessionMode !== 'ambient' ? (
                <button
                  type="button"
                  className={`btn-primary ${
                    isPttPressed
                      ? 'live ptt-active'
                      : connectionState === 'connecting'
                        ? 'connecting'
                        : connectionState === 'connected'
                          ? 'ptt-ready'
                          : ''
                  }`}
                  disabled={connectionState === 'connecting'}
                  onPointerDown={e => {
                    e.preventDefault();
                    silentAutoConnectRef.current = false;
                    handlePttStart();
                  }}
                  onPointerUp={() => handlePttStop()}
                  onPointerCancel={() => handlePttStop()}
                >
                  {connectionState === 'connecting'
                    ? 'Connecting…'
                    : connectionState === 'connected'
                      ? isPttPressed
                        ? 'Release to Send'
                        : 'Hold to Talk'
                      : hasCredentials
                        ? 'Hold to Talk'
                        : 'Sign In to Talk'}
                </button>
              ) : (
                <button
                  type="button"
                  className={`btn-primary ${
                    connectionState === 'connected'
                      ? 'live'
                      : connectionState === 'connecting'
                        ? 'connecting'
                        : ''
                  }`}
                  onClick={() => {
                    silentAutoConnectRef.current = false;
                    void handleToggleTalk();
                  }}
                >
                  {connectionState === 'connected'
                    ? 'Stop Talking'
                    : connectionState === 'connecting'
                      ? 'Connecting…'
                      : 'Start Talking'}
                </button>
              )}

              {chat.learningLanguage && authUser && config.tokenServerUrl ? (
                <button
                  type="button"
                  className={`btn-story ${chat.activeBriefing ? 'active' : ''}`}
                  disabled={isGeneratingBriefing}
                  onClick={() => void handleGenerateBriefing()}
                  title="Craft a short personalized listening story"
                >
                  {isGeneratingBriefing ? (
                    <LoadingDotsIcon size={16} />
                  ) : (
                    <>
                      <HeadphonesIcon size={15} />
                      <span>Story</span>
                    </>
                  )}
                </button>
              ) : null}

              {voiceInputMode === 'vad' && connectionState === 'connected' ? (
                <button
                  type="button"
                  className={`btn-mute ${isMuted ? 'muted' : ''}`}
                  onClick={handleToggleMute}
                  title={isMuted ? 'Unmute mic' : 'Mute mic'}
                  aria-label={isMuted ? 'Unmute mic' : 'Mute mic'}
                >
                  {isMuted ? <MicOffIcon size={16} /> : <MicIcon size={16} />}
                </button>
              ) : (
                <button
                  type="button"
                  className={`btn-secondary ${sessionMode === 'ambient' ? 'active' : ''}`}
                  onClick={() => void handleToggleAmbient()}
                >
                  {sessionMode === 'ambient' ? 'Stop Listen' : 'Listen'}
                </button>
              )}
            </div>
          </footer>
        </>
      )}

      {showSettings ? (
        <SettingsModal
          config={config}
          apiKey={storedApiKey}
          chat={chat}
          isCompressing={isCompressing}
          authUser={authUser}
          voiceInputMode={voiceInputMode}
          onChangeVoiceInputMode={handleChangeVoiceInputMode}
          onSignedIn={handleSignedIn}
          onSignOut={handleSignOut}
          onSaveApiKey={handleSaveApiKey}
          onSaveProfile={handleSaveProfile}
          onCompressNow={() => void runCompression(true)}
          onClearChat={handleClearChat}
          onClose={() => setShowSettings(false)}
        />
      ) : null}
    </div>
  );
}
