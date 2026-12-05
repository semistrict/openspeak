import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import {
  API_KEY_SECRET,
  AUTH_TOKEN_SECRET,
  fetchCurrentUser,
  getActiveProficiency,
  OpenSpeakController,
  type AudioPlaybackAdapter,
  type VoiceTransportAdapter,
} from '@openspeak/core';
import { ChatView } from '../src/components/ChatView';
import { HeadphonesIcon, LoadingDotsIcon } from '../src/components/Icons';
import { SceneStage } from '../src/components/SceneStage';
import { SettingsModal } from '../src/components/SettingsModal';
import { VoiceBar } from '../src/components/VoiceBar';
import { VoiceBuddy, type BuddyMood } from '../src/components/VoiceBuddy';
import { ENV } from '../src/config/env';
import { fonts, theme } from '../src/theme';
import { ExpoRealtimeBridge, type ExpoRealtimeHandle } from './src/ExpoRealtimeBridge';
import { expoStorage } from './src/expoStorage';
import { MobileBriefingCard } from './src/MobileBriefingCard';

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
  const ttsPlayer = useAudioPlayer(null, { updateInterval: 200 });
  const ttsStatus = useAudioPlayerStatus(ttsPlayer);
  const ttsPlayerRef = useRef(ttsPlayer);
  ttsPlayerRef.current = ttsPlayer;
  const ttsEndedCallbackRef = useRef<(() => void) | null>(null);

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
      beginPttTurn: () => bridgeRef.current?.startPushToTalk(),
      endPttTurn: () => bridgeRef.current?.stopPushToTalk(),
      updateInstructions: (lang, memory, scene, pedagogy) =>
        bridgeRef.current?.updateInstructions(lang, memory, scene, pedagogy),
      sendToolOutput: (callId, output) => bridgeRef.current?.sendToolOutput(callId, output),
      sendSceneItemTapCue: item => bridgeRef.current?.notifySceneItemTapped(item),
      sendBriefingDiscussionCue: briefing =>
        bridgeRef.current?.sendBriefingDiscussionCue(briefing),
      deleteConversationItem: itemId => bridgeRef.current?.deleteItems([itemId]),
      startAmbient: async (cfg, apiKey) =>
        (await bridgeRef.current?.startAmbient(cfg, apiKey)) ?? false,
      stopAmbient: () => bridgeRef.current?.stopAmbient(),
    };

    const audio: AudioPlaybackAdapter = {
      play: async (cacheKey, buffer, _contentType, onEnded, onError) => {
        try {
          const cacheFile = new File(Paths.cache, `tts-v3-${hashCacheKey(cacheKey)}.wav`);
          if (!cacheFile.exists || cacheFile.size === 0) {
            cacheFile.create({ intermediates: true, overwrite: true });
            cacheFile.write(new Uint8Array(buffer));
          }
          await setAudioModeAsync({ playsInSilentMode: true });
          ttsEndedCallbackRef.current = onEnded;
          ttsPlayerRef.current.replace({ uri: cacheFile.uri });
          ttsPlayerRef.current.play();
        } catch {
          ttsEndedCallbackRef.current = null;
          onError();
        }
      },
      stop: () => {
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
      controller.dispose();
    };
  }, [controller]);

  // Clear speaking indicator when expo-audio finishes playback
  useEffect(() => {
    if (ttsStatus.didJustFinish) {
      const cb = ttsEndedCallbackRef.current;
      ttsEndedCallbackRef.current = null;
      cb?.();
    }
  }, [ttsStatus.didJustFinish]);

  // Refresh session clock when returning to foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        controller.refreshSessionClock();
      }
    });
    return () => sub.remove();
  }, [controller]);

  // Support magic-link deep-link return (?auth_token=<jwt>) on iOS/Android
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
      return isAssistantSpeaking ? 'speaking' : 'listening';
    }
    return 'idle';
  }, [connectionState, isAssistantSpeaking, isDesigningScene, isGeneratingBriefing, sessionMode]);

  const activeLevel = isAssistantSpeaking ? speakerLevel : micLevel;

  const handleSendText = (text: string) => {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    if (sessionMode === 'ambient') {
      void controller.askAmbient(clean);
      return;
    }
    bridgeRef.current?.sendTextMessage(clean);
  };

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
                  onPress={() => void controller.generateBriefing()}
                  style={({ pressed }) => [
                    styles.storyBtn,
                    isGeneratingBriefing && styles.btnDisabled,
                    pressed && styles.settingsBtnPressed,
                  ]}
                >
                  <View style={styles.storyBtnInner}>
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
              <Pressable onPress={() => controller.dismissError()} hitSlop={8}>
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
                onPhraseHold={(seg, phrase) => controller.capturePhraseFromBriefing(seg, phrase)}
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
              ? 'Crafting your i+1 listening story…'
              : isDesigningScene
                ? `Designing your scene with ${config.sceneDesignerModel}…`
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
          isMuted={isMuted}
          micLevel={micLevel}
          speakerLevel={speakerLevel}
          isAssistantSpeaking={isAssistantSpeaking}
          isAskingAmbient={isAskingAmbient}
          voiceInputMode={voiceInputMode}
          isPttPressed={isPttPressed}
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
      </KeyboardAvoidingView>

      {showSettings ? (
        <SettingsModal
          apiKey={storedApiKey}
          chat={chat}
          isCompressing={isCompressing}
          authUser={authUser}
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
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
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
  storyBtnInner: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  storyBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  btnDisabled: { opacity: 0.55 },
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
  settingsBtnPressed: { borderBottomWidth: 2, transform: [{ translateY: 1.5 }] },
  settingsBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  noticeRow: { paddingHorizontal: 18, paddingTop: 10, alignItems: 'center' },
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
