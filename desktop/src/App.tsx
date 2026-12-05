import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  getActiveProficiency,
  OpenSpeakController,
  type AudioPlaybackAdapter,
  type VoiceInputMode,
  type VoiceTransportAdapter,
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

function createWebAudioPlaybackAdapter(): AudioPlaybackAdapter & { dispose(): void } {
  let activeAudio: HTMLAudioElement | null = null;
  const blobUrls = new Map<string, string>();
  return {
    async play(cacheKey, buffer, contentType, onEnded, onError) {
      if (activeAudio) {
        activeAudio.pause();
        activeAudio = null;
      }
      let url = blobUrls.get(cacheKey);
      if (!url) {
        url = URL.createObjectURL(new Blob([buffer], { type: contentType }));
        blobUrls.set(cacheKey, url);
      }
      const audio = new Audio(url);
      activeAudio = audio;
      audio.onended = () => {
        if (activeAudio === audio) {
          onEnded();
        }
      };
      audio.onerror = () => {
        if (activeAudio === audio) {
          onError();
        }
      };
      await audio.play();
    },
    stop() {
      if (activeAudio) {
        activeAudio.pause();
        activeAudio.currentTime = 0;
        activeAudio = null;
      }
    },
    dispose() {
      this.stop();
      for (const url of blobUrls.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrls.clear();
    },
  };
}

export function App() {
  const [showSettings, setShowSettings] = useState(false);
  const [askText, setAskText] = useState('');
  const showSettingsRef = useRef(showSettings);
  showSettingsRef.current = showSettings;

  const { controller, audioAdapter } = useMemo(() => {
    const ctrl = new OpenSpeakController({
      getEnv: () => window.openspeak.getEnv(),
      getSecret: key => window.openspeak.getSecret(key),
      setSecret: async (key, val) => {
        await window.openspeak.setSecret(key, val);
      },
      log: (tag, msg) => {
        void window.openspeak.log(tag, msg);
      },
      loadVoiceInputMode: () => loadSavedVoiceInputMode('ptt'),
      saveVoiceInputMode: mode => {
        try {
          window.localStorage.setItem(VOICE_MODE_STORAGE_KEY, mode);
        } catch {
          // ignore
        }
      },
      consumeAuthCallback: () => consumeBouncerCallbackHash(),
      isWebRuntime: isWebRuntime(),
      supportsPtt: true,
      defaultVoiceInputMode: 'ptt',
    });

    const rt = new DesktopRealtimeClient({
      onStateChange: next => ctrl.handleConnectionStateChange(next),
      onServerEvent: ev => ctrl.handleServerEvent(ev),
      onToolCall: tc => ctrl.handleToolCall(tc),
      onLevels: (mic, speaker, speaking) => ctrl.handleLevels(mic, speaker, speaking),
      onError: msg => ctrl.handleTransportError(msg),
    });

    const amb = new DesktopAmbientListener({
      onTranscript: text => ctrl.handleAmbientTranscript(text),
      onMicLevel: level => ctrl.handleLevels(level, 0, false),
      onError: msg => ctrl.handleTransportError(msg),
    });

    const transport: VoiceTransportAdapter = {
      connect: (cfg, key, ctx) => rt.connect(cfg, key, ctx),
      disconnect: () => rt.disconnect(),
      setMuted: muted => rt.setMuted(muted),
      setVoiceInputMode: mode => {
        const snap = ctrl.getSnapshot().chat;
        rt.setVoiceInputMode(
          mode,
          snap.learningLanguage,
          snap.memory,
          snap.scene,
          snap.activeVoice,
        );
      },
      beginPttTurn: () => {
        rt.startPushToTalk();
      },
      endPttTurn: () => rt.stopPushToTalk(),
      updateInstructions: (lang, memory, scene, pedagogy) =>
        rt.updateInstructions(lang, memory, scene, pedagogy),
      sendToolOutput: (callId, output, triggerResponse) =>
        rt.sendToolOutput(callId, output, triggerResponse),
      requestResponse: () => rt.sendEvent({ type: 'response.create' }),
      sendSceneItemTapCue: item => rt.sendSceneTapCue(item),
      sendBriefingDiscussionCue: briefing => rt.sendBriefingDiscussionCue(briefing),
      sendWelcomeGreetingCue: (lang, cefr) => rt.sendWelcomeGreetingCue(lang, cefr),
      deleteConversationItem: itemId => rt.deleteItems([itemId]),
      startAmbient: (cfg, key) => amb.start(cfg, key),
      stopAmbient: () => amb.stop(),
    };

    const audio = createWebAudioPlaybackAdapter();
    ctrl.attachAdapters(transport, audio);
    return { controller: ctrl, audioAdapter: audio };
  }, []);

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    void controller.boot();
    return () => {
      controller.dispose();
      audioAdapter.dispose();
    };
  }, [audioAdapter, controller]);

  // Keep fresh-session boundary live when returning to an open window hours later
  useEffect(() => {
    const refresh = () => controller.refreshSessionClock();
    window.addEventListener('focus', refresh);
    const interval = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearInterval(interval);
    };
  }, [controller]);

  // Hold Spacebar for Push-to-Talk when no input field is focused
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) {
        return false;
      }
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const snap = controller.getSnapshot();
      if (
        e.code !== 'Space' ||
        e.repeat ||
        snap.voiceInputMode !== 'ptt' ||
        showSettingsRef.current ||
        isTypingTarget(e.target)
      ) {
        return;
      }
      e.preventDefault();
      if (!controller.startPtt()) {
        setShowSettings(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && controller.getSnapshot().isPttPressed) {
        e.preventDefault();
        controller.stopPtt();
      }
    };
    const onBlur = () => {
      if (controller.getSnapshot().isPttPressed) {
        controller.stopPtt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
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

  const handleAskAmbientSubmit = async () => {
    const q = askText.trim();
    if (!q) {
      return;
    }
    setAskText('');
    await controller.askAmbient(q);
  };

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
                onClick={() => controller.dismissError()}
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
          <button
            className="banner-close"
            onClick={() => controller.dismissError()}
            aria-label="Dismiss error"
          >
            <CloseIcon size={12} />
          </button>
        </div>
      ) : null}

      {hydrated && hasCredentials && !chat.learningLanguage && chat.messages.length === 0 ? (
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
                <BriefingCard
                  briefing={chat.activeBriefing}
                  config={config}
                  apiKey={effectiveApiKey}
                  speakingMessageId={speakingMessageId}
                  loadingAudioMessageId={loadingAudioMessageId}
                  onSpeakPhrase={(id, text, lang) => void controller.speakText(id, text, lang)}
                  onDiscuss={briefing => void controller.discussBriefing(briefing)}
                  onListened={briefing => controller.markBriefingListened(briefing.id)}
                  onPhraseHold={(seg, phrase) => controller.capturePhraseFromBriefing(seg, phrase)}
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
            onSpeakTranslation={(id, text, lang) => void controller.speakText(id, text, lang)}
            onRequestPhraseMap={msg => controller.requestPhraseMap(msg)}
            onPhraseHold={(msg, seg) => controller.capturePhraseFromChat(msg, seg)}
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
                      void handleAskAmbientSubmit();
                    }
                  }}
                />
                <button
                  className="ask-btn"
                  disabled={!askText.trim() || isAskingAmbient}
                  onClick={() => void handleAskAmbientSubmit()}
                >
                  {isAskingAmbient ? '…' : 'Ask'}
                </button>
              </div>
            ) : null}

            {connectionState === 'connected' ||
            connectionState === 'connecting' ||
            sessionMode === 'ambient' ? (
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
                    if (!controller.startPtt()) {
                      setShowSettings(true);
                    }
                  }}
                  onPointerUp={() => controller.stopPtt()}
                  onPointerCancel={() => controller.stopPtt()}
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
                  onClick={() => void controller.toggleTalk()}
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
                  onClick={() => void controller.generateBriefing()}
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
                  onClick={() => controller.toggleMute()}
                  title={isMuted ? 'Unmute mic' : 'Mute mic'}
                  aria-label={isMuted ? 'Unmute mic' : 'Mute mic'}
                >
                  {isMuted ? <MicOffIcon size={16} /> : <MicIcon size={16} />}
                </button>
              ) : (
                <button
                  type="button"
                  className={`btn-secondary ${sessionMode === 'ambient' ? 'active' : ''}`}
                  onClick={() => void controller.toggleAmbient()}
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
          onChangeVoiceInputMode={mode => controller.setVoiceInputMode(mode)}
          onSignedIn={(tok, user) => void controller.handleSignedIn(tok, user)}
          onSignOut={() => controller.handleSignOut()}
          onSaveApiKey={nextKey => controller.saveApiKey(nextKey)}
          onSaveProfile={patch => controller.saveProfile(patch)}
          onCompressNow={() => void controller.compressNow(true)}
          onClearChat={() => controller.clearChat()}
          onClose={() => setShowSettings(false)}
        />
      ) : null}
    </div>
  );
}
