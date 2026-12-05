import {
  buildHydrationEvents,
  buildInstructions,
  buildSessionUpdateEvent,
  createRealtimeSessionOnDO,
  parseRealtimeEvent,
  parseToolCallEvent,
  resolveVoiceForLanguage,
  transcribeAudioOnDO,
  type ChatMessage,
  type ConnectionState,
  type ConversationMemory,
  type LearningScene,
  type ListeningBriefing,
  type ModelEnvConfig,
  type PedagogyContext,
  type RealtimeServerEvent,
  type RealtimeToolCall,
  type VoiceInputMode,
} from '@openspeak/core';

export interface DesktopConnectContext {
  learningLanguage: string | null;
  memory: ConversationMemory;
  scene: LearningScene | null;
  recentMessages: ChatMessage[];
  voiceOverride?: string | null;
  pedagogy?: PedagogyContext | null;
  voiceInputMode?: VoiceInputMode;
}

export interface DesktopRealtimeCallbacks {
  onStateChange: (state: ConnectionState) => void;
  onServerEvent: (event: RealtimeServerEvent) => void;
  onToolCall: (toolCall: RealtimeToolCall) => void;
  onLevels: (mic: number, speaker: number, speaking: boolean) => void;
  onError: (message: string) => void;
}

interface ClientSecretResponse {
  value?: string;
  client_secret?: { value?: string };
  error?: { message?: string };
}

function log(tag: string, message: string): void {
  void window.openspeak?.log(tag, message);
}

function computeRms(analyser: AnalyserNode | null): number {
  if (!analyser) {
    return 0;
  }
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const s = buf[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / buf.length);
  return Math.min(1, Math.sqrt(rms) * 2.4);
}

async function mintEphemeralSecret(
  config: ModelEnvConfig,
  apiKey: string,
  context: DesktopConnectContext,
  preferredVoice: string,
): Promise<{ token: string; resolvedVoice: string }> {
  const serverUrl = config.tokenServerUrl.trim().replace(/\/+$/, '');
  if (serverUrl.length > 0) {
    log(
      'SESSION',
      `Requesting ephemeral secret via Cap'n Web /rpc (model=${config.realtimeModel}, voice=${preferredVoice})`,
    );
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
      throw new Error('Server did not return an ephemeral Realtime secret.');
    }
    log('SESSION', `Ephemeral secret minted cleanly via Cap'n Web (voice=${preferredVoice})`);
    return { token, resolvedVoice: preferredVoice };
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('Sign in via Cloudflare Account in Settings or enter an OpenAI API key.');
  }

  log('SESSION', `Minting ephemeral secret directly from OpenAI (voice=${preferredVoice})`);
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
        instructions: buildInstructions(
          context.learningLanguage,
          context.memory,
          context.scene,
          context.pedagogy,
        ),
        audio: { output: { voice: preferredVoice } },
      },
    }),
  });
  const data = (await res.json()) as ClientSecretResponse;
  if (!res.ok) {
    throw new Error(data.error?.message ?? `Failed to create session (${res.status}).`);
  }
  const token = data.value ?? data.client_secret?.value;
  if (!token) {
    throw new Error('OpenAI did not return an ephemeral secret.');
  }
  return { token, resolvedVoice: preferredVoice };
}

export class DesktopRealtimeClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private localStream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private remoteAnalyser: AnalyserNode | null = null;
  private meterTimer: number | null = null;
  private meterTicks = 0;
  private isClosing = false;
  private currentConfig: ModelEnvConfig | null = null;
  private voiceInputMode: VoiceInputMode = 'ptt';
  private pttActive = false;
  private pttStartedAt = 0;
  private pttReleaseTimer: number | null = null;
  private callbacks: DesktopRealtimeCallbacks;

  constructor(callbacks: DesktopRealtimeCallbacks) {
    this.callbacks = callbacks;
  }

  async connect(
    config: ModelEnvConfig,
    apiKey: string,
    context: DesktopConnectContext,
  ): Promise<string | null> {
    this.disconnect();
    this.isClosing = false;
    this.currentConfig = config;
    this.voiceInputMode = context.voiceInputMode ?? 'ptt';
    this.pttActive = false;
    this.callbacks.onStateChange('connecting');

    try {
      const granted = await window.openspeak.requestMicPermission();
      log('WEBRTC', `Mic permission granted=${granted}`);
      if (!granted) {
        throw new Error(
          'Microphone permission denied. Enable Microphone for OpenSpeak in System Settings -> Privacy & Security.',
        );
      }

      const preferredVoice =
        context.voiceOverride || resolveVoiceForLanguage(context.learningLanguage, config);
      const { token, resolvedVoice } = await mintEphemeralSecret(
        config,
        apiKey,
        context,
        preferredVoice,
      );

      if (this.isClosing) {
        return null;
      }

      // Open mic with hardware AEC + noise suppression, autoGainControl off to prevent quiet-room hallucinations
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      this.localStream = stream;
      const track = stream.getAudioTracks()[0];
      log(
        'MIC',
        `Opened microphone track="${track?.label ?? 'unknown'}" settings=${JSON.stringify(track?.getSettings() ?? {})}`,
      );

      const audioCtx = new AudioContext();
      this.audioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const micSource = audioCtx.createMediaStreamSource(stream);
      const micAnalyser = audioCtx.createAnalyser();
      micAnalyser.fftSize = 512;
      micSource.connect(micAnalyser);
      this.micAnalyser = micAnalyser;

      const pc = new RTCPeerConnection();
      this.pc = pc;

      const audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.style.display = 'none';
      document.body.appendChild(audioEl);
      this.remoteAudio = audioEl;

      pc.ontrack = ev => {
        log('WEBRTC', `Received remote audio track (streams=${ev.streams.length})`);
        const remoteStream = ev.streams[0];
        if (!remoteStream) {
          return;
        }
        audioEl.srcObject = remoteStream;
        void audioEl.play().catch(err => log('AUDIO:WARN', `audioEl.play failed: ${String(err)}`));
        try {
          const remoteSource = audioCtx.createMediaStreamSource(remoteStream);
          const remoteAnalyser = audioCtx.createAnalyser();
          remoteAnalyser.fftSize = 512;
          remoteSource.connect(remoteAnalyser);
          this.remoteAnalyser = remoteAnalyser;
        } catch (err) {
          log('AUDIO:WARN', `Remote analyser setup failed: ${String(err)}`);
        }
      };

      pc.onconnectionstatechange = () => {
        log('WEBRTC', `RTCPeerConnection state=${pc.connectionState} ice=${pc.iceConnectionState}`);
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          if (!this.isClosing) {
            this.callbacks.onError(`WebRTC connection ${pc.connectionState}.`);
            this.callbacks.onStateChange('error');
          }
        }
      };

      for (const audioTrack of stream.getAudioTracks()) {
        if (this.voiceInputMode === 'ptt') {
          audioTrack.enabled = false;
        }
        pc.addTrack(audioTrack, stream);
      }

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;

      const sessionUpdate = buildSessionUpdateEvent(
        config,
        context.learningLanguage,
        context.memory,
        context.scene,
        resolvedVoice,
        context.pedagogy,
        this.voiceInputMode,
      );
      const hydrationEvents = buildHydrationEvents(context.recentMessages);

      dc.onopen = () => {
        if (this.dc !== dc || this.isClosing) {
          return;
        }
        log(
          'WEBRTC',
          `DataChannel oai-events OPEN (mode=${this.voiceInputMode}); sending session.update + ${hydrationEvents.length} hydration items`,
        );
        this.callbacks.onStateChange('connected');
        this.sendEvent(sessionUpdate as unknown as Record<string, unknown>);
        for (const item of hydrationEvents) {
          this.sendEvent(item);
        }
      };

      dc.onmessage = ev => {
        if (this.dc !== dc || typeof ev.data !== 'string') {
          return;
        }
        const parsed = parseRealtimeEvent(ev.data);
        if (!parsed) {
          return;
        }
        if (
          parsed.type === 'session.created' ||
          parsed.type === 'session.updated' ||
          parsed.type === 'input_audio_buffer.speech_started' ||
          parsed.type === 'input_audio_buffer.speech_stopped' ||
          parsed.type === 'conversation.item.input_audio_transcription.completed' ||
          parsed.type === 'response.done' ||
          parsed.type === 'error'
        ) {
          log(
            'RT:EVT',
            parsed.type === 'error'
              ? `error: ${JSON.stringify(parsed.error ?? parsed)}`
              : parsed.type,
          );
        }
        if (parsed.type === 'error') {
          const code = parsed.error?.code ?? '';
          const msg = parsed.error?.message ?? 'Realtime API returned an error.';
          const isBenignPttNotice =
            code === 'response_cancel_not_active' ||
            code === 'input_audio_buffer_commit_empty' ||
            msg.toLowerCase().includes('buffer too small') ||
            msg.toLowerCase().includes('no active response');
          if (!isBenignPttNotice) {
            this.callbacks.onError(msg);
          }
        }
        const toolCall = parseToolCallEvent(parsed);
        if (toolCall) {
          log('RT:TOOL', `${toolCall.name} (${toolCall.callId})`);
          this.callbacks.onToolCall(toolCall);
        }
        this.callbacks.onServerEvent(parsed);
      };

      dc.onclose = () => {
        log('WEBRTC', 'DataChannel oai-events CLOSED');
        if (!this.isClosing) {
          this.callbacks.onStateChange('disconnected');
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const callsUrl = `${config.apiBaseUrl}/realtime/calls`;
      log('WEBRTC', `Posting SDP offer to ${callsUrl}`);
      const sdpRes = await fetch(callsUrl, {
        method: 'POST',
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/sdp',
        },
      });
      if (!sdpRes.ok) {
        const errText = await sdpRes.text();
        log('WEBRTC:ERR', `SDP exchange failed (${sdpRes.status}): ${errText.slice(0, 300)}`);
        throw new Error(`WebRTC SDP error (${sdpRes.status}): ${errText || sdpRes.statusText}`);
      }
      const answerSdp = await sdpRes.text();
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      log('WEBRTC', 'Remote SDP answer applied successfully');

      this.meterTicks = 0;
      this.meterTimer = window.setInterval(() => {
        const mic = computeRms(this.micAnalyser);
        const speaker = computeRms(this.remoteAnalyser);
        this.meterTicks += 1;
        if (this.meterTicks === 5 || this.meterTicks % 60 === 0) {
          log('METER', `mic=${mic.toFixed(3)} speaker=${speaker.toFixed(3)} pc=${pc.connectionState}`);
        }
        this.callbacks.onLevels(mic, speaker, speaker > 0.05);
      }, 80);

      return resolvedVoice;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to connect voice session.';
      log('WEBRTC:ERR', msg);
      this.cleanup();
      this.callbacks.onError(msg);
      this.callbacks.onStateChange('error');
      return null;
    }
  }

  disconnect(): void {
    this.isClosing = true;
    this.cleanup();
    this.callbacks.onStateChange('disconnected');
  }

  setMuted(muted: boolean): void {
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    log('MIC', `setMuted=${muted}`);
  }

  startPushToTalk(): boolean {
    if (!this.dc || this.dc.readyState !== 'open' || !this.localStream) {
      return false;
    }
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    if (this.pttActive) {
      return true;
    }
    this.pttActive = true;
    this.pttStartedAt = Date.now();
    // Barge-in cleanly if tutor is still speaking and clear stale silence
    this.sendEvent({ type: 'response.cancel' });
    this.sendEvent({ type: 'output_audio_buffer.clear' });
    this.sendEvent({ type: 'input_audio_buffer.clear' });
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = true;
    }
    log('PTT', 'start');
    return true;
  }

  stopPushToTalk(): void {
    if (!this.pttActive) {
      return;
    }
    this.pttActive = false;
    const heldMs = Date.now() - this.pttStartedAt;
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
    }
    this.pttReleaseTimer = window.setTimeout(() => {
      this.pttReleaseTimer = null;
      if (this.localStream && !this.pttActive && this.voiceInputMode === 'ptt') {
        for (const track of this.localStream.getAudioTracks()) {
          track.enabled = false;
        }
      }
      if (!this.dc || this.dc.readyState !== 'open') {
        return;
      }
      if (heldMs < 180) {
        this.sendEvent({ type: 'input_audio_buffer.clear' });
        log('PTT', `ignored short tap (${heldMs}ms)`);
        return;
      }
      this.sendEvent({ type: 'input_audio_buffer.commit' });
      this.sendEvent({ type: 'response.create' });
      log('PTT', `commit (${heldMs}ms)`);
    }, 180);
  }

  setVoiceInputMode(
    mode: VoiceInputMode,
    learningLanguage: string | null,
    memory: ConversationMemory,
    scene: LearningScene | null,
    voiceOverride?: string | null,
    pedagogy?: PedagogyContext | null,
  ): void {
    this.voiceInputMode = mode;
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    this.pttActive = false;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = mode === 'vad';
      }
    }
    if (this.currentConfig && this.dc && this.dc.readyState === 'open') {
      const update = buildSessionUpdateEvent(
        this.currentConfig,
        learningLanguage,
        memory,
        scene,
        voiceOverride,
        pedagogy,
        mode,
      );
      this.sendEvent(update as unknown as Record<string, unknown>);
      log('WEBRTC', `Switched voice input mode to ${mode}`);
    }
  }

  sendEvent(payload: Record<string, unknown>): void {
    if (this.dc && this.dc.readyState === 'open') {
      this.dc.send(JSON.stringify(payload));
    }
  }

  updateInstructions(
    learningLanguage: string | null,
    memory: ConversationMemory,
    scene: LearningScene | null,
    pedagogy?: PedagogyContext | null,
  ): void {
    if (!this.currentConfig) {
      return;
    }
    this.sendEvent({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: buildInstructions(learningLanguage, memory, scene, pedagogy),
      },
    });
  }

  deleteItems(itemIds: string[]): void {
    for (const itemId of itemIds) {
      this.sendEvent({ type: 'conversation.item.delete', item_id: itemId });
    }
  }

  sendToolOutput(callId: string, output: Record<string, unknown>, triggerResponse = true): void {
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output),
      },
    });
    if (triggerResponse) {
      this.sendEvent({ type: 'response.create' });
    }
  }

  sendSceneTapCue(item: {
    id: string;
    targetWord: string;
    translation: string;
    phonetic: string;
  }): void {
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: `[Scene tap: "${item.targetWord}" (${item.translation}, ${item.phonetic}). Say it naturally and give a quick playful cue to practice it!]`,
          },
        ],
      },
    });
    this.sendEvent({ type: 'response.create' });
  }

  sendBriefingDiscussionCue(briefing: ListeningBriefing): void {
    const prompt = briefing.comprehensionPrompt?.trim();
    const cueText = prompt
      ? `[Briefing finished: "${briefing.title}" — ${prompt}. Open a warm, natural discussion in ${briefing.language} reacting to this listening story and asking the learner about it!]`
      : `[Briefing finished: "${briefing.title}" — ${briefing.topic}. Open a warm, natural discussion in ${briefing.language} asking the learner what they caught or thought about it!]`;
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: cueText,
          },
        ],
      },
    });
    this.sendEvent({ type: 'response.create' });
  }

  sendWelcomeGreetingCue(language: string, cefr: string): void {
    const levelHint =
      cefr === 'A0' || cefr === 'A1'
        ? 'Keep it super short, slow, warm, and beginner-friendly (1-2 tiny simple sentences) so a total beginner can understand right away.'
        : cefr === 'B2' || cefr === 'C1' || cefr === 'C2'
          ? 'Speak naturally at conversational speed with a warm, engaging opening question.'
          : 'Keep it friendly, clear, and easy to answer (1-2 short everyday sentences).';
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: `[Onboarding: The learner just chose ${language} (level ${cefr}). Greet them warmly ONLY in ${language} and ask a light, fun first question to kick off the chat. ${levelHint}]`,
          },
        ],
      },
    });
    this.sendEvent({ type: 'response.create' });
  }

  sendTextMessage(text: string): void {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: clean }],
      },
    });
    this.sendEvent({ type: 'response.create' });
  }

  private cleanup(): void {
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    this.pttActive = false;
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    this.micAnalyser = null;
    this.remoteAnalyser = null;
    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
      this.remoteAudio.remove();
      this.remoteAudio = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.callbacks.onLevels(0, 0, false);
  }
}

export interface DesktopAmbientCallbacks {
  onTranscript: (text: string) => void;
  onMicLevel: (level: number) => void;
  onError: (message: string) => void;
}

export class DesktopAmbientListener {
  private active = false;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private timer: number | null = null;
  private speaking = false;
  private silenceTicks = 0;
  private speechTicks = 0;
  private callbacks: DesktopAmbientCallbacks;

  constructor(callbacks: DesktopAmbientCallbacks) {
    this.callbacks = callbacks;
  }

  async start(config: ModelEnvConfig, apiKey: string): Promise<boolean> {
    this.stop();
    try {
      const granted = await window.openspeak.requestMicPermission();
      if (!granted) {
        throw new Error('Microphone permission denied.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      log('AMBIENT', `Started ambient mic track="${track?.label ?? 'unknown'}"`);

      const audioCtx = new AudioContext();
      this.audioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const src = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      this.analyser = analyser;

      this.active = true;
      this.speaking = false;
      this.silenceTicks = 0;
      this.speechTicks = 0;

      this.timer = window.setInterval(() => {
        if (!this.active) {
          return;
        }
        const level = computeRms(this.analyser);
        this.callbacks.onMicLevel(level);

        if (level >= 0.14) {
          if (!this.speaking) {
            this.speaking = true;
            this.silenceTicks = 0;
            this.speechTicks = 0;
            this.startRecorder();
          }
          this.speechTicks += 1;
          this.silenceTicks = 0;
        } else if (this.speaking) {
          this.silenceTicks += 1;
        }

        // Flush on ~1.2s pause or ~11s max segment
        if (this.speaking && (this.silenceTicks >= 12 || this.speechTicks >= 110)) {
          const valid = this.speechTicks >= 4;
          this.speaking = false;
          this.silenceTicks = 0;
          this.speechTicks = 0;
          this.flushRecorder(valid, config, apiKey);
        }
      }, 100);

      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start ambient listener.';
      log('AMBIENT:ERR', msg);
      this.stop();
      this.callbacks.onError(msg);
      return false;
    }
  }

  stop(): void {
    this.active = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    this.chunks = [];
    this.analyser = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        t.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.callbacks.onMicLevel(0);
  }

  private startRecorder(): void {
    if (!this.stream) {
      return;
    }
    this.chunks = [];
    const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    const mimeType = mimeCandidates.find(m => MediaRecorder.isTypeSupported(m));
    const rec = mimeType
      ? new MediaRecorder(this.stream, { mimeType })
      : new MediaRecorder(this.stream);
    rec.ondataavailable = ev => {
      if (ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    this.recorder = rec;
    rec.start(250);
  }

  private flushRecorder(shouldTranscribe: boolean, config: ModelEnvConfig, apiKey: string): void {
    const rec = this.recorder;
    this.recorder = null;
    if (!rec) {
      return;
    }
    const captured = this.chunks;
    this.chunks = [];
    if (rec.state !== 'inactive') {
      rec.onstop = () => {
        if (shouldTranscribe && captured.length > 0) {
          const blob = new Blob(captured, { type: rec.mimeType || 'audio/webm' });
          void this.uploadBlob(blob, config, apiKey);
        }
      };
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
  }

  private async uploadBlob(blob: Blob, config: ModelEnvConfig, apiKey: string): Promise<void> {
    if (blob.size < 1800) {
      return;
    }
    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      const serverUrl = config.tokenServerUrl.trim().replace(/\/+$/, '');
      let text = '';
      if (serverUrl.length > 0) {
        const audioBytes = new Uint8Array(await blob.arrayBuffer());
        const data = await transcribeAudioOnDO(
          config,
          {
            audioBytes,
            mimeType: blob.type || 'audio/webm',
            fileName: `ambient.${ext}`,
            model: config.transcriptionModel,
          },
          apiKey,
        );
        text = data.text?.trim() ?? '';
      } else {
        const fd = new FormData();
        fd.append('file', blob, `ambient.${ext}`);
        fd.append('model', config.transcriptionModel);
        const headers: Record<string, string> = {};
        if (apiKey.trim()) {
          headers.Authorization = `Bearer ${apiKey.trim()}`;
        }
        const res = await fetch(`${config.apiBaseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers,
          body: fd,
        });
        if (!res.ok) {
          const errBody = await res.text();
          log('AMBIENT:ERR', `Transcribe HTTP ${res.status}: ${errBody.slice(0, 200)}`);
          return;
        }
        const data = (await res.json()) as { text?: string };
        text = data.text?.trim() ?? '';
      }
      if (text.length > 1) {
        log('AMBIENT', `Heard (${blob.size}B): ${text}`);
        this.callbacks.onTranscript(text);
      }
    } catch (err) {
      log('AMBIENT:ERR', `Upload failed: ${String(err)}`);
    }
  }
}
