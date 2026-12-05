import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import {
  API_KEY_SECRET,
  AUTH_TOKEN_SECRET,
  getActiveProficiency,
  OpenSpeakController,
  type VoiceTransportAdapter,
} from '@openspeak/core';
import { BriefingCard } from './src/components/BriefingCard';
import { ChatView } from './src/components/ChatView';
import { SceneStage } from './src/components/SceneStage';
import { ScreenContainer } from './src/components/ScreenContainer';
import { SettingsModal } from './src/components/SettingsModal';
import { VoiceBar } from './src/components/VoiceBar';
import { VoiceBuddy, type BuddyMood } from './src/components/VoiceBuddy';
import { ENV } from './src/config/env';
import { storageBridge } from './src/native/storage';
import { OpenSpeakRealtimeClient } from './src/realtime/client';
import { fonts, theme } from './src/theme';

export default function App() {
  const [showSettings, setShowSettings] = useState(false);

  const { controller, realtimeClient } = useMemo(() => {
    const ctrl = new OpenSpeakController({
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
          return storageBridge.getAuthToken();
        }
        if (key === API_KEY_SECRET) {
          return storageBridge.getApiKey();
        }
        return '';
      },
      setSecret: async (key, value) => {
        if (key === AUTH_TOKEN_SECRET) {
          await storageBridge.setAuthToken(value);
        } else if (key === API_KEY_SECRET) {
          await storageBridge.setApiKey(value);
        }
      },
      log: () => {},
      defaultVoiceInputMode: 'vad',
    });

    const rt = new OpenSpeakRealtimeClient({
      onStateChange: next => ctrl.handleConnectionStateChange(next),
      onServerEvent: ev => ctrl.handleServerEvent(ev),
      onToolCall: tc => ctrl.handleToolCall(tc),
      onMicLevel: mic => {
        const s = ctrl.getSnapshot();
        ctrl.handleLevels(mic, s.speakerLevel, s.isAssistantSpeaking);
      },
      onSpeakerLevel: (speaker, playing) => {
        const s = ctrl.getSnapshot();
        ctrl.handleLevels(s.micLevel, speaker, playing);
      },
      onError: msg => ctrl.handleTransportError(msg),
    });

    const transport: VoiceTransportAdapter = {
      connect: async (cfg, key, ctx) => {
        await rt.connect(cfg, key, ctx);
        return null;
      },
      disconnect: () => rt.disconnect(),
      setMuted: muted => rt.setMuted(muted),
      updateInstructions: (lang, memory, scene, pedagogy) =>
        rt.updateInstructions(lang, memory, scene, pedagogy),
      sendToolOutput: (callId, output, triggerResponse) =>
        rt.sendToolOutput(callId, output, triggerResponse),
      sendSceneItemTapCue: item => rt.notifySceneItemTapped(item),
      sendBriefingDiscussionCue: briefing => rt.sendBriefingDiscussionCue(briefing),
      deleteConversationItem: itemId => rt.deleteItems([itemId]),
    };

    ctrl.attachAdapters(transport);
    return { controller: ctrl, realtimeClient: rt };
  }, []);

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    void controller.boot();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  const {
    config,
    storedApiKey,
    authUser,
    hasCredentials,
    chat,
    connectionState,
    sessionMode,
    isMuted,
    micLevel,
    speakerLevel,
    isAssistantSpeaking,
    isDesigningScene,
    isCompressing,
    isAskingAmbient,
    isGeneratingBriefing,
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
    if (connectionState === 'connected') {
      realtimeClient.sendTextMessage(clean);
      return;
    }
    void controller.toggleTalk();
  };

  return (
    <ScreenContainer>
      <StatusBar barStyle="dark-content" backgroundColor={theme.bg} />

      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.brandRow}>
            <VoiceBuddy mood={buddyMood} level={activeLevel} size={34} />
            <Text style={styles.brand}>OpenSpeak</Text>
            {chat.learningLanguage ? (
              <Pressable
                onPress={() => setShowSettings(true)}
                style={({ pressed }) => [styles.langSticker, pressed && styles.langStickerPressed]}
              >
                <Text numberOfLines={1} style={styles.langStickerText}>
                  {chat.learningLanguage}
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
                <Text style={styles.storyBtnText}>
                  {isGeneratingBriefing ? '…' : 'Story'}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => setShowSettings(true)}
              style={({ pressed }) => [styles.settingsBtn, pressed && styles.settingsBtnPressed]}
            >
              <Text style={styles.settingsBtnText}>
                {authUser
                  ? authUser.email.startsWith('usr_')
                    ? 'Account'
                    : authUser.email.split('@')[0]
                  : 'Sign In'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>

      {isDesigningScene ? (
        <View style={styles.noticeRow}>
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>
              Designing your scene with {config.sceneDesignerModel}…
            </Text>
          </View>
        </View>
      ) : null}

      {isGeneratingBriefing ? (
        <View style={styles.noticeRow}>
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>Crafting your listening story…</Text>
          </View>
        </View>
      ) : null}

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
        briefingId={chat.activeBriefing?.id ?? null}
        briefingCreatedAt={chat.activeBriefing?.createdAt ?? null}
        briefingNode={
          chat.activeBriefing ? (
            <BriefingCard
              briefing={chat.activeBriefing}
              onPhraseHold={(seg, phrase) => controller.capturePhraseFromBriefing(seg, phrase)}
              onDiscuss={briefing => void controller.discussBriefing(briefing)}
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
        onToggleTalk={() => void controller.toggleTalk()}
        onToggleAmbient={() => void controller.toggleAmbient()}
        onToggleMute={() => controller.toggleMute()}
        onSendText={handleSendText}
      />

      {showSettings ? (
        <SettingsModal
          apiKey={storedApiKey}
          chat={chat}
          isCompressing={isCompressing}
          authUser={authUser}
          onSignedIn={(tok, user) => void controller.handleSignedIn(tok, user)}
          onSignOut={() => controller.handleSignOut()}
          onSaveApiKey={nextKey => controller.saveApiKey(nextKey)}
          onSaveProfile={patch => controller.saveProfile(patch)}
          onCompressNow={() => void controller.compressNow(true)}
          onClearChat={() => controller.clearChat()}
          onClose={() => setShowSettings(false)}
        />
      ) : null}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 22,
    paddingVertical: 13,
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
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brand: {
    fontFamily: fonts.display,
    fontSize: 18,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.4,
  },
  langSticker: {
    paddingHorizontal: 11,
    paddingVertical: 4,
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
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  storyBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  storyBtnText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  btnDisabled: {
    opacity: 0.55,
  },
  ambientSticker: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  ambientStickerText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  settingsBtn: {
    paddingHorizontal: 13,
    paddingVertical: 6,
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
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  noticeRow: {
    paddingHorizontal: 22,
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
