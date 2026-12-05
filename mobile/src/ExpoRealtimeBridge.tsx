import { requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { forwardRef, useImperativeHandle, useRef, type ComponentType, type Ref } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import {
  buildHydrationEvents,
  buildInstructions,
  createRealtimeSessionOnDO,
  getCefrVadEagerness,
  getCefrVadSilenceMs,
  getServerAuthToken,
  parseRealtimeEvent,
  parseToolCallEvent,
  REALTIME_TOOLS,
  resolveVoiceForLanguage,
  type CefrLevel,
  type ChatMessage,
  type ConnectionState,
  type ConversationMemory,
  type LearningScene,
  type ListeningBriefing,
  type ModelEnvConfig,
  type PedagogyContext,
  type RealtimeServerEvent,
  type RealtimeToolCall,
  type SceneItem,
  type VoiceInputMode,
} from '@openspeak/core';

export interface ExpoConnectContext {
  learningLanguage: string | null;
  memory: ConversationMemory;
  scene: LearningScene | null;
  recentMessages: ChatMessage[];
  voiceOverride?: string | null;
  pedagogy?: PedagogyContext | null;
  voiceInputMode?: VoiceInputMode;
}

export interface ExpoRealtimeHandle {
  connect(config: ModelEnvConfig, apiKey: string, context: ExpoConnectContext): Promise<string | null>;
  disconnect(): void;
  startAmbient(config: ModelEnvConfig, apiKey: string): Promise<boolean>;
  stopAmbient(): void;
  startPushToTalk(): void;
  stopPushToTalk(): void;
  setVoiceInputMode(
    mode: VoiceInputMode,
    config: ModelEnvConfig,
    context: ExpoConnectContext,
    resolvedVoice: string,
  ): void;
  updateInstructions(
    learningLanguage: string | null,
    memory: ConversationMemory,
    scene: LearningScene | null,
    pedagogy?: PedagogyContext | null,
  ): void;
  deleteItems(itemIds: string[]): void;
  setMuted(muted: boolean): void;
  sendTextMessage(text: string): void;
  sendToolOutput(callId: string, output: Record<string, unknown>, triggerResponse?: boolean): void;
  requestResponse(): void;
  notifySceneItemTapped(item: SceneItem): void;
  sendBriefingDiscussionCue(briefing: ListeningBriefing): void;
  sendWelcomeGreetingCue(language: string, cefr: CefrLevel): void;
}

interface ExpoRealtimeBridgeProps {
  onStateChange: (state: ConnectionState) => void;
  onServerEvent: (event: RealtimeServerEvent) => void;
  onToolCall: (toolCall: RealtimeToolCall) => void;
  onAmbientTranscript: (text: string) => void;
  onMicLevel: (level: number) => void;
  onSpeakerLevel: (level: number, playing: boolean) => void;
  onError: (message: string) => void;
}

interface ClientSecretResponse {
  value?: string;
  client_secret?: { value?: string };
}

type BridgeMessage =
  | { kind: 'ready' }
  | { kind: 'state'; state: ConnectionState }
  | { kind: 'sdpOffer'; requestId: number; sdp: string }
  | { kind: 'event'; raw: string }
  | { kind: 'ambientTranscript'; text: string }
  | { kind: 'levels'; mic: number; speaker: number; speaking: boolean }
  | { kind: 'error'; message: string };

const WEBRTC_BRIDGE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;background:transparent;">
<script>
(function() {
  var pc = null;
  var dc = null;
  var localStream = null;
  var remoteAudio = null;
  var audioCtx = null;
  var meterTimer = null;
  var micAnalyser = null;
  var remoteAnalyser = null;
  var isMuted = false;
  var voiceInputMode = 'ptt';
  var pttActive = false;
  var pttStartedAt = 0;
  var pttReleaseTimer = null;

  // Ambient listener state (non-realtime transcription)
  var ambientActive = false;
  var ambientStream = null;
  var ambientCtx = null;
  var ambientAnalyser = null;
  var ambientTimer = null;
  var ambientRecorder = null;
  var ambientChunks = [];
  var ambientSpeaking = false;
  var ambientSilenceTicks = 0;
  var ambientSpeechTicks = 0;
  var ambientConfig = null;

  function post(msg) {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  }

  function computeRms(analyser) {
    if (!analyser) return 0;
    var buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    var sum = 0;
    for (var i = 0; i < buf.length; i++) {
      var v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    var rms = Math.sqrt(sum / buf.length);
    return Math.min(1, Math.sqrt(rms) * 2.3);
  }

  function startMeters() {
    if (meterTimer) clearInterval(meterTimer);
    meterTimer = setInterval(function() {
      var mic = isMuted ? 0 : computeRms(micAnalyser);
      var speaker = computeRms(remoteAnalyser);
      post({ kind: 'levels', mic: mic, speaker: speaker, speaking: speaker > 0.09 });
    }, 85);
  }

  function stopAmbientInternal() {
    ambientActive = false;
    if (ambientTimer) { clearInterval(ambientTimer); ambientTimer = null; }
    if (ambientRecorder) {
      try { if (ambientRecorder.state !== 'inactive') ambientRecorder.stop(); } catch (e) {}
      ambientRecorder = null;
    }
    ambientChunks = [];
    ambientSpeaking = false;
    ambientSilenceTicks = 0;
    ambientSpeechTicks = 0;
    ambientAnalyser = null;
    if (ambientStream) {
      ambientStream.getTracks().forEach(function(t) { try { t.stop(); } catch (e) {} });
      ambientStream = null;
    }
    if (ambientCtx) {
      try { ambientCtx.close(); } catch (e) {}
      ambientCtx = null;
    }
    post({ kind: 'levels', mic: 0, speaker: 0, speaking: false });
  }

  async function uploadAmbientBlob(blob, cfg) {
    if (!blob || blob.size < 1800) return;
    try {
      var ext = (blob.type && blob.type.indexOf('mp4') !== -1) ? 'm4a' : 'webm';
      var fd = new FormData();
      fd.append('file', blob, 'ambient.' + ext);
      fd.append('model', cfg.model);

      var headers = {};
      if (cfg.isProxy) {
        if (cfg.authToken) {
          headers['Authorization'] = 'Bearer ' + cfg.authToken;
        }
        if (cfg.apiKey) {
          headers['X-OpenAI-Api-Key'] = cfg.apiKey;
        }
      } else if (cfg.apiKey) {
        headers['Authorization'] = 'Bearer ' + cfg.apiKey;
      }
      var res = await fetch(cfg.endpoint, {
        method: 'POST',
        headers: headers,
        body: fd
      });
      if (!res.ok) return;
      var data = await res.json();
      var text = (data && data.text) ? String(data.text).trim() : '';
      if (text.length > 1) {
        post({ kind: 'ambientTranscript', text: text });
      }
    } catch (e) {
      post({ kind: 'error', message: 'Ambient transcribe failed: ' + (e && e.message ? e.message : String(e)) });
    }
  }

  function startAmbientRecorder() {
    if (!ambientStream || typeof MediaRecorder === 'undefined') return;
    ambientChunks = [];
    var mimeTypes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
    var chosen = '';
    for (var i = 0; i < mimeTypes.length; i++) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(mimeTypes[i])) {
        chosen = mimeTypes[i];
        break;
      }
    }
    try {
      ambientRecorder = chosen
        ? new MediaRecorder(ambientStream, { mimeType: chosen })
        : new MediaRecorder(ambientStream);
    } catch (e) {
      ambientRecorder = new MediaRecorder(ambientStream);
    }
    ambientRecorder.ondataavailable = function(ev) {
      if (ev.data && ev.data.size > 0) ambientChunks.push(ev.data);
    };
    ambientRecorder.start(250);
  }

  function flushAmbientRecorder(shouldTranscribe) {
    var rec = ambientRecorder;
    var cfg = ambientConfig;
    ambientRecorder = null;
    if (!rec) return;
    var capturedChunks = ambientChunks;
    ambientChunks = [];
    if (rec.state !== 'inactive') {
      rec.onstop = function() {
        if (shouldTranscribe && cfg && capturedChunks.length > 0) {
          var blob = new Blob(capturedChunks, { type: rec.mimeType || 'audio/mp4' });
          uploadAmbientBlob(blob, cfg);
        }
      };
      try { rec.stop(); } catch (e) {}
    }
  }

  async function startAmbient(cfg) {
    cleanup();
    stopAmbientInternal();
    ambientConfig = cfg;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone capture is unavailable in this WebView context.');
      }
      ambientStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true }
      });
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        ambientCtx = new AudioCtx();
        try { await ambientCtx.resume(); } catch (e) {}
        var src = ambientCtx.createMediaStreamSource(ambientStream);
        ambientAnalyser = ambientCtx.createAnalyser();
        ambientAnalyser.fftSize = 256;
        src.connect(ambientAnalyser);
      }
      ambientActive = true;
      ambientSpeaking = false;
      ambientSilenceTicks = 0;
      ambientSpeechTicks = 0;

      ambientTimer = setInterval(function() {
        if (!ambientActive) return;
        var level = computeRms(ambientAnalyser);
        post({ kind: 'levels', mic: level, speaker: 0, speaking: false });

        if (level >= 0.14) {
          if (!ambientSpeaking) {
            ambientSpeaking = true;
            ambientSilenceTicks = 0;
            ambientSpeechTicks = 0;
            startAmbientRecorder();
          }
          ambientSpeechTicks += 1;
          ambientSilenceTicks = 0;
        } else if (ambientSpeaking) {
          ambientSilenceTicks += 1;
        }

        // Flush on ~1.2s pause (12 x 100ms) or ~11s max chunk
        if (ambientSpeaking && (ambientSilenceTicks >= 12 || ambientSpeechTicks >= 110)) {
          var valid = ambientSpeechTicks >= 4;
          ambientSpeaking = false;
          ambientSilenceTicks = 0;
          ambientSpeechTicks = 0;
          flushAmbientRecorder(valid);
        }
      }, 100);
    } catch (err) {
      stopAmbientInternal();
      post({ kind: 'error', message: (err && err.message) ? err.message : String(err) });
    }
  }

  function cleanup() {
    if (pttReleaseTimer) { clearTimeout(pttReleaseTimer); pttReleaseTimer = null; }
    pttActive = false;
    if (meterTimer) { clearInterval(meterTimer); meterTimer = null; }
    micAnalyser = null;
    remoteAnalyser = null;
    if (dc) { try { dc.close(); } catch (e) {} dc = null; }
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (localStream) {
      localStream.getTracks().forEach(function(t) { try { t.stop(); } catch (e) {} });
      localStream = null;
    }
    if (remoteAudio) {
      try { remoteAudio.pause(); remoteAudio.srcObject = null; remoteAudio.remove(); } catch (e) {}
      remoteAudio = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (e) {}
      audioCtx = null;
    }
    post({ kind: 'levels', mic: 0, speaker: 0, speaking: false });
  }

  function sendDc(payload) {
    if (dc && dc.readyState === 'open') {
      dc.send(JSON.stringify(payload));
    }
  }

  async function connect(cfg) {
    stopAmbientInternal();
    cleanup();
    voiceInputMode = cfg.voiceInputMode === 'vad' ? 'vad' : 'ptt';
    isMuted = voiceInputMode === 'ptt';
    pttActive = false;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone capture is unavailable in this WebView context.');
      }

      localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
      });

      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        try { await audioCtx.resume(); } catch (e) {}
        var micSource = audioCtx.createMediaStreamSource(localStream);
        micAnalyser = audioCtx.createAnalyser();
        micAnalyser.fftSize = 256;
        micSource.connect(micAnalyser);
      }

      pc = new RTCPeerConnection();

      remoteAudio = document.createElement('audio');
      remoteAudio.autoplay = true;
      remoteAudio.setAttribute('playsinline', 'true');
      remoteAudio.playsInline = true;
      document.body.appendChild(remoteAudio);

      pc.ontrack = function(event) {
        var stream = event.streams && event.streams[0];
        if (!stream) return;
        remoteAudio.srcObject = stream;
        remoteAudio.play().catch(function() {});
        if (audioCtx) {
          try {
            var remoteSrc = audioCtx.createMediaStreamSource(stream);
            remoteAnalyser = audioCtx.createAnalyser();
            remoteAnalyser.fftSize = 256;
            remoteSrc.connect(remoteAnalyser);
          } catch (e) {}
        }
      };

      pc.onconnectionstatechange = function() {
        if (!pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          post({ kind: 'error', message: 'Voice connection dropped (' + pc.connectionState + ').' });
          cleanup();
          post({ kind: 'state', state: 'error' });
        }
      };

      localStream.getTracks().forEach(function(track) {
        if (voiceInputMode === 'ptt') {
          track.enabled = false;
        }
        pc.addTrack(track, localStream);
      });

      dc = pc.createDataChannel('oai-events');
      dc.onopen = function() {
        sendDc(cfg.sessionUpdate);
        if (Array.isArray(cfg.hydrationEvents)) {
          cfg.hydrationEvents.forEach(function(evt) { sendDc(evt); });
        }
        startMeters();
        post({ kind: 'state', state: 'connected' });
      };
      dc.onmessage = function(evt) {
        if (typeof evt.data === 'string') {
          post({ kind: 'event', raw: evt.data });
        }
      };
      dc.onerror = function() {
        post({ kind: 'error', message: 'Realtime data channel error.' });
      };
      dc.onclose = function() {
        cleanup();
        post({ kind: 'state', state: 'disconnected' });
      };

      var offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // Perform the SDP POST natively in React Native (avoids WKWebView CORS / Load failed quirks)
      window.__OPENSPEAK_SDP_REQ_ID__ = (window.__OPENSPEAK_SDP_REQ_ID__ || 0) + 1;
      var reqId = window.__OPENSPEAK_SDP_REQ_ID__;
      window.__OPENSPEAK_PENDING_SDP__ = { reqId: reqId, pc: pc };
      post({ kind: 'sdpOffer', requestId: reqId, sdp: offer.sdp });
    } catch (err) {
      cleanup();
      post({ kind: 'error', message: (err && err.message) ? err.message : String(err) });
      post({ kind: 'state', state: 'error' });
    }
  }

  async function applySdpAnswer(cmd) {
    var pending = window.__OPENSPEAK_PENDING_SDP__;
    if (!pending || pending.reqId !== cmd.requestId || pending.pc !== pc || !pc) {
      return;
    }
    window.__OPENSPEAK_PENDING_SDP__ = null;
    if (cmd.error) {
      cleanup();
      post({ kind: 'error', message: cmd.error });
      post({ kind: 'state', state: 'error' });
      return;
    }
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: cmd.sdp });
    } catch (err) {
      cleanup();
      post({ kind: 'error', message: (err && err.message) ? err.message : String(err) });
      post({ kind: 'state', state: 'error' });
    }
  }

  window.__OPENSPEAK_CMD__ = function(cmd) {
    if (!cmd || !cmd.type) return;
    if (cmd.type === 'connect') {
      connect(cmd);
    } else if (cmd.type === 'sdpAnswer') {
      applySdpAnswer(cmd);
    } else if (cmd.type === 'disconnect') {
      cleanup();
      post({ kind: 'state', state: 'disconnected' });
    } else if (cmd.type === 'startAmbient') {
      startAmbient(cmd);
    } else if (cmd.type === 'stopAmbient') {
      stopAmbientInternal();
    } else if (cmd.type === 'mute') {
      isMuted = !!cmd.muted;
      if (localStream) {
        localStream.getAudioTracks().forEach(function(t) { t.enabled = !isMuted; });
      }
    } else if (cmd.type === 'pttStart') {
      if (!dc || dc.readyState !== 'open' || !localStream) return;
      if (pttReleaseTimer) { clearTimeout(pttReleaseTimer); pttReleaseTimer = null; }
      if (pttActive) return;
      pttActive = true;
      pttStartedAt = Date.now();
      isMuted = false;
      sendDc({ type: 'response.cancel' });
      sendDc({ type: 'output_audio_buffer.clear' });
      sendDc({ type: 'input_audio_buffer.clear' });
      localStream.getAudioTracks().forEach(function(t) { t.enabled = true; });
    } else if (cmd.type === 'pttStop') {
      if (!pttActive) return;
      pttActive = false;
      var heldMs = Date.now() - pttStartedAt;
      if (pttReleaseTimer) clearTimeout(pttReleaseTimer);
      pttReleaseTimer = setTimeout(function() {
        pttReleaseTimer = null;
        if (localStream && !pttActive && voiceInputMode === 'ptt') {
          isMuted = true;
          localStream.getAudioTracks().forEach(function(t) { t.enabled = false; });
        }
        if (!dc || dc.readyState !== 'open') return;
        if (heldMs < 180) {
          sendDc({ type: 'input_audio_buffer.clear' });
          return;
        }
        sendDc({ type: 'input_audio_buffer.commit' });
        sendDc({ type: 'response.create' });
      }, 180);
    } else if (cmd.type === 'setMode') {
      voiceInputMode = cmd.mode === 'vad' ? 'vad' : 'ptt';
      if (pttReleaseTimer) { clearTimeout(pttReleaseTimer); pttReleaseTimer = null; }
      pttActive = false;
      isMuted = voiceInputMode === 'ptt';
      if (localStream) {
        localStream.getAudioTracks().forEach(function(t) { t.enabled = !isMuted; });
      }
      if (cmd.sessionUpdate) {
        sendDc(cmd.sessionUpdate);
      }
    } else if (cmd.type === 'send') {
      sendDc(cmd.payload);
    }
  };
  post({ kind: 'ready' });
})();
</script>
</body>
</html>`;

async function mintEphemeralToken(
  config: ModelEnvConfig,
  apiKey: string,
  context: ExpoConnectContext,
  preferredVoice: string,
): Promise<{ token: string; resolvedVoice: string }> {
  const serverUrl = config.tokenServerUrl.trim();
  if (serverUrl.length > 0) {
    const data = await createRealtimeSessionOnDO(
      config,
      {
        model: config.realtimeModel,
        voice: preferredVoice,
        instructions: buildInstructions(
          context.learningLanguage,
          context.memory,
          context.scene,
          context.pedagogy,
        ),
      },
      apiKey,
    );
    const token = data.value ?? data.client_secret?.value;
    if (!token) {
      throw new Error('Token server did not return an ephemeral secret.');
    }
    return { token, resolvedVoice: preferredVoice };
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('Add OPENAI_API_KEY in .env or enter it in Settings.');
  }

  const candidates =
    preferredVoice === config.realtimeVoice
      ? [preferredVoice]
      : [preferredVoice, config.realtimeVoice];

  let lastError = 'Failed to mint Realtime token.';
  for (const candidateVoice of candidates) {
    const res = await fetch(`${config.apiBaseUrl}/realtime/client_secrets`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session: {
          type: 'realtime',
          model: config.realtimeModel,
          audio: {
            output: {
              voice: candidateVoice,
            },
          },
        },
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as ClientSecretResponse;
      const ephemeral = data.value ?? data.client_secret?.value;
      if (ephemeral) {
        return { token: ephemeral, resolvedVoice: candidateVoice };
      }
    } else {
      const text = await res.text();
      lastError = `Failed to mint Realtime token (${res.status}): ${text || res.statusText}`;
    }
  }

  throw new Error(lastError);
}

function buildWebRtcSessionUpdate(
  config: ModelEnvConfig,
  context: ExpoConnectContext,
  resolvedVoice: string,
) {
  const cefr = context.pedagogy?.proficiency?.cefr;
  const silenceDurationMs = cefr ? getCefrVadSilenceMs(cefr) : config.vadSilenceMs;
  const eagerness = cefr ? getCefrVadEagerness(cefr) : config.turnDetectionEagerness;

  const voiceInputMode = context.voiceInputMode ?? 'ptt';
  const turnDetection =
    voiceInputMode === 'ptt'
      ? null
      : config.turnDetection === 'server_vad'
        ? {
            type: 'server_vad',
            threshold: config.vadThreshold,
            prefix_padding_ms: 300,
            silence_duration_ms: silenceDurationMs,
          }
        : {
            type: 'semantic_vad',
            eagerness,
          };

  const noiseReduction = config.noiseReduction === 'none' ? null : { type: config.noiseReduction };

  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      model: config.realtimeModel,
      instructions: buildInstructions(
        context.learningLanguage,
        context.memory,
        context.scene,
        context.pedagogy,
      ),
      audio: {
        input: {
          noise_reduction: noiseReduction,
          transcription: { model: config.transcriptionModel },
          turn_detection: turnDetection,
        },
        output: {
          voice: resolvedVoice,
        },
      },
      tools: REALTIME_TOOLS,
      tool_choice: 'auto',
    },
  };
}

const NativeWebView = WebView as unknown as ComponentType<
  WebViewProps & { ref?: Ref<WebView> }
>;

export const ExpoRealtimeBridge = forwardRef<ExpoRealtimeHandle, ExpoRealtimeBridgeProps>(
  function ExpoRealtimeBridge(
    {
      onStateChange,
      onServerEvent,
      onToolCall,
      onAmbientTranscript,
      onMicLevel,
      onSpeakerLevel,
      onError,
    },
    ref,
  ) {
    const webViewRef = useRef<WebView>(null);
    const webViewReadyRef = useRef(false);
    const pendingCmdsRef = useRef<Array<Record<string, unknown>>>([]);
    const activeCallAuthRef = useRef<{ callsUrl: string; token: string } | null>(null);

    const flushPendingCmds = () => {
      if (!webViewReadyRef.current || pendingCmdsRef.current.length === 0) {
        return;
      }
      const queued = pendingCmdsRef.current.splice(0, pendingCmdsRef.current.length);
      for (const cmd of queued) {
        const serialized = JSON.stringify(cmd);
        webViewRef.current?.injectJavaScript(
          `window.__OPENSPEAK_CMD__ && window.__OPENSPEAK_CMD__(${serialized}); true;`,
        );
      }
    };

    const dispatchToWebView = (cmd: Record<string, unknown>) => {
      if (!webViewReadyRef.current) {
        pendingCmdsRef.current.push(cmd);
        return;
      }
      const serialized = JSON.stringify(cmd);
      webViewRef.current?.injectJavaScript(
        `window.__OPENSPEAK_CMD__ && window.__OPENSPEAK_CMD__(${serialized}); true;`,
      );
    };

    useImperativeHandle(ref, () => ({
      async connect(config, apiKey, context) {
        onStateChange('connecting');
        try {
          const perm = await requestRecordingPermissionsAsync();
          if (!perm.granted) {
            throw new Error(
              'Microphone permission denied. Enable Microphone access in iOS Settings.',
            );
          }
          await setAudioModeAsync({
            allowsRecording: true,
            playsInSilentMode: true,
          });

          const preferredVoice =
            context.voiceOverride || resolveVoiceForLanguage(context.learningLanguage, config);
          const { token, resolvedVoice } = await mintEphemeralToken(
            config,
            apiKey,
            context,
            preferredVoice,
          );
          const sessionUpdate = buildWebRtcSessionUpdate(config, context, resolvedVoice);
          const hydrationEvents = buildHydrationEvents(context.recentMessages);
          const callsUrl = `${config.apiBaseUrl}/realtime/calls`;
          activeCallAuthRef.current = { callsUrl, token };

          dispatchToWebView({
            type: 'connect',
            token,
            callsUrl,
            sessionUpdate,
            hydrationEvents,
            voiceInputMode: context.voiceInputMode ?? 'ptt',
          });
          return resolvedVoice;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to connect.';
          onError(message);
          onStateChange('error');
          return null;
        }
      },

      disconnect() {
        dispatchToWebView({ type: 'disconnect' });
        onStateChange('disconnected');
      },

      async startAmbient(config, apiKey) {
        try {
          const perm = await requestRecordingPermissionsAsync();
          if (!perm.granted) {
            throw new Error(
              'Microphone permission denied. Enable Microphone access in iOS Settings.',
            );
          }
          await setAudioModeAsync({
            allowsRecording: true,
            playsInSilentMode: true,
          });

          const serverUrl = config.tokenServerUrl.trim();
          const endpoint =
            serverUrl.length > 0
              ? `${serverUrl.replace(/\/+$/, '')}/transcribe`
              : `${config.apiBaseUrl}/audio/transcriptions`;

          if (serverUrl.length === 0 && apiKey.trim().length === 0) {
            throw new Error('Add OPENAI_API_KEY in .env or enter it in Settings.');
          }

          dispatchToWebView({
            type: 'startAmbient',
            endpoint,
            apiKey: apiKey.trim(),
            authToken: getServerAuthToken(),
            isProxy: serverUrl.length > 0,
            model: config.transcriptionModel,
          });
          return true;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to start ambient mode.';
          onError(message);
          return false;
        }
      },

      stopAmbient() {
        dispatchToWebView({ type: 'stopAmbient' });
      },

      startPushToTalk() {
        dispatchToWebView({ type: 'pttStart' });
      },

      stopPushToTalk() {
        dispatchToWebView({ type: 'pttStop' });
      },

      setVoiceInputMode(mode, config, context, resolvedVoice) {
        const sessionUpdate = buildWebRtcSessionUpdate(
          config,
          { ...context, voiceInputMode: mode },
          resolvedVoice,
        );
        dispatchToWebView({ type: 'setMode', mode, sessionUpdate });
      },

      updateInstructions(learningLanguage, memory, scene, pedagogy) {
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'session.update',
            session: {
              type: 'realtime',
              instructions: buildInstructions(learningLanguage, memory, scene, pedagogy),
            },
          },
        });
      },

      deleteItems(itemIds) {
        for (const itemId of itemIds) {
          dispatchToWebView({
            type: 'send',
            payload: {
              type: 'conversation.item.delete',
              item_id: itemId,
            },
          });
        }
      },

      setMuted(muted: boolean) {
        dispatchToWebView({ type: 'mute', muted });
        if (muted) {
          onMicLevel(0);
        }
      },

      sendTextMessage(text: string) {
        const trimmed = text.trim();
        if (!trimmed) {
          return;
        }
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: trimmed }],
            },
          },
        });
        dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
      },

      sendToolOutput(callId, output, triggerResponse = true) {
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'conversation.item.create',
            item: {
              type: 'function_call_output',
              call_id: callId,
              output: JSON.stringify(output),
            },
          },
        });
        if (triggerResponse) {
          dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
        }
      },

      requestResponse() {
        dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
      },

      notifySceneItemTapped(item) {
        const prompt = `[Scene Tap] The user tapped "${item.id}" ("${item.targetWord}", meaning "${item.translation}", example: "${item.examplePhrase}"). React warmly in the target language, say the word clearly, and invite them to try using it.`;
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: prompt }],
            },
          },
        });
        dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
      },

      sendBriefingDiscussionCue(briefing) {
        const prompt = `[Briefing finished: "${briefing.title}" (${briefing.targetCefr}) about "${briefing.topic}". React warmly in ${briefing.language} and ask the learner this follow-up question: "${briefing.comprehensionPrompt}"]`;
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: prompt }],
            },
          },
        });
        dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
      },

      sendWelcomeGreetingCue(language, cefr) {
        const prompt = `[Onboarding complete: the learner chose ${language} at level ${cefr}. Give a short, warm 1-2 sentence welcome greeting in ${language} matched to ${cefr} and ask an easy opening question.]`;
        dispatchToWebView({
          type: 'send',
          payload: {
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: prompt }],
            },
          },
        });
        dispatchToWebView({ type: 'send', payload: { type: 'response.create' } });
      },
    }));

    const handleMessage = (event: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data) as BridgeMessage;
        if (msg.kind === 'ready') {
          webViewReadyRef.current = true;
          flushPendingCmds();
          return;
        }
        if (msg.kind === 'sdpOffer') {
          const auth = activeCallAuthRef.current;
          if (!auth) {
            dispatchToWebView({
              type: 'sdpAnswer',
              requestId: msg.requestId,
              error: 'Missing Realtime session credentials.',
            });
            return;
          }
          void (async () => {
            try {
              const sdpRes = await fetch(auth.callsUrl, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${auth.token}`,
                  'Content-Type': 'application/sdp',
                },
                body: msg.sdp,
              });
              if (!sdpRes.ok) {
                const errText = await sdpRes.text().catch(() => '');
                dispatchToWebView({
                  type: 'sdpAnswer',
                  requestId: msg.requestId,
                  error: `OpenAI WebRTC failed (${sdpRes.status}): ${errText || sdpRes.statusText}`,
                });
                return;
              }
              const answerSdp = await sdpRes.text();
              dispatchToWebView({
                type: 'sdpAnswer',
                requestId: msg.requestId,
                sdp: answerSdp,
              });
            } catch (err) {
              dispatchToWebView({
                type: 'sdpAnswer',
                requestId: msg.requestId,
                error: `WebRTC SDP exchange failed: ${err instanceof Error ? err.message : String(err)}`,
              });
            }
          })();
          return;
        }
        if (msg.kind === 'state') {
          onStateChange(msg.state);
          return;
        }
        if (msg.kind === 'levels') {
          onMicLevel(msg.mic);
          onSpeakerLevel(msg.speaker, msg.speaking);
          return;
        }
        if (msg.kind === 'ambientTranscript') {
          onAmbientTranscript(msg.text);
          return;
        }
        if (msg.kind === 'error') {
          onError(msg.message);
          return;
        }
        if (msg.kind === 'event') {
          const parsed = parseRealtimeEvent(msg.raw);
          if (!parsed) {
            return;
          }
          const toolCall = parseToolCallEvent(parsed);
          if (toolCall) {
            onToolCall(toolCall);
          }
          if (parsed.type === 'error') {
            onError(parsed.error?.message ?? 'Realtime API returned an error.');
          }
          onServerEvent(parsed);
        }
      } catch {
        // Ignore malformed bridge messages
      }
    };

    return (
      <View style={styles.hidden} pointerEvents="none">
        <NativeWebView
          ref={webViewRef}
          originWhitelist={['*']}
          source={{ html: WEBRTC_BRIDGE_HTML, baseUrl: 'https://openspeak.semistrict.com' }}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          mediaCapturePermissionGrantType="grant"
          onLoadEnd={() => {
            webViewReadyRef.current = true;
            flushPendingCmds();
          }}
          onMessage={handleMessage}
        />
      </View>
    );
  },
);

const styles = StyleSheet.create({
  hidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0.01,
    left: -10,
    top: -10,
    overflow: 'hidden',
  },
});
