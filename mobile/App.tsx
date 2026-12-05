import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  API_KEY_SECRET,
  AUTH_TOKEN_SECRET,
  fetchCurrentUser,
  getActiveProficiency,
  OpenSpeakController,
  resolveVoiceForLanguage,
  type AudioPlaybackAdapter,
  type VoiceTransportAdapter,
} from '@openspeak/core';
import { ChatView } from '../src/components/ChatView';
import { OnboardingStage } from '../src/components/OnboardingStage';
import { SceneStage } from '../src/components/SceneStage';
import { SettingsModal } from '../src/components/SettingsModal';
import { VoiceBar } from '../src/components/VoiceBar';
import { VoiceBuddy, type BuddyMood } from '../src/components/VoiceBuddy';
import { ENV } from '../src/config/env';
import { fonts, theme } from '../src/theme';
import { ExpoRealtimeBridge, type ExpoRealtimeHandle } from './src/ExpoRealtimeBridge';
import { expoStorage } from './src/expoStorage';
import { MobileBriefingCard } from './src/MobileBriefingCard';

const APP_ICON = require('./assets/icon.png');

function hashCacheKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function OpenSpeakMobileApp() {
  const [showSettings, setShowSettings] = useState(false);
  const bridgeRef = useRef<ExpoRealtimeHandle>(null);
  const ttsPlayer = useAudioPlayer(null, { updateInterval: 100 });
  const ttsPlayerRef = useRef(ttsPlayer);
  ttsPlayerRef.current = ttsPlayer;
  const ttsEndedCallbackRef = useRef<(() => void) | null>(null);
  const ttsActiveUriRef = useRef<string | null>(null);
  const ttsSawPlayingRef = useRef(false);
  const ttsPlayStartedAtRef = useRef(0);
  const ttsFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const controller = useMemo(
    () =>
      new OpenSpeakController({
        getEnv: async () => ({
          OPENAI_API_KEY: ENV.apiKey,
          OPENSPEAK_TOKEN_SERVER_URL: ENV.tokenServerUrl,
          OPENAI_API_BASE_URL: ENV.apiBaseUrl,
          OPENAI_REALTIME_WS_URL: ENV.realtimeWsUrl,
          OPENAI_REALTIME_MODEL: ENV.realtimeModel,
          OPENAI_REALTIME_VOICE: ENV.realtimeVoice,
          OPENAI_TRANSCRIPTION_MODEL: ENV.transcriptionModel,
          OPENAI_SCENE_DESIGNER_MODEL: ENV.sceneDesignerModel,
          OPENAI_PHRASE_MAPPER_MODEL: ENV.phraseMapperModel,
          OPENAI_TTS_MODEL: ENV.ttsModel,
        }),
        getSecret: async key => {
          if (key === AUTH_TOKEN_SECRET) {
            return expoStorage.getAuthToken();
          }
          if (key === API_KEY_SECRET) {
            return expoStorage.getApiKey();
          }
          return '';
        },
        setSecret: async (key, value) => {
          if (key === AUTH_TOKEN_SECRET) {
            await expoStorage.setAuthToken(value);
          } else if (key === API_KEY_SECRET) {
            await expoStorage.setApiKey(value);
          }
        },
        log: () => {},
        supportsPtt: true,
        defaultVoiceInputMode: 'ptt',
      }),
    [],
  );

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    const transport: VoiceTransportAdapter = {
      connect: async (cfg, apiKey, ctx) =>
        (await bridgeRef.current?.connect(cfg, apiKey, ctx)) ?? null,
      disconnect: () => bridgeRef.current?.disconnect(),
      setMuted: muted => bridgeRef.current?.setMuted(muted),
      setVoiceInputMode: mode => {
        const snap = controller.getSnapshot();
        const resolvedVoice =
          snap.chat.activeVoice ||
          resolveVoiceForLanguage(snap.chat.learningLanguage, snap.config);
        bridgeRef.current?.setVoiceInputMode(
          mode,
          snap.config,
          {
            learningLanguage: snap.chat.learningLanguage,
            memory: snap.chat.memory,
            scene: snap.chat.scene,
            recentMessages: snap.chat.messages.slice(-6),
            voiceOverride: snap.chat.activeVoice,
            voiceInputMode: mode,
          },
          resolvedVoice,
        );
      },
      beginPttTurn: () => bridgeRef.current?.startPushToTalk(),
      endPttTurn: () => bridgeRef.current?.stopPushToTalk(),
      updateInstructions: (lang, memory, scene, pedagogy) =>
        bridgeRef.current?.updateInstructions(lang, memory, scene, pedagogy),
      sendToolOutput: (callId, output, triggerResponse) =>
        bridgeRef.current?.sendToolOutput(callId, output, triggerResponse),
      requestResponse: () => bridgeRef.current?.requestResponse(),
      sendSceneItemTapCue: item => bridgeRef.current?.notifySceneItemTapped(item),
      sendBriefingDiscussionCue: briefing =>
        bridgeRef.current?.sendBriefingDiscussionCue(briefing),
      sendWelcomeGreetingCue: (lang, cefr) =>
        bridgeRef.current?.sendWelcomeGreetingCue(lang, cefr),
      deleteConversationItem: itemId => bridgeRef.current?.deleteItems([itemId]),
      startAmbient: async (cfg, apiKey) =>
        (await bridgeRef.current?.startAmbient(cfg, apiKey)) ?? false,
      stopAmbient: () => bridgeRef.current?.stopAmbient(),
    };

    const clearTtsTimer = () => {
      if (ttsFallbackTimerRef.current) {
        clearTimeout(ttsFallbackTimerRef.current);
        ttsFallbackTimerRef.current = null;
      }
    };

    const finishTtsPlayback = () => {
      clearTtsTimer();
      ttsSawPlayingRef.current = false;
      const cb = ttsEndedCallbackRef.current;
      ttsEndedCallbackRef.current = null;
      cb?.();
    };

    const statusSub = ttsPlayerRef.current.addListener('playbackStatusUpdate', status => {
      if (!ttsEndedCallbackRef.current) {
        return;
      }
      if (status.playing) {
        ttsSawPlayingRef.current = true;
        return;
      }
      if (
        (status.didJustFinish &&
          (ttsSawPlayingRef.current || Date.now() - ttsPlayStartedAtRef.current > 250)) ||
        (ttsSawPlayingRef.current &&
          status.duration > 0 &&
          status.currentTime >= status.duration - 0.08)
      ) {
        finishTtsPlayback();
      }
    });

    const audio: AudioPlaybackAdapter = {
      play: async (cacheKey, buffer, _contentType, onEnded, onError) => {
        try {
          clearTtsTimer();
          ttsSawPlayingRef.current = false;
          ttsEndedCallbackRef.current = null;
          const cacheFile = new File(Paths.cache, `tts-v3-${hashCacheKey(cacheKey)}.wav`);
          if (!cacheFile.exists || cacheFile.size === 0) {
            cacheFile.create({ intermediates: true, overwrite: true });
            await cacheFile.write(new Uint8Array(buffer));
          }
          await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
          const player = ttsPlayerRef.current;
          if (ttsActiveUriRef.current === cacheFile.uri) {
            await player.seekTo(0).catch(() => {});
          } else {
            ttsActiveUriRef.current = cacheFile.uri;
            await new Promise<void>(resolve => {
              let done = false;
              const finish = () => {
                if (done) {
                  return;
                }
                done = true;
                clearTimeout(loadTimer);
                loadSub.remove();
                resolve();
              };
              const loadTimer = setTimeout(finish, 1500);
              const loadSub = player.addListener('playbackStatusUpdate', st => {
                if (st.isLoaded) {
                  finish();
                }
              });
              player.replace({ uri: cacheFile.uri });
              if (player.isLoaded) {
                finish();
              }
            });
            await player.seekTo(0).catch(() => {});
          }
          ttsPlayStartedAtRef.current = Date.now();
          ttsEndedCallbackRef.current = onEnded;
          player.play();
          // Safety net in case iOS AVPlayer finishes a short clip without emitting didJustFinish
          const estimatedMs = Math.max(1200, Math.ceil(Math.max(0, buffer.byteLength - 44) / 48) + 1200);
          ttsFallbackTimerRef.current = setTimeout(() => {
            if (ttsEndedCallbackRef.current === onEnded) {
              finishTtsPlayback();
            }
          }, estimatedMs);
        } catch {
          clearTtsTimer();
          ttsSawPlayingRef.current = false;
          ttsEndedCallbackRef.current = null;
          onError();
        }
      },
      stop: () => {
        clearTtsTimer();
        ttsSawPlayingRef.current = false;
        ttsEndedCallbackRef.current = null;
        try {
          ttsPlayerRef.current.pause();
        } catch {
          // ignore
        }
      },
    };

    controller.attachAdapters(transport, audio);
    void controller.boot();
    return () => {
      clearTtsTimer();
      statusSub.remove();
      controller.dispose();
    };
  }, [controller]);

  // Refresh session clock when returning to foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        controller.refreshSessionClock();
      }
    });
    return () => sub.remove();
  }, [controller]);

  // Support magic-link / Bouncer deep-link return (?auth_token=<jwt>) on iOS/Android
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
          controller.handleSignedIn(token, user);
          setShowSettings(false);
        }
      })();
    };

    void Linking.getInitialURL().then(handleIncomingUrl);
    const sub = Linking.addEventListener('url', event => handleIncomingUrl(event.url));
    return () => sub.remove();
  }, [controller]);

  const {
    hydrated,
    config,
    storedApiKey,
    effectiveApiKey,
    authUser,
    hasCredentials,
    chat,
    connectionState,
    sessionMode,
    voiceInputMode,
    isMuted,
    isPttPressed,
    micLevel,
    speakerLevel,
    isAssistantSpeaking,
    sessionNow,
    isDesigningScene,
    isCompressing,
    isAskingAmbient,
    isGeneratingBriefing,
    speakingMessageId,
    loadingAudioMessageId,
    errorMessage,
  } = state;

  const activeProficiency = useMemo(() => getActiveProficiency(chat), [chat]);

  const buddyMood: BuddyMood = useMemo(() => {
    if (isDesigningScene || isGeneratingBriefing || connectionState === 'connecting') {
      return 'thinking';
    }
    if (sessionMode === 'ambient') {
      return 'listening';
    }
    if (connectionState === 'connected') {
      if (isAssistantSpeaking) {
        return 'speaking';
      }
      return voiceInputMode === 'ptt' ? (isPttPressed ? 'listening' : 'idle') : 'listening';
    }
    return 'idle';
  }, [
    connectionState,
    isAssistantSpeaking,
    isDesigningScene,
    isGeneratingBriefing,
    isPttPressed,
    sessionMode,
    voiceInputMode,
  ]);

  const activeLevel = isAssistantSpeaking ? speakerLevel : micLevel;

  const handleSendText = (text: string) => {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    if (sessionMode === 'ambient' || chat.ambient.utterances.length > 0) {
      void controller.askAmbient(clean);
      return;
    }
    bridgeRef.current?.sendTextMessage(clean);
  };

  const accountButtonLabel = authUser
    ? authUser.email.startsWith('usr_')
      ? 'Account'
      : authUser.email.split('@')[0] || 'Account'
    : !hasCredentials
      ? 'Sign In'
      : 'Settings';

  const showAuthGate = hydrated && Boolean(config.tokenServerUrl) && !authUser;
  const showOnboarding =
    hydrated && hasCredentials && !chat.learningLanguage && chat.messages.length === 0;

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />

      <ExpoRealtimeBridge
        ref={bridgeRef}
        onStateChange={next => controller.handleConnectionStateChange(next)}
        onServerEvent={ev => controller.handleServerEvent(ev)}
        onToolCall={tc => controller.handleToolCall(tc)}
        onAmbientTranscript={text => controller.handleAmbientTranscript(text)}
        onMicLevel={mic => {
          const s = controller.getSnapshot();
          controller.handleLevels(mic, s.speakerLevel, s.isAssistantSpeaking);
        }}
        onSpeakerLevel={(speaker, playing) => {
          const s = controller.getSnapshot();
          controller.handleLevels(s.micLevel, speaker, playing);
        }}
        onError={msg => controller.handleTransportError(msg)}
      />

      {showAuthGate ? (
        <View style={styles.authGate}>
          <Image source={APP_ICON} style={styles.authGateLogo} />
          <Text style={styles.authGateTitle}>OpenSpeak</Text>
          <Text style={styles.authGateSub}>
            Your playful real-time voice language tutor. Sign in to start speaking.
          </Text>
          {errorMessage ? (
            <View style={styles.errorPill}>
              <Text style={styles.errorText}>{errorMessage}</Text>
              <Pressable onPress={() => controller.dismissError()} hitSlop={8}>
                <Text style={styles.errorDismiss}>✕</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            onPress={() => setShowSettings(true)}
            style={({ pressed }) => [styles.authGateBtn, pressed && styles.settingsBtnPressed]}
          >
            <Text style={styles.authGateBtnText}>Sign in with Bouncer</Text>
          </Pressable>
        </View>
      ) : (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.header}>
            <View style={styles.headerInner}>
              <View style={styles.brandRow}>
                <Image source={APP_ICON} style={styles.brandLogo} />
                <Text style={styles.brand}>OpenSpeak</Text>
                {chat.learningLanguage ? (
                  <Pressable
                    onPress={() => setShowSettings(true)}
                    style={({ pressed }) => [
                      styles.langSticker,
                      sessionMode === 'ambient'
                        ? styles.langStickerAmbient
                        : connectionState === 'connected'
                          ? styles.langStickerLive
                          : null,
                      pressed && styles.langStickerPressed,
                    ]}
                  >
                    <Text numberOfLines={1} style={styles.langStickerText}>
                      {chat.learningLanguage}
                      {activeProficiency ? ` · ${activeProficiency.cefr}` : ''}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <Pressable
                onPress={() => setShowSettings(true)}
                style={({ pressed }) => [
                  styles.settingsBtn,
                  !hasCredentials && styles.settingsBtnHighlight,
                  pressed && styles.settingsBtnPressed,
                ]}
              >
                <Text numberOfLines={1} style={styles.settingsBtnText}>
                  {accountButtonLabel}
                </Text>
              </Pressable>
            </View>
          </View>

          {errorMessage ? (
            <View style={styles.noticeRow}>
              <View style={styles.errorPill}>
                <Text style={styles.errorText}>{errorMessage}</Text>
                <Pressable onPress={() => controller.dismissError()} hitSlop={8}>
                  <Text style={styles.errorDismiss}>✕</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {showOnboarding ? (
            <OnboardingStage
              buddyMood={buddyMood}
              activeLevel={activeLevel}
              busy={connectionState === 'connecting'}
              onComplete={(lang, cefr) => void controller.completeOnboarding(lang, cefr)}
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
                    <MobileBriefingCard
                      briefing={chat.activeBriefing}
                      config={config}
                      apiKey={effectiveApiKey}
                      onListened={b => controller.markBriefingListened(b.id)}
                      speakingMessageId={speakingMessageId}
                      loadingAudioMessageId={loadingAudioMessageId}
                      onSpeakPhrase={(id, text, lang) => {
                        void controller.speakText(id, text, lang);
                      }}
                      onPhraseHold={(seg, phrase) =>
                        controller.capturePhraseFromBriefing(seg, phrase)
                      }
                      onDiscuss={b => void controller.discussBriefing(b)}
                    />
                  ) : null
                }
                sceneId={chat.scene?.id ?? null}
                sceneCreatedAt={chat.scene?.createdAt ?? null}
                sceneNode={
                  chat.scene ? (
                    <SceneStage
                      scene={chat.scene}
                      onSelectItem={item => controller.selectSceneItem(item)}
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
                onSpeakTranslation={(id, text, lang) => {
                  void controller.speakText(id, text, lang);
                }}
                onRequestPhraseMap={msg => controller.requestPhraseMap(msg)}
                onPhraseHold={(msg, seg) => controller.capturePhraseFromChat(msg, seg)}
              />

              <VoiceBar
                connectionState={connectionState}
                sessionMode={sessionMode}
                hasCredentials={hasCredentials}
                isMuted={isMuted}
                micLevel={micLevel}
                speakerLevel={speakerLevel}
                isAssistantSpeaking={isAssistantSpeaking}
                isAskingAmbient={isAskingAmbient}
                hasAmbientHistory={chat.ambient.utterances.length > 0}
                voiceInputMode={voiceInputMode}
                isPttPressed={isPttPressed}
                canGenerateStory={Boolean(
                  chat.learningLanguage && authUser && config.tokenServerUrl,
                )}
                hasActiveBriefing={Boolean(chat.activeBriefing)}
                isGeneratingBriefing={isGeneratingBriefing}
                onGenerateBriefing={() => void controller.generateBriefing()}
                onPttStart={() => {
                  if (!controller.startPtt()) {
                    setShowSettings(true);
                  }
                }}
                onPttStop={() => controller.stopPtt()}
                onToggleTalk={() => {
                  if (!hasCredentials) {
                    setShowSettings(true);
                    return;
                  }
                  void controller.toggleTalk();
                }}
                onToggleAmbient={() => {
                  if (!hasCredentials) {
                    setShowSettings(true);
                    return;
                  }
                  void controller.toggleAmbient();
                }}
                onToggleMute={() => controller.toggleMute()}
                onSendText={handleSendText}
              />
            </>
          )}
        </KeyboardAvoidingView>
      )}

      {showSettings ? (
        <SettingsModal
          apiKey={storedApiKey}
          chat={chat}
          isCompressing={isCompressing}
          authUser={authUser}
          voiceInputMode={voiceInputMode}
          onChangeVoiceInputMode={mode => controller.setVoiceInputMode(mode)}
          onSignedIn={(token, user) => {
            controller.handleSignedIn(token, user);
            setShowSettings(false);
          }}
          onSignOut={() => controller.handleSignOut()}
          onSaveApiKey={key => controller.saveApiKey(key)}
          onSaveProfile={patch => controller.saveProfile(patch)}
          onCompressNow={() => void controller.compressNow(true)}
          onClearChat={() => controller.clearChat()}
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
  root: { flex: 1, backgroundColor: theme.bg },
  flex: { flex: 1 },
  authGate: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 14,
  },
  authGateLogo: {
    width: 78,
    height: 78,
    borderRadius: 22,
    borderWidth: 2.5,
    borderColor: theme.ink,
  },
  authGateTitle: {
    fontFamily: fonts.display,
    fontSize: 28,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.6,
  },
  authGateSub: {
    fontFamily: fonts.body,
    fontSize: 15,
    color: theme.inkSoft,
    textAlign: 'center',
    lineHeight: 21,
    maxWidth: 300,
  },
  authGateBtn: {
    marginTop: 8,
    width: '100%',
    maxWidth: 300,
    paddingVertical: 15,
    paddingHorizontal: 22,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  authGateBtnText: {
    fontFamily: fonts.display,
    fontSize: 16,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  header: {
    paddingHorizontal: 14,
    paddingVertical: 10,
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
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  brandLogo: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  brand: {
    fontFamily: fonts.display,
    fontSize: 17,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.4,
  },
  langSticker: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 2,
    borderBottomWidth: 3,
    borderColor: theme.ink,
    flexShrink: 1,
  },
  langStickerLive: {
    backgroundColor: theme.mintSoft,
  },
  langStickerAmbient: {
    backgroundColor: theme.cobaltSoft,
  },
  langStickerPressed: {
    borderBottomWidth: 2,
    transform: [{ translateY: 1 }],
  },
  langStickerText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  settingsBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    maxWidth: 130,
  },
  settingsBtnHighlight: {
    backgroundColor: theme.sun,
  },
  settingsBtnPressed: { borderBottomWidth: 2, transform: [{ translateY: 1.5 }] },
  settingsBtnText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  noticeRow: { paddingHorizontal: 16, paddingTop: 10, alignItems: 'center' },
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
  errorDismiss: { fontSize: 12, fontWeight: '800', color: theme.danger },
});
