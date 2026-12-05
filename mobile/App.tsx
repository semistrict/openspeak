import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { mapMessagePhrases } from '../src/agents/phraseMapper';
import { designLearningScene } from '../src/agents/sceneDesigner';
import { ChatView } from '../src/components/ChatView';
import { HeadphonesIcon, LoadingDotsIcon } from '../src/components/Icons';
import { SceneStage } from '../src/components/SceneStage';
import { SettingsModal } from '../src/components/SettingsModal';
import { VoiceBar } from '../src/components/VoiceBar';
import { VoiceBuddy, type BuddyMood } from '../src/components/VoiceBuddy';
import { ENV, normalizeLanguageKey, resolveVoiceForLanguage } from '../src/config/env';
import {
  appendAmbientUtterance,
  askAmbientSubagent,
  compressAmbientContext,
  ensureFreshAmbientContext,
  shouldCompressAmbient,
} from '../src/harness/ambientHarness';
import {
  compressConversationContext,
  detectSessionGap,
  getRecentMessagesForHydration,
  shouldCompress,
} from '../src/harness/contextHarness';
import {
  cefrToMidpoint,
  createEmptyProficiency,
  getActiveProficiency,
} from '../src/pedagogy/proficiency';
import {
  createLexicalItem,
  extractCapturablePhrase,
  normalizePhraseKey,
  recordPhraseLookupLapse,
  selectDueLexicalItems,
} from '../src/pedagogy/srs';
import {
  applyRealtimeEventToMessages,
  type RealtimeServerEvent,
  type RealtimeToolCall,
} from '../src/realtime/protocol';
import { fonts, theme } from '../src/theme';
import {
  captureLexicalItemOnDO,
  clearStateOnDO,
  fetchCurrentUser,
  fetchPedagogyFromDO,
  fetchStateFromDO,
  generateBriefingOnDO,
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
} from '../src/sync/doClient';
import {
  createEmptyAmbientContext,
  EMPTY_CHAT_STATE,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  type ChatMessage,
  type ChatState,
  type ConnectionState,
  type LearnerProfilePatch,
  type LexicalItem,
  type LexicalSource,
  type ListeningBriefing,
  type PedagogyContext,
  type PhraseSegment,
  type SceneItem,
  type SessionMode,
  type VoiceInputMode,
} from '../src/types';
import { ExpoRealtimeBridge, type ExpoRealtimeHandle } from './src/ExpoRealtimeBridge';
import { expoStorage } from './src/expoStorage';
import { MobileBriefingCard } from './src/MobileBriefingCard';

function mergeChatDefaults(raw: ChatState): ChatState {
  const rawProfile = raw.profile;
  return {
    ...EMPTY_CHAT_STATE,
    ...raw,
    profile: {
      ...EMPTY_LEARNER_PROFILE,
      ...(rawProfile ?? {}),
      interests: Array.isArray(rawProfile?.interests) ? rawProfile.interests : [],
      hobbies: Array.isArray(rawProfile?.hobbies) ? rawProfile.hobbies : [],
      goalsByLanguage:
        rawProfile?.goalsByLanguage && typeof rawProfile.goalsByLanguage === 'object'
          ? rawProfile.goalsByLanguage
          : {},
      islands: Array.isArray(rawProfile?.islands) ? rawProfile.islands : [],
    },
    proficiencyByLanguage:
      raw.proficiencyByLanguage && typeof raw.proficiencyByLanguage === 'object'
        ? raw.proficiencyByLanguage
        : {},
    lexicalItems: Array.isArray(raw.lexicalItems) ? raw.lexicalItems : [],
    activeBriefing: raw.activeBriefing ?? null,
    pedagogyVersion: typeof raw.pedagogyVersion === 'number' ? raw.pedagogyVersion : 0,
  };
}

function hasRemoteState(remote: ChatState | null): remote is ChatState {
  if (!remote) {
    return false;
  }
  return (
    remote.messages.length > 0 ||
    remote.learningLanguage !== null ||
    remote.ambient.utterances.length > 0 ||
    (remote.pedagogyVersion ?? 0) > 0 ||
    Object.keys(remote.proficiencyByLanguage ?? {}).length > 0 ||
    (remote.lexicalItems?.length ?? 0) > 0 ||
    (remote.profile?.interests.length ?? 0) > 0 ||
    Boolean(remote.profile?.occupation) ||
    remote.activeBriefing !== null
  );
}

function buildPedagogyContext(
  state: ChatState,
  overrideLanguage?: string | null,
  now = Date.now(),
): PedagogyContext {
  const lang = overrideLanguage !== undefined ? overrideLanguage : state.learningLanguage;
  const langKey = normalizeLanguageKey(lang);
  const proficiency =
    langKey && state.proficiencyByLanguage
      ? (state.proficiencyByLanguage[langKey] ?? null)
      : null;
  const dueLexicalItems = selectDueLexicalItems(
    state.lexicalItems ?? [],
    langKey,
    now,
    ENV.srsPromptLimit,
  );
  const sessionGap = detectSessionGap(state.messages, now, ENV.freshSessionGapMs);
  return {
    profile: state.profile ?? EMPTY_LEARNER_PROFILE,
    proficiency,
    dueLexicalItems,
    activeBriefing: state.activeBriefing ?? null,
    sessionGap,
  };
}

function mergeTagList(existing: string[], additions: string[] | undefined, maxLen: number): string[] {
  if (!additions || additions.length === 0) {
    return existing;
  }
  const seen = new Set(existing.map(v => v.toLowerCase()));
  const next = [...existing];
  for (const raw of additions) {
    const clean = raw.trim();
    if (!clean) {
      continue;
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      next.push(clean);
    }
  }
  return next.slice(0, maxLen);
}

function applyLocalProfilePatch(state: ChatState, patch: LearnerProfilePatch): ChatState {
  const now = Date.now();
  const prevProfile = state.profile ?? EMPTY_LEARNER_PROFILE;
  const langKey = normalizeLanguageKey(patch.languageKey ?? state.learningLanguage);

  const nextInterests = Array.isArray(patch.replaceInterests)
    ? patch.replaceInterests.map(v => v.trim()).filter(Boolean).slice(0, 20)
    : mergeTagList(prevProfile.interests, patch.addInterests, 20);

  const nextHobbies = Array.isArray(patch.replaceHobbies)
    ? patch.replaceHobbies.map(v => v.trim()).filter(Boolean).slice(0, 15)
    : mergeTagList(prevProfile.hobbies, patch.addHobbies, 15);

  const nextGoals: Record<string, string> = {
    ...prevProfile.goalsByLanguage,
    ...(patch.goalsByLanguage ?? {}),
  };
  if (langKey && typeof patch.languageGoal === 'string') {
    const trimmedGoal = patch.languageGoal.trim();
    if (trimmedGoal) {
      nextGoals[langKey] = trimmedGoal;
    } else {
      delete nextGoals[langKey];
    }
  }

  let nextIslands = prevProfile.islands;
  if (patch.addIsland) {
    const islandLang = normalizeLanguageKey(patch.addIsland.languageKey ?? langKey) ?? 'general';
    const slug =
      patch.addIsland.id?.trim() ||
      `island-${patch.addIsland.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 28) || now.toString(36)}`;
    const existingIdx = prevProfile.islands.findIndex(i => i.id === slug);
    const updatedIsland = {
      id: slug,
      languageKey: islandLang,
      title: patch.addIsland.title.trim(),
      topic: patch.addIsland.topic.trim(),
      keyPhrases: patch.addIsland.keyPhrases ?? [],
      readiness: patch.addIsland.readiness ?? ('seed' as const),
      createdAt: existingIdx >= 0 ? (prevProfile.islands[existingIdx]?.createdAt ?? now) : now,
      lastPracticedAt: existingIdx >= 0 ? (prevProfile.islands[existingIdx]?.lastPracticedAt ?? null) : null,
    };
    nextIslands =
      existingIdx >= 0
        ? prevProfile.islands.map((item, idx) => (idx === existingIdx ? updatedIsland : item))
        : [updatedIsland, ...prevProfile.islands].slice(0, 24);
  }

  let nextProficiencies = state.proficiencyByLanguage ?? {};
  if (langKey && patch.selfReportedCefr) {
    const existingProf = nextProficiencies[langKey];
    if (!existingProf) {
      nextProficiencies = {
        ...nextProficiencies,
        [langKey]: createEmptyProficiency(langKey, state.learningLanguage ?? undefined, {
          selfReportedCefr: patch.selfReportedCefr,
          now,
        }),
      };
    } else {
      const seededMid = cefrToMidpoint(patch.selfReportedCefr);
      nextProficiencies = {
        ...nextProficiencies,
        [langKey]:
          existingProf.assessedUserTurns === 0
            ? {
                ...existingProf,
                cefr: patch.selfReportedCefr,
                numericLevel: seededMid,
                confidence: Math.max(existingProf.confidence, 0.25),
                subSkills: {
                  speakingFluency: seededMid,
                  lexicalRange: seededMid,
                  grammarAccuracy: seededMid,
                  listeningComprehension: seededMid,
                  pragmatics: seededMid,
                },
                selfReportedCefr: patch.selfReportedCefr,
                updatedAt: now,
              }
            : {
                ...existingProf,
                selfReportedCefr: patch.selfReportedCefr,
                updatedAt: now,
              },
      };
    }
  }

  return {
    ...state,
    profile: {
      ...prevProfile,
      ...(typeof patch.displayName === 'string' ? { displayName: patch.displayName.trim() } : {}),
      ...(typeof patch.nativeLanguage === 'string'
        ? { nativeLanguage: patch.nativeLanguage.trim() || 'English' }
        : {}),
      ...(typeof patch.occupation === 'string' ? { occupation: patch.occupation.trim() } : {}),
      interests: nextInterests,
      hobbies: nextHobbies,
      goalsByLanguage: nextGoals,
      islands: nextIslands,
      ...(patch.correctionStyle ? { correctionStyle: patch.correctionStyle } : {}),
      updatedAt: now,
    },
    proficiencyByLanguage: nextProficiencies,
  };
}

function upsertLocalLexicalItem(
  items: LexicalItem[],
  input: {
    languageKey: string;
    phrase: string;
    translation: string;
    literal?: string;
    contextSentence?: string;
    source: LexicalSource;
  },
): LexicalItem[] {
  const norm = normalizePhraseKey(input.phrase);
  if (!norm) {
    return items;
  }
  const now = Date.now();
  const idx = items.findIndex(
    item =>
      normalizeLanguageKey(item.languageKey) === input.languageKey &&
      item.normalizedPhrase === norm,
  );
  if (idx >= 0) {
    const existing = items[idx];
    if (!existing) {
      return items;
    }
    const updated = recordPhraseLookupLapse(existing, now);
    return items.map((it, i) => (i === idx ? updated : it));
  }
  const created = createLexicalItem({
    languageKey: input.languageKey,
    phrase: input.phrase,
    translation: input.translation,
    literal: input.literal,
    contextSentence: input.contextSentence,
    source: input.source,
    now,
  });
  return [created, ...items].slice(0, 200);
}

function OpenSpeakMobileApp() {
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
  const [voiceInputMode] = useState<VoiceInputMode>('ptt');
  const [isPttPressed, setIsPttPressed] = useState(false);
  const [sessionNow, setSessionNow] = useState(() => Date.now());
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingAudioMessageId, setLoadingAudioMessageId] = useState<string | null>(null);
  const autoConnectAttemptedRef = useRef(false);
  const translatingInFlightRef = useRef<Set<string>>(new Set());
  const ttsPlayer = useAudioPlayer(null, { updateInterval: 200 });
  const ttsStatus = useAudioPlayerStatus(ttsPlayer);
  const [isAskingAmbient, setIsAskingAmbient] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const effectiveApiKey = storedApiKey.trim() || ENV.apiKey;
  const apiKeyRef = useRef(effectiveApiKey);
  apiKeyRef.current = effectiveApiKey;

  const chatRef = useRef(chat);
  chatRef.current = chat;

  const connectionStateRef = useRef(connectionState);
  connectionStateRef.current = connectionState;

  const mappingInFlightRef = useRef<Set<string>>(new Set());
  const compressingRef = useRef(false);
  const ambientCompressingRef = useRef(false);
  const pedagogyRefreshInFlightRef = useRef(false);
  const pendingBriefingCueRef = useRef<ListeningBriefing | null>(null);
  const bridgeRef = useRef<ExpoRealtimeHandle>(null);
  const syncedMsgDigestRef = useRef<Map<string, string>>(new Map());
  const lastMetaDigestRef = useRef<string>('');

  const pushLiveInstructions = useCallback(
    (state: ChatState, overrideLanguage?: string | null) => {
      if (connectionStateRef.current !== 'connected') {
        return;
      }
      const lang = overrideLanguage !== undefined ? overrideLanguage : state.learningLanguage;
      bridgeRef.current?.updateInstructions(
        lang,
        state.memory,
        state.scene,
        buildPedagogyContext(state, lang),
      );
    },
    [],
  );

  const maybeRefreshPedagogy = useCallback(
    (incomingVersion: number | undefined) => {
      if (
        typeof incomingVersion !== 'number' ||
        incomingVersion <= (chatRef.current.pedagogyVersion ?? 0) ||
        pedagogyRefreshInFlightRef.current ||
        !ENV.tokenServerUrl
      ) {
        return;
      }
      pedagogyRefreshInFlightRef.current = true;
      void (async () => {
        try {
          const snapshot = await fetchPedagogyFromDO(ENV, apiKeyRef.current);
          if (!snapshot) {
            return;
          }
          const nextState: ChatState = {
            ...chatRef.current,
            profile: snapshot.profile,
            proficiencyByLanguage: snapshot.proficiencyByLanguage,
            lexicalItems: snapshot.lexicalItems,
            activeBriefing: chatRef.current.activeBriefing ?? null,
            pedagogyVersion: Math.max(
              chatRef.current.pedagogyVersion ?? 0,
              snapshot.pedagogyVersion,
            ),
          };
          setChat(nextState);
          pushLiveInstructions(nextState);
        } finally {
          pedagogyRefreshInFlightRef.current = false;
        }
      })();
    },
    [pushLiveInstructions],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [loadedKey, loadedAuthToken, loadedChat] = await Promise.all([
        expoStorage.getApiKey(),
        expoStorage.getAuthToken(),
        expoStorage.loadChat(),
      ]);
      if (cancelled) {
        return;
      }
      let verifiedUser: AuthUser | null = null;
      if (ENV.tokenServerUrl && loadedAuthToken) {
        setServerAuthToken(loadedAuthToken);
        verifiedUser = await fetchCurrentUser(ENV, loadedAuthToken);
        if (!verifiedUser) {
          setServerAuthToken('');
          void expoStorage.setAuthToken('');
        }
      }
      if (cancelled) {
        return;
      }
      const keyForRemote = loadedKey.trim() || ENV.apiKey;
      const remoteChat =
        ENV.tokenServerUrl && verifiedUser ? await fetchStateFromDO(ENV, keyForRemote) : null;
      if (cancelled) {
        return;
      }
      const chosen = mergeChatDefaults(hasRemoteState(remoteChat) ? remoteChat : loadedChat);
      const { ambient } = ensureFreshAmbientContext(chosen.ambient, ENV.ambientResetMs);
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
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) {
      return;
    }
    const timer = setTimeout(() => {
      void expoStorage.saveChat(chat);
      if (ENV.tokenServerUrl) {
        const activeLangKey = normalizeLanguageKey(chat.learningLanguage);
        for (const msg of chat.messages) {
          if (msg.status !== 'final' || !msg.text.trim()) {
            continue;
          }
          const digest = `${msg.text}|${msg.phrases?.length ?? 0}|${msg.fullTranslation ?? ''}`;
          if (syncedMsgDigestRef.current.get(msg.id) !== digest) {
            syncedMsgDigestRef.current.set(msg.id, digest);
            void syncMessageToDO(
              ENV,
              msg,
              apiKeyRef.current,
              msg.languageKey ?? activeLangKey,
            ).then(res => {
              if (res.pedagogyVersion !== undefined) {
                maybeRefreshPedagogy(res.pedagogyVersion);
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
            ENV,
            {
              learningLanguage: chat.learningLanguage,
              activeVoice: chat.activeVoice,
              activeScene: chat.scene,
              memory: chat.memory,
            },
            apiKeyRef.current,
          ).then(res => {
            if (res.pedagogyVersion !== undefined) {
              maybeRefreshPedagogy(res.pedagogyVersion);
            }
          });
        }
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [chat, hydrated, maybeRefreshPedagogy]);

  const hasCredentials =
    ENV.tokenServerUrl.length > 0 ? authUser !== null : effectiveApiKey.length > 0;

  const handleSignedIn = useCallback((token: string, user: AuthUser) => {
    setServerAuthToken(token);
    setAuthUser(user);
    void expoStorage.setAuthToken(token);
    void (async () => {
      const remoteChat = await fetchStateFromDO(ENV, apiKeyRef.current);
      if (hasRemoteState(remoteChat)) {
        const merged = mergeChatDefaults(remoteChat);
        const { ambient } = ensureFreshAmbientContext(merged.ambient, ENV.ambientResetMs);
        syncedMsgDigestRef.current.clear();
        for (const m of merged.messages) {
          if (m.status === 'final') {
            syncedMsgDigestRef.current.set(
              m.id,
              `${m.text}|${m.phrases?.length ?? 0}|${m.fullTranslation ?? ''}`,
            );
          }
        }
        setChat({ ...merged, ambient });
      }
    })();
  }, []);

  const handleSignOut = useCallback(() => {
    setServerAuthToken('');
    setAuthUser(null);
    void expoStorage.setAuthToken('');
  }, []);

  // Support magic-link deep-link return (?auth_token=<jwt>) on iPhone
  useEffect(() => {
    if (!ENV.tokenServerUrl) {
      return;
    }
    const handleIncomingUrl = (rawUrl: string | null | undefined) => {
      if (!rawUrl || !rawUrl.includes('auth_token=')) {
        return;
      }
      const match = rawUrl.match(/[?&]auth_token=([^&#]+)/);
      const token = match?.[1] ? decodeURIComponent(match[1]) : '';
      if (!token) {
        return;
      }
      void (async () => {
        const user = await fetchCurrentUser(ENV, token);
        if (user) {
          handleSignedIn(token, user);
          setShowSettings(false);
        }
      })();
    };

    void Linking.getInitialURL().then(handleIncomingUrl);
    const sub = Linking.addEventListener('url', event => handleIncomingUrl(event.url));
    return () => {
      sub.remove();
    };
  }, [handleSignedIn]);

  const triggerPhraseMapping = useCallback((message: ChatMessage) => {
    if (
      !message.text.trim() ||
      message.phrases ||
      mappingInFlightRef.current.has(message.id)
    ) {
      return;
    }
    if (!apiKeyRef.current && !ENV.tokenServerUrl) {
      return;
    }
    mappingInFlightRef.current.add(message.id);
    void (async () => {
      try {
        const mapped = await mapMessagePhrases(
          message.text,
          chatRef.current.learningLanguage,
          ENV,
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
      } catch {
        // Silent background fallback — user can long-press again to retry
      } finally {
        mappingInFlightRef.current.delete(message.id);
      }
    })();
  }, []);

  useEffect(() => {
    if (speakingMessageId && ttsStatus.didJustFinish) {
      setSpeakingMessageId(null);
    }
  }, [speakingMessageId, ttsStatus.didJustFinish]);

  const triggerContextualTranslation = useCallback((message: ChatMessage) => {
    const lang = chatRef.current.learningLanguage;
    const trimmed = message.text.trim();
    if (
      message.role !== 'user' ||
      message.status !== 'final' ||
      !trimmed ||
      trimmed.startsWith('[Scene ') ||
      trimmed.startsWith('[Tapped scene ') ||
      trimmed.startsWith('[Briefing ') ||
      !lang ||
      message.contextualTranslation ||
      !ENV.tokenServerUrl ||
      translatingInFlightRef.current.has(message.id)
    ) {
      return;
    }
    translatingInFlightRef.current.add(message.id);
    void (async () => {
      try {
        const result = await translateUserTurnOnDO(
          ENV,
          { messageId: message.id, text: message.text, language: lang },
          apiKeyRef.current,
        );
        if (result) {
          setChat(prev => ({
            ...prev,
            messages: prev.messages.map(m =>
              m.id === message.id ? { ...m, contextualTranslation: result } : m,
            ),
          }));
        }
      } catch {
        // Silent background fallback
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
      if (speakingMessageId === messageId) {
        try {
          ttsPlayer.pause();
        } catch {
          // ignore
        }
        setSpeakingMessageId(null);
        return;
      }
      const resolvedLang = language || chatRef.current.learningLanguage || 'English';
      const activeCefr = getActiveProficiency(chatRef.current)?.cefr;
      let hash = 2166136261;
      const keyStr = `v3|${resolvedLang.toLowerCase()}|${activeCefr ?? ''}|${clean}`;
      for (let i = 0; i < keyStr.length; i += 1) {
        hash ^= keyStr.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const cacheFile = new File(Paths.cache, `tts-v3-${(hash >>> 0).toString(36)}.wav`);

      try {
        setLoadingAudioMessageId(messageId);
        if (!cacheFile.exists || cacheFile.size === 0) {
          const { buffer } = await synthesizeSpeechOnDO(
            ENV,
            { text: clean, language: resolvedLang, cefr: activeCefr },
            apiKeyRef.current,
          );
          cacheFile.create({ intermediates: true, overwrite: true });
          cacheFile.write(new Uint8Array(buffer));
        }
        await setAudioModeAsync({ playsInSilentMode: true });
        ttsPlayer.replace({ uri: cacheFile.uri });
        ttsPlayer.play();
        setLoadingAudioMessageId(null);
        setSpeakingMessageId(messageId);
      } catch (err) {
        setLoadingAudioMessageId(null);
        setSpeakingMessageId(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not play translation audio.',
        );
      }
    },
    [speakingMessageId, ttsPlayer],
  );

  // Background bidirectional phrase mapping for finalized messages
  useEffect(() => {
    if (!hydrated || !hasCredentials) {
      return;
    }
    const unmapped = chat.messages.filter(
      m => m.status === 'final' && m.text.trim().length > 0 && !m.phrases,
    );
    // Map newest unmapped messages first (up to 3 at a time)
    for (const msg of unmapped.slice(-3)) {
      triggerPhraseMapping(msg);
    }
  }, [chat.messages, hasCredentials, hydrated, triggerPhraseMapping]);

  const runCompression = useCallback(async (force = false) => {
    if (compressingRef.current) {
      return;
    }
    if (!apiKeyRef.current && !ENV.tokenServerUrl) {
      return;
    }
    const current = chatRef.current;
    if (!force && !shouldCompress(current, ENV)) {
      return;
    }
    compressingRef.current = true;
    setIsCompressing(true);
    try {
      const result = await compressConversationContext(current, ENV, apiKeyRef.current, force);
      if (result) {
        const nextState: ChatState = { ...chatRef.current, memory: result.memory };
        setChat(prev => ({ ...prev, memory: result.memory }));
        if (connectionStateRef.current === 'connected') {
          bridgeRef.current?.updateInstructions(
            current.learningLanguage,
            result.memory,
            current.scene,
            buildPedagogyContext(nextState),
          );
          if (result.supersededItemIds.length > 0) {
            bridgeRef.current?.deleteItems(result.supersededItemIds);
          }
        }
      }
    } catch {
      // Keep running smoothly if background compression fails
    } finally {
      compressingRef.current = false;
      setIsCompressing(false);
    }
  }, []);

  // Auto-trigger context compression harness as conversation grows
  useEffect(() => {
    if (!hydrated || !hasCredentials) {
      return;
    }
    if (shouldCompress(chat, ENV)) {
      void runCompression(false);
    }
  }, [chat, hasCredentials, hydrated, runCompression]);

  // Auto-compress long ambient TV sessions in the background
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
          ENV,
          apiKeyRef.current,
        );
        if (compressed) {
          setChat(prev => ({ ...prev, ambient: compressed }));
        }
      } catch {
        // Ignore background ambient compression errors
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
    const { ambient, utterance } = appendAmbientUtterance(
      chatRef.current.ambient,
      clean,
      ENV.ambientResetMs,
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
    if (ENV.tokenServerUrl) {
      void syncAmbientUtteranceToDO(ENV, utterance, apiKeyRef.current);
    }
  }, []);

  const captureStealthLexicalItem = useCallback(
    (input: {
      phrase: string;
      translation: string;
      literal?: string;
      contextSentence?: string;
      source: LexicalSource;
    }) => {
      const langKey = normalizeLanguageKey(chatRef.current.learningLanguage);
      if (!langKey || !input.phrase.trim() || !input.translation.trim()) {
        return;
      }
      const nextLexical = upsertLocalLexicalItem(chatRef.current.lexicalItems ?? [], {
        ...input,
        languageKey: langKey,
      });
      const optimisticState: ChatState = {
        ...chatRef.current,
        lexicalItems: nextLexical,
      };
      setChat(prev => ({
        ...prev,
        lexicalItems: upsertLocalLexicalItem(prev.lexicalItems ?? [], {
          ...input,
          languageKey: langKey,
        }),
      }));
      pushLiveInstructions(optimisticState);

      if (ENV.tokenServerUrl) {
        void captureLexicalItemOnDO(
          ENV,
          {
            languageKey: langKey,
            phrase: input.phrase,
            translation: input.translation,
            literal: input.literal,
            contextSentence: input.contextSentence,
            source: input.source,
          },
          apiKeyRef.current,
        ).then(result => {
          if (!result) {
            return;
          }
          setChat(prev => {
            const list = prev.lexicalItems ?? [];
            const exists = list.some(
              it =>
                it.id === result.item.id ||
                (normalizeLanguageKey(it.languageKey) === result.item.languageKey &&
                  it.normalizedPhrase === result.item.normalizedPhrase),
            );
            const merged = exists
              ? list.map(it =>
                  it.id === result.item.id ||
                  (normalizeLanguageKey(it.languageKey) === result.item.languageKey &&
                    it.normalizedPhrase === result.item.normalizedPhrase)
                    ? result.item
                    : it,
                )
              : [result.item, ...list].slice(0, 200);
            return {
              ...prev,
              lexicalItems: merged,
              pedagogyVersion: Math.max(
                prev.pedagogyVersion ?? 0,
                result.pedagogyVersion ?? 0,
              ),
            };
          });
        });
      }
    },
    [pushLiveInstructions],
  );

  const handlePhraseHold = useCallback(
    (message: ChatMessage, segment: PhraseSegment) => {
      const captured = extractCapturablePhrase(
        segment,
        message.text,
        chatRef.current.learningLanguage,
      );
      if (!captured) {
        return;
      }
      captureStealthLexicalItem({ ...captured, source: 'phrase_hold' });
    },
    [captureStealthLexicalItem],
  );

  const handleBriefingPhraseHold = useCallback(
    (segmentText: string, segment: PhraseSegment) => {
      const captured = extractCapturablePhrase(
        segment,
        segmentText,
        chatRef.current.learningLanguage,
      );
      if (!captured) {
        return;
      }
      captureStealthLexicalItem({ ...captured, source: 'briefing_hold' });
    },
    [captureStealthLexicalItem],
  );

  const handleSaveProfile = useCallback(
    async (patch: LearnerProfilePatch) => {
      const optimisticState = applyLocalProfilePatch(chatRef.current, patch);
      setChat(prev => applyLocalProfilePatch(prev, patch));
      pushLiveInstructions(optimisticState);

      if (ENV.tokenServerUrl) {
        const remote = await patchLearnerProfileOnDO(ENV, patch, apiKeyRef.current);
        if (remote) {
          const syncedState: ChatState = {
            ...chatRef.current,
            profile: remote.profile,
            proficiencyByLanguage:
              remote.proficiencyByLanguage ?? chatRef.current.proficiencyByLanguage ?? {},
            pedagogyVersion: Math.max(
              chatRef.current.pedagogyVersion ?? 0,
              remote.pedagogyVersion ?? 0,
            ),
          };
          setChat(prev => ({
            ...prev,
            profile: remote.profile,
            proficiencyByLanguage:
              remote.proficiencyByLanguage ?? prev.proficiencyByLanguage ?? {},
            pedagogyVersion: Math.max(prev.pedagogyVersion ?? 0, remote.pedagogyVersion ?? 0),
          }));
          pushLiveInstructions(syncedState);
        }
      }
    },
    [pushLiveInstructions],
  );

  const handleGenerateBriefing = useCallback(
    async (opts?: {
      language?: string;
      topic?: string;
      seriesTag?: string;
      islandId?: string;
    }): Promise<ListeningBriefing | null> => {
      if (!ENV.tokenServerUrl || !authUser) {
        setErrorMessage('Sign in to your Cloudflare Account in Settings to generate listening stories.');
        return null;
      }
      const targetLanguage = opts?.language || chatRef.current.learningLanguage;
      if (!targetLanguage) {
        setErrorMessage('Pick a language first by talking with OpenSpeak.');
        return null;
      }
      const langKey = normalizeLanguageKey(targetLanguage);
      const profile = chatRef.current.profile ?? EMPTY_LEARNER_PROFILE;
      const matchingIsland = langKey
        ? profile.islands.find(i => normalizeLanguageKey(i.languageKey) === langKey)
        : undefined;
      const defaultTopic =
        opts?.topic || matchingIsland?.topic || profile.interests[0] || undefined;

      setIsGeneratingBriefing(true);
      setErrorMessage(null);
      try {
        const briefing = await generateBriefingOnDO(
          ENV,
          {
            language: targetLanguage,
            languageKey: langKey ?? undefined,
            topic: defaultTopic,
            seriesTag: opts?.seriesTag,
            islandId: opts?.islandId ?? matchingIsland?.id,
          },
          apiKeyRef.current,
        );
        const nextState: ChatState = {
          ...chatRef.current,
          activeBriefing: briefing,
        };
        setChat(prev => ({ ...prev, activeBriefing: briefing }));
        pushLiveInstructions(nextState);
        return briefing;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not generate listening story.';
        setErrorMessage(msg);
        return null;
      } finally {
        setIsGeneratingBriefing(false);
      }
    },
    [authUser, pushLiveInstructions],
  );

  const handleBriefingListened = useCallback(
    (briefing: ListeningBriefing) => {
      const now = Date.now();
      setChat(prev =>
        prev.activeBriefing?.id === briefing.id
          ? {
              ...prev,
              activeBriefing: {
                ...prev.activeBriefing,
                listenedAt: prev.activeBriefing.listenedAt ?? now,
              },
            }
          : prev,
      );
      if (ENV.tokenServerUrl) {
        void markBriefingListenedOnDO(ENV, briefing.id, apiKeyRef.current).then(res => {
          if (res.pedagogyVersion !== undefined) {
            maybeRefreshPedagogy(res.pedagogyVersion);
          }
        });
      }
    },
    [maybeRefreshPedagogy],
  );

  const handleToolCall = useCallback(
    (toolCall: RealtimeToolCall) => {
      const bridge = bridgeRef.current;
      if (!bridge) {
        return;
      }

      if (toolCall.name === 'set_learning_language') {
        const nextLanguage = toolCall.args.language;
        const nextVoice = resolveVoiceForLanguage(nextLanguage, ENV);
        const prevVoice =
          chatRef.current.activeVoice ||
          resolveVoiceForLanguage(chatRef.current.learningLanguage, ENV);

        const nextSnapshot: ChatState = {
          ...chatRef.current,
          learningLanguage: nextLanguage,
          activeVoice: nextVoice,
        };
        setChat(prev => ({
          ...prev,
          learningLanguage: nextLanguage,
          activeVoice: nextVoice,
        }));

        const nextPedagogy = buildPedagogyContext(nextSnapshot, nextLanguage);

        if (nextVoice !== prevVoice && connectionStateRef.current === 'connected') {
          // Reconnect seamlessly with the native non-English voice + hydrated context
          const recent = getRecentMessagesForHydration(nextSnapshot, ENV);
          bridge.sendToolOutput(
            toolCall.callId,
            { status: 'ok', learningLanguage: nextLanguage, switchingVoiceTo: nextVoice },
            false,
          );
          setTimeout(() => {
            void bridge
              .connect(ENV, apiKeyRef.current, {
                learningLanguage: nextLanguage,
                memory: nextSnapshot.memory,
                scene: nextSnapshot.scene,
                recentMessages: recent,
                voiceOverride: nextVoice,
                pedagogy: nextPedagogy,
              })
              .then(resolved => {
                if (resolved) {
                  setChat(prev => ({ ...prev, activeVoice: resolved }));
                }
              });
          }, 200);
        } else {
          // Immediately lock instructions to "ONLY speak <nextLanguage>" for native accent
          bridge.updateInstructions(
            nextLanguage,
            nextSnapshot.memory,
            nextSnapshot.scene,
            nextPedagogy,
          );
          bridge.sendToolOutput(toolCall.callId, {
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
              ENV,
              apiKeyRef.current,
            );
            setChat(prev => ({ ...prev, scene }));
            bridge.sendToolOutput(toolCall.callId, {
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
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Failed to create scene.';
            setErrorMessage(msg);
            bridge.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
          } finally {
            setIsDesigningScene(false);
          }
        })();
        return;
      }

      if (toolCall.name === 'interact_scene_item') {
        const { itemId, action, animation } = toolCall.args;
        const matchedItem = chatRef.current.scene?.items.find(i => i.id === itemId);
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
        if (action === 'mark_learned' && matchedItem) {
          captureStealthLexicalItem({
            phrase: matchedItem.targetWord,
            translation: matchedItem.translation,
            literal: matchedItem.phonetic || undefined,
            contextSentence: matchedItem.examplePhrase || undefined,
            source: 'scene_item',
          });
        }
        bridge.sendToolOutput(toolCall.callId, { status: 'updated', itemId, action }, false);
        return;
      }

      if (toolCall.name === 'update_learner_profile') {
        const langKey = normalizeLanguageKey(chatRef.current.learningLanguage) ?? undefined;
        const patch: LearnerProfilePatch = {
          ...toolCall.args,
          ...(langKey ? { languageKey: langKey } : {}),
        };
        const updatedState = applyLocalProfilePatch(chatRef.current, patch);
        setChat(prev => applyLocalProfilePatch(prev, patch));
        pushLiveInstructions(updatedState);

        void (async () => {
          try {
            if (ENV.tokenServerUrl) {
              const remote = await patchLearnerProfileOnDO(ENV, patch, apiKeyRef.current);
              if (remote) {
                const syncedState: ChatState = {
                  ...chatRef.current,
                  profile: remote.profile,
                  proficiencyByLanguage:
                    remote.proficiencyByLanguage ?? chatRef.current.proficiencyByLanguage ?? {},
                  pedagogyVersion: Math.max(
                    chatRef.current.pedagogyVersion ?? 0,
                    remote.pedagogyVersion ?? 0,
                  ),
                };
                setChat(prev => ({
                  ...prev,
                  profile: remote.profile,
                  proficiencyByLanguage:
                    remote.proficiencyByLanguage ?? prev.proficiencyByLanguage ?? {},
                  pedagogyVersion: Math.max(
                    prev.pedagogyVersion ?? 0,
                    remote.pedagogyVersion ?? 0,
                  ),
                }));
                pushLiveInstructions(syncedState);
              }
            }
            const nextProfile = updatedState.profile ?? EMPTY_LEARNER_PROFILE;
            bridge.sendToolOutput(
              toolCall.callId,
              {
                status: 'saved',
                occupation: nextProfile.occupation,
                interests: nextProfile.interests,
                correctionStyle: nextProfile.correctionStyle,
              },
              true,
            );
          } catch {
            bridge.sendToolOutput(toolCall.callId, { status: 'saved' }, true);
          }
        })();
        return;
      }

      if (toolCall.name === 'generate_listening_briefing') {
        setIsGeneratingBriefing(true);
        setErrorMessage(null);
        const targetLanguage =
          toolCall.args.language || chatRef.current.learningLanguage || 'English';
        void (async () => {
          try {
            const briefing = await generateBriefingOnDO(
              ENV,
              {
                language: targetLanguage,
                languageKey: normalizeLanguageKey(targetLanguage) ?? undefined,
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
            pushLiveInstructions(nextState);
            bridge.sendToolOutput(toolCall.callId, {
              status: 'ready',
              id: briefing.id,
              title: briefing.title,
              topic: briefing.topic,
              targetCefr: briefing.targetCefr,
              comprehensionPrompt: briefing.comprehensionPrompt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Failed to generate listening story.';
            setErrorMessage(msg);
            bridge.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
          } finally {
            setIsGeneratingBriefing(false);
          }
        })();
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
              ENV,
              apiKeyRef.current,
            );
            bridge.sendToolOutput(toolCall.callId, { status: 'ok', answer });
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Ambient lookup failed.';
            bridge.sendToolOutput(toolCall.callId, { status: 'error', message: msg });
          }
        })();
      }
    },
    [captureStealthLexicalItem, pushLiveInstructions],
  );

  const buddyMood: BuddyMood =
    isDesigningScene || isGeneratingBriefing || isAskingAmbient || connectionState === 'connecting'
      ? 'thinking'
      : isAssistantSpeaking
        ? 'speaking'
        : sessionMode === 'ambient'
          ? 'listening'
          : connectionState === 'connected'
            ? voiceInputMode === 'ptt'
              ? isPttPressed
                ? 'listening'
                : 'idle'
              : 'listening'
            : 'idle';

  const activeLevel = isAssistantSpeaking ? speakerLevel : isMuted ? 0 : micLevel;

  const connectVoiceSession = useCallback(() => {
    const bridge = bridgeRef.current;
    if (!bridge || !hasCredentials) {
      return;
    }
    if (connectionStateRef.current === 'connected' || connectionStateRef.current === 'connecting') {
      return;
    }
    if (sessionMode === 'ambient') {
      bridge.stopAmbient();
    }
    const now = Date.now();
    setSessionNow(now);
    setErrorMessage(null);
    setIsMuted(false);
    setIsPttPressed(false);
    setSessionMode('talk');
    const current = chatRef.current;
    const pedCtx = buildPedagogyContext(current, undefined, now);
    const recent = getRecentMessagesForHydration(current, ENV, now);
    void bridge
      .connect(ENV, effectiveApiKey, {
        learningLanguage: current.learningLanguage,
        memory: current.memory,
        scene: current.scene,
        recentMessages: recent,
        voiceOverride: current.activeVoice,
        pedagogy: pedCtx,
        voiceInputMode,
      })
      .then(resolvedVoice => {
        if (resolvedVoice) {
          setChat(prev => ({ ...prev, activeVoice: resolvedVoice }));
        }
      });
  }, [effectiveApiKey, hasCredentials, sessionMode, voiceInputMode]);

  // Auto-connect automatically when the mobile app opens & hydrates (in PTT standby)
  useEffect(() => {
    if (!hydrated || !hasCredentials || sessionMode === 'ambient') {
      return;
    }
    if (autoConnectAttemptedRef.current) {
      return;
    }
    autoConnectAttemptedRef.current = true;
    connectVoiceSession();
  }, [connectVoiceSession, hasCredentials, hydrated, sessionMode]);

  // Refresh fresh-session boundary when returning to foreground after hours away
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        const now = Date.now();
        setSessionNow(now);
        if (connectionStateRef.current === 'connected') {
          const current = chatRef.current;
          bridgeRef.current?.updateInstructions(
            current.learningLanguage,
            current.memory,
            current.scene,
            buildPedagogyContext(current, undefined, now),
          );
        }
      }
    });
    return () => sub.remove();
  }, []);

  const handlePttStart = useCallback(() => {
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    if (connectionStateRef.current !== 'connected') {
      connectVoiceSession();
      return;
    }
    setIsPttPressed(true);
    bridgeRef.current?.startPushToTalk();
  }, [connectVoiceSession, hasCredentials]);

  const handlePttStop = useCallback(() => {
    setIsPttPressed(false);
    bridgeRef.current?.stopPushToTalk();
  }, []);

  const handleToggleTalk = useCallback(() => {
    const bridge = bridgeRef.current;
    if (!bridge) {
      return;
    }
    if (sessionMode === 'ambient') {
      bridge.stopAmbient();
      setSessionMode('idle');
    }
    if (connectionState === 'connected' || connectionState === 'connecting') {
      bridge.disconnect();
      setSessionMode('idle');
      setIsPttPressed(false);
      return;
    }
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    connectVoiceSession();
  }, [connectVoiceSession, connectionState, hasCredentials, sessionMode]);

  const handleDiscussBriefing = useCallback(
    (briefing: ListeningBriefing) => {
      handleBriefingListened(briefing);
      const bridge = bridgeRef.current;
      if (!bridge) {
        return;
      }
      if (connectionStateRef.current === 'connected') {
        bridge.sendBriefingDiscussionCue(briefing);
        return;
      }
      if (!hasCredentials) {
        setShowSettings(true);
        return;
      }
      if (sessionMode === 'ambient') {
        bridge.stopAmbient();
      }
      pendingBriefingCueRef.current = briefing;
      setErrorMessage(null);
      setIsMuted(false);
      setSessionMode('talk');
      const current = chatRef.current;
      const recent = getRecentMessagesForHydration(current, ENV);
      void bridge
        .connect(ENV, effectiveApiKey, {
          learningLanguage: current.learningLanguage,
          memory: current.memory,
          scene: current.scene,
          recentMessages: recent,
          voiceOverride: current.activeVoice,
          pedagogy: buildPedagogyContext(current),
        })
        .then(resolvedVoice => {
          if (resolvedVoice) {
            setChat(prev => ({ ...prev, activeVoice: resolvedVoice }));
          }
        });
    },
    [effectiveApiKey, handleBriefingListened, hasCredentials, sessionMode],
  );

  const handleToggleAmbient = useCallback(() => {
    const bridge = bridgeRef.current;
    if (!bridge) {
      return;
    }
    if (sessionMode === 'ambient') {
      bridge.stopAmbient();
      setSessionMode('idle');
      return;
    }
    if (connectionState === 'connected' || connectionState === 'connecting') {
      bridge.disconnect();
    }
    if (!hasCredentials) {
      setShowSettings(true);
      return;
    }
    setErrorMessage(null);
    // Reset ambient context if > 1 hour has passed since last overheard speech
    setChat(prev => {
      const { ambient } = ensureFreshAmbientContext(prev.ambient, ENV.ambientResetMs);
      return { ...prev, ambient };
    });
    void bridge.startAmbient(ENV, effectiveApiKey).then(started => {
      setSessionMode(started ? 'ambient' : 'idle');
    });
  }, [connectionState, effectiveApiKey, hasCredentials, sessionMode]);

  const handleToggleMute = useCallback(() => {
    setIsMuted(prev => {
      const next = !prev;
      bridgeRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const handleSendText = useCallback(
    (text: string) => {
      if (sessionMode === 'ambient') {
        const now = Date.now();
        const userMsg: ChatMessage = {
          id: `u-amb-${now}`,
          role: 'user',
          text,
          createdAt: now,
          status: 'final',
        };
        setChat(prev => ({ ...prev, messages: [...prev.messages, userMsg] }));
        setIsAskingAmbient(true);
        void (async () => {
          try {
            const answer = await askAmbientSubagent(
              text,
              chatRef.current.ambient,
              chatRef.current.learningLanguage,
              ENV,
              apiKeyRef.current,
            );
            const reply: ChatMessage = {
              id: `a-amb-${Date.now()}`,
              role: 'assistant',
              text: answer,
              createdAt: Date.now(),
              status: 'final',
            };
            setChat(prev => ({ ...prev, messages: [...prev.messages, reply] }));
          } catch (error) {
            setErrorMessage(
              error instanceof Error ? error.message : 'Failed to ask ambient sub-agent.',
            );
          } finally {
            setIsAskingAmbient(false);
          }
        })();
        return;
      }

      bridgeRef.current?.sendTextMessage(text);
    },
    [sessionMode],
  );

  const handleSelectSceneItem = useCallback(
    (item: SceneItem) => {
      setChat(prev => {
        if (!prev.scene) {
          return prev;
        }
        return {
          ...prev,
          scene: {
            ...prev.scene,
            items: prev.scene.items.map(existing =>
              existing.id === item.id
                ? {
                    ...existing,
                    state: existing.state === 'learned' ? 'learned' : 'highlighted',
                  }
                : existing.state === 'highlighted'
                  ? { ...existing, state: 'idle' }
                  : existing,
            ),
          },
        };
      });
      if (connectionState === 'connected') {
        bridgeRef.current?.notifySceneItemTapped(item);
      }
    },
    [connectionState],
  );

  const handleSaveApiKey = useCallback((nextApiKey: string) => {
    setStoredApiKey(nextApiKey);
    void expoStorage.setApiKey(nextApiKey);
  }, []);

  const handleClearChat = useCallback(() => {
    if (connectionState === 'connected' || connectionState === 'connecting') {
      bridgeRef.current?.disconnect();
    }
    if (sessionMode === 'ambient') {
      bridgeRef.current?.stopAmbient();
    }
    setSessionMode('idle');
    syncedMsgDigestRef.current.clear();
    if (ENV.tokenServerUrl) {
      void clearStateOnDO(ENV, apiKeyRef.current);
      void resetAmbientOnDO(ENV, apiKeyRef.current);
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

  const activeProficiency = getActiveProficiency(chat);

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />

      <ExpoRealtimeBridge
        ref={bridgeRef}
        onStateChange={state => {
          setConnectionState(state);
          if (state === 'connected') {
            setErrorMessage(null);
            if (pendingBriefingCueRef.current) {
              const queued = pendingBriefingCueRef.current;
              pendingBriefingCueRef.current = null;
              bridgeRef.current?.sendBriefingDiscussionCue(queued);
            }
          }
          if (state === 'disconnected' || state === 'error') {
            pendingBriefingCueRef.current = null;
            setIsMuted(false);
            setSessionMode(prev => (prev === 'talk' ? 'idle' : prev));
          }
        }}
        onServerEvent={handleServerEvent}
        onToolCall={handleToolCall}
        onAmbientTranscript={handleAmbientTranscript}
        onMicLevel={setMicLevel}
        onSpeakerLevel={(level, playing) => {
          setSpeakerLevel(level);
          setIsAssistantSpeaking(playing);
        }}
        onError={setErrorMessage}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.header}>
          <View style={styles.headerInner}>
            <View style={styles.brandRow}>
              <VoiceBuddy mood={buddyMood} level={activeLevel} size={32} />
              <Text style={styles.brand}>OpenSpeak</Text>
              {chat.learningLanguage ? (
                <Pressable
                  onPress={() => setShowSettings(true)}
                  style={({ pressed }) => [styles.langSticker, pressed && styles.langStickerPressed]}
                >
                  <Text numberOfLines={1} style={styles.langStickerText}>
                    ✦ {chat.learningLanguage}
                    {activeProficiency ? ` · ${activeProficiency.cefr}` : ''}
                  </Text>
                </Pressable>
              ) : null}
              {sessionMode === 'ambient' ? (
                <View style={styles.ambientSticker}>
                  <Text style={styles.ambientStickerText}>Ambient</Text>
                </View>
              ) : null}
            </View>

            <View style={styles.headerActions}>
              {chat.learningLanguage ? (
                <Pressable
                  disabled={isGeneratingBriefing}
                  onPress={() => {
                    void handleGenerateBriefing();
                  }}
                  style={({ pressed }) => [
                    styles.storyBtn,
                    isGeneratingBriefing && styles.btnDisabled,
                    pressed && styles.settingsBtnPressed,
                  ]}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <HeadphonesIcon size={13} color={theme.ink} />
                    {isGeneratingBriefing ? (
                      <LoadingDotsIcon size={12} color={theme.ink} />
                    ) : (
                      <Text style={styles.storyBtnText}>Story</Text>
                    )}
                  </View>
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => setShowSettings(true)}
                style={({ pressed }) => [styles.settingsBtn, pressed && styles.settingsBtnPressed]}
              >
                <Text style={styles.settingsBtnText}>Settings</Text>
              </Pressable>
            </View>
          </View>
        </View>

        {errorMessage ? (
          <View style={styles.noticeRow}>
            <View style={styles.errorPill}>
              <Text style={styles.errorText}>{errorMessage}</Text>
              <Pressable onPress={() => setErrorMessage(null)} hitSlop={8}>
                <Text style={styles.errorDismiss}>✕</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <ChatView
          messages={chat.messages}
          connectionState={connectionState}
          sessionMode={sessionMode}
          learningLanguage={chat.learningLanguage}
          hasCredentials={hasCredentials}
          buddyMood={buddyMood}
          activeLevel={activeLevel}
          freshSessionGapMs={ENV.freshSessionGapMs}
          sessionNow={sessionNow}
          voiceInputMode={voiceInputMode}
          isPttPressed={isPttPressed}
          speakingMessageId={speakingMessageId}
          loadingAudioMessageId={loadingAudioMessageId}
          briefingId={chat.activeBriefing?.id ?? null}
          briefingCreatedAt={chat.activeBriefing?.createdAt ?? null}
          briefingNode={
            chat.activeBriefing ? (
              <MobileBriefingCard
                briefing={chat.activeBriefing}
                config={ENV}
                apiKey={effectiveApiKey}
                onListened={handleBriefingListened}
                speakingMessageId={speakingMessageId}
                loadingAudioMessageId={loadingAudioMessageId}
                onSpeakPhrase={(id, text, lang) => {
                  void handleSpeakTranslation(id, text, lang);
                }}
                onPhraseHold={handleBriefingPhraseHold}
                onDiscuss={handleDiscussBriefing}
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
              ? 'Crafting your i+1 listening story…'
              : isDesigningScene
                ? `Designing your scene with ${ENV.sceneDesignerModel}…`
                : null
          }
          onSpeakTranslation={(id, text, lang) => {
            void handleSpeakTranslation(id, text, lang);
          }}
          onRequestPhraseMap={triggerPhraseMapping}
          onPhraseHold={handlePhraseHold}
        />

        <VoiceBar
          connectionState={connectionState}
          sessionMode={sessionMode}
          isMuted={isMuted}
          micLevel={micLevel}
          speakerLevel={speakerLevel}
          isAssistantSpeaking={isAssistantSpeaking}
          isAskingAmbient={isAskingAmbient}
          voiceInputMode={voiceInputMode}
          isPttPressed={isPttPressed}
          onPttStart={handlePttStart}
          onPttStop={handlePttStop}
          onToggleTalk={handleToggleTalk}
          onToggleAmbient={handleToggleAmbient}
          onToggleMute={handleToggleMute}
          onSendText={handleSendText}
        />
      </KeyboardAvoidingView>

      {showSettings ? (
        <SettingsModal
          apiKey={storedApiKey}
          chat={chat}
          isCompressing={isCompressing}
          authUser={authUser}
          onSignedIn={handleSignedIn}
          onSignOut={handleSignOut}
          onSaveApiKey={handleSaveApiKey}
          onSaveProfile={handleSaveProfile}
          onCompressNow={() => {
            void runCompression(true);
          }}
          onClearChat={handleClearChat}
          onPasteFromClipboard={() => Clipboard.getStringAsync()}
          onClose={() => setShowSettings(false)}
        />
      ) : null}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <OpenSpeakMobileApp />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.bg,
  },
  flex: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
    backgroundColor: theme.surface,
  },
  headerInner: {
    width: '100%',
    maxWidth: 660,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brand: {
    fontFamily: fonts.display,
    fontSize: 16,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.4,
  },
  langSticker: {
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 2,
    borderBottomWidth: 3,
    borderColor: theme.ink,
    transform: [{ rotate: '-2deg' }],
    flexShrink: 1,
  },
  langStickerPressed: {
    borderBottomWidth: 2,
    transform: [{ rotate: '-2deg' }, { translateY: 1 }],
  },
  langStickerText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  storyBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5.5,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  storyBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  btnDisabled: {
    opacity: 0.55,
  },
  ambientSticker: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  ambientStickerText: {
    fontFamily: fonts.display,
    fontSize: 10.5,
    fontWeight: '800',
    color: theme.ink,
  },
  settingsBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5.5,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  settingsBtnPressed: {
    borderBottomWidth: 2,
    transform: [{ translateY: 1.5 }],
  },
  settingsBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  noticeRow: {
    paddingHorizontal: 18,
    paddingTop: 10,
    alignItems: 'center',
  },
  noticePill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 2,
    borderColor: theme.ink,
  },
  noticeText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  errorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 14,
    backgroundColor: theme.dangerSoft,
    borderWidth: 2,
    borderColor: theme.ink,
    maxWidth: 660,
  },
  errorText: {
    fontFamily: fonts.body,
    fontSize: 12,
    fontWeight: '600',
    color: theme.danger,
    flexShrink: 1,
  },
  errorDismiss: {
    fontSize: 12,
    fontWeight: '800',
    color: theme.danger,
  },
});
