import type { EmitterSubscription } from 'react-native';
import { resolveVoiceForLanguage, type ModelEnvConfig } from '../config/env';
import { buildServerHeaders } from '../sync/doClient';
import { audioBridge } from '../native/audio';
import type {
  ChatMessage,
  ConnectionState,
  ConversationMemory,
  LearningScene,
  ListeningBriefing,
  PedagogyContext,
  SceneItem,
} from '../types';
import {
  buildHydrationEvents,
  buildInstructions,
  buildSessionUpdateEvent,
  parseRealtimeEvent,
  parseToolCallEvent,
  type RealtimeServerEvent,
  type RealtimeToolCall,
} from './protocol';

interface RNWebSocketOptions {
  headers?: Record<string, string>;
}

type RNWebSocketConstructor = new (
  url: string,
  protocols?: string | string[] | null,
  options?: RNWebSocketOptions,
) => WebSocket;

export interface RealtimeConnectContext {
  learningLanguage: string | null;
  memory: ConversationMemory;
  scene: LearningScene | null;
  recentMessages: ChatMessage[];
  voiceOverride?: string | null;
  pedagogy?: PedagogyContext | null;
}

export interface RealtimeClientCallbacks {
  onStateChange: (state: ConnectionState) => void;
  onServerEvent: (event: RealtimeServerEvent) => void;
  onToolCall: (toolCall: RealtimeToolCall) => void;
  onMicLevel: (level: number) => void;
  onSpeakerLevel: (level: number, playing: boolean) => void;
  onError: (message: string) => void;
}

interface ClientSecretResponse {
  value?: string;
  client_secret?: { value?: string };
}

export class OpenSpeakRealtimeClient {
  private ws: WebSocket | null = null;
  private subscriptions: EmitterSubscription[] = [];
  private callbacks: RealtimeClientCallbacks;
  private isClosing = false;

  constructor(callbacks: RealtimeClientCallbacks) {
    this.callbacks = callbacks;
  }

  async connect(
    config: ModelEnvConfig,
    apiKey: string,
    context: RealtimeConnectContext,
  ): Promise<void> {
    this.disconnect();
    this.isClosing = false;
    this.callbacks.onStateChange('connecting');

    try {
      const granted = await audioBridge.requestPermission();
      if (!granted) {
        throw new Error(
          'Microphone permission denied. Enable Microphone access for OpenSpeak in System Settings.',
        );
      }

      const targetVoice =
        context.voiceOverride || resolveVoiceForLanguage(context.learningLanguage, config);
      const { token: authToken, resolvedVoice } = await this.resolveAuthToken(
        config,
        apiKey,
        context,
        targetVoice,
      );
      const wsUrl = `${config.realtimeWsUrl}?model=${encodeURIComponent(config.realtimeModel)}`;

      this.bindAudioListeners();
      await audioBridge.startSession(false);

      const RNWebSocket = WebSocket as unknown as RNWebSocketConstructor;
      const ws = new RNWebSocket(wsUrl, undefined, {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws || this.isClosing) {
          return;
        }
        this.callbacks.onStateChange('connected');
        this.sendJson(
          buildSessionUpdateEvent(
            config,
            context.learningLanguage,
            context.memory,
            context.scene,
            resolvedVoice,
            context.pedagogy,
          ),
        );
        for (const itemEvent of buildHydrationEvents(context.recentMessages)) {
          this.sendJson(itemEvent);
        }
      };

      ws.onmessage = event => {
        if (this.ws !== ws || typeof event.data !== 'string') {
          return;
        }
        const parsed = parseRealtimeEvent(event.data);
        if (!parsed) {
          return;
        }

        if (
          (parsed.type === 'response.output_audio.delta' || parsed.type === 'response.audio.delta') &&
          parsed.delta
        ) {
          audioBridge.enqueueAudio(parsed.delta);
          return;
        }

        if (parsed.type === 'input_audio_buffer.speech_started') {
          audioBridge.stopPlayback();
        }

        const toolCall = parseToolCallEvent(parsed);
        if (toolCall) {
          this.callbacks.onToolCall(toolCall);
        }

        if (parsed.type === 'error') {
          const msg = parsed.error?.message ?? 'Realtime API returned an error.';
          this.callbacks.onError(msg);
        }

        this.callbacks.onServerEvent(parsed);
      };

      ws.onerror = () => {
        if (this.ws !== ws || this.isClosing) {
          return;
        }
        this.callbacks.onError('WebSocket connection error. Verify your API key and network.');
        this.callbacks.onStateChange('error');
      };

      ws.onclose = closeEvent => {
        if (this.ws !== ws) {
          return;
        }
        const wasManual = this.isClosing;
        this.cleanup();
        if (!wasManual && closeEvent.code !== 1000) {
          const reason = closeEvent.reason ? ` (${closeEvent.reason})` : '';
          this.callbacks.onError(`Connection closed with code ${closeEvent.code}${reason}.`);
          this.callbacks.onStateChange('error');
        } else {
          this.callbacks.onStateChange('disconnected');
        }
      };
    } catch (error) {
      this.cleanup();
      const message = error instanceof Error ? error.message : 'Failed to connect.';
      this.callbacks.onError(message);
      this.callbacks.onStateChange('error');
    }
  }

  disconnect(): void {
    this.isClosing = true;
    this.cleanup();
    this.callbacks.onStateChange('disconnected');
  }

  updateInstructions(
    learningLanguage: string | null,
    memory: ConversationMemory,
    scene: LearningScene | null,
    pedagogy?: PedagogyContext | null,
  ): void {
    this.sendJson({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: buildInstructions(learningLanguage, memory, scene, pedagogy),
      },
    });
  }

  deleteItems(itemIds: string[]): void {
    for (const itemId of itemIds) {
      this.sendJson({
        type: 'conversation.item.delete',
        item_id: itemId,
      });
    }
  }

  setMuted(muted: boolean): void {
    audioBridge.setMuted(muted);
    if (muted) {
      this.callbacks.onMicLevel(0);
    }
  }

  interrupt(): void {
    audioBridge.stopPlayback();
    this.sendJson({ type: 'response.cancel' });
  }

  sendTextMessage(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    audioBridge.stopPlayback();
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: trimmed }],
      },
    });
    this.sendJson({ type: 'response.create' });
  }

  sendToolOutput(callId: string, output: Record<string, unknown>, triggerResponse = true): void {
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output),
      },
    });
    if (triggerResponse) {
      this.sendJson({ type: 'response.create' });
    }
  }

  notifySceneItemTapped(item: SceneItem): void {
    this.sendTextMessage(
      `[Scene Tap] The user tapped "${item.id}" ("${item.targetWord}", meaning "${item.translation}", example: "${item.examplePhrase}"). React warmly in the target language, say the word clearly, and invite them to try using it.`,
    );
  }

  sendBriefingDiscussionCue(briefing: ListeningBriefing): void {
    this.sendTextMessage(
      `[Briefing finished: "${briefing.title}" (${briefing.targetCefr}) about "${briefing.topic}". React warmly in ${briefing.language} and ask the learner this follow-up question: "${briefing.comprehensionPrompt}"]`,
    );
  }

  private bindAudioListeners(): void {
    this.clearSubscriptions();

    const chunkSub = audioBridge.onAudioChunk(chunk => {
      this.callbacks.onMicLevel(chunk.level);
      this.sendJson({
        type: 'input_audio_buffer.append',
        audio: chunk.base64,
      });
    });

    const playbackSub = audioBridge.onPlaybackLevel(info => {
      this.callbacks.onSpeakerLevel(info.level, info.playing);
    });

    const errorSub = audioBridge.onAudioError(err => {
      this.callbacks.onError(`Audio error: ${err.message}`);
    });

    for (const sub of [chunkSub, playbackSub, errorSub]) {
      if (sub) {
        this.subscriptions.push(sub);
      }
    }
  }

  private async resolveAuthToken(
    config: ModelEnvConfig,
    apiKey: string,
    context: RealtimeConnectContext,
    voice: string,
  ): Promise<{ token: string; resolvedVoice: string }> {
    const serverUrl = config.tokenServerUrl.trim();
    if (serverUrl.length > 0) {
      const endpoint = serverUrl.endsWith('/') ? `${serverUrl}session` : `${serverUrl}/session`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildServerHeaders(apiKey),
        body: JSON.stringify({
          model: config.realtimeModel,
          voice,
          instructions: buildInstructions(
            context.learningLanguage,
            context.memory,
            context.scene,
            context.pedagogy,
          ),
        }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Token server error (${res.status}): ${body || res.statusText}`);
      }
      const data = (await res.json()) as ClientSecretResponse;
      const token = data.value ?? data.client_secret?.value;
      if (!token) {
        throw new Error('Token server response did not include an ephemeral secret.');
      }
      return { token, resolvedVoice: voice };
    }

    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      throw new Error('Add OPENAI_API_KEY in .env or enter it in Settings.');
    }

    const voicesToTry = voice === config.realtimeVoice ? [voice] : [voice, config.realtimeVoice];
    for (const candidateVoice of voicesToTry) {
      try {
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
        }
      } catch {
        // Fall through to next voice or direct key auth
      }
    }

    return { token: trimmedKey, resolvedVoice: config.realtimeVoice };
  }

  private sendJson(payload: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private clearSubscriptions(): void {
    for (const sub of this.subscriptions) {
      sub.remove();
    }
    this.subscriptions = [];
  }

  private cleanup(): void {
    this.clearSubscriptions();
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close(1000, 'Session ended');
      } catch {
        // Ignore close errors during cleanup
      }
    }
    audioBridge.stopPlayback();
    void audioBridge.stopSession();
    this.callbacks.onMicLevel(0);
    this.callbacks.onSpeakerLevel(0, false);
  }
}
