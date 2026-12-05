import type { EmitterSubscription } from 'react-native';
import type { ModelEnvConfig } from '../config/env';
import { getServerAuthToken } from '../sync/doClient';
import { audioBridge } from '../native/audio';

interface AmbientListenerCallbacks {
  onTranscript: (text: string) => void;
  onMicLevel: (level: number) => void;
  onError: (message: string) => void;
}

function base64ToBytes(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const outLen = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i] ?? 'A');
    const b = chars.indexOf(clean[i + 1] ?? 'A');
    const c = chars.indexOf(clean[i + 2] ?? 'A');
    const d = chars.indexOf(clean[i + 3] ?? 'A');
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = triple & 0xff;
  }
  return bytes;
}

function encodePcm24kToWav(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let pcmBytes = 0;
  for (const c of chunks) {
    pcmBytes += c.length;
  }
  const wav = new Uint8Array(new ArrayBuffer(44 + pcmBytes));
  const view = new DataView(wav.buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      wav[offset + i] = str.charCodeAt(i);
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcmBytes, true);

  let offset = 44;
  for (const c of chunks) {
    wav.set(c, offset);
    offset += c.length;
  }
  return wav;
}

export class MacosAmbientListener {
  private sub: EmitterSubscription | null = null;
  private isActive = false;
  private speechChunks: Uint8Array[] = [];
  private isSpeaking = false;
  private silenceFrames = 0;
  private speechFrames = 0;
  private callbacks: AmbientListenerCallbacks;

  constructor(callbacks: AmbientListenerCallbacks) {
    this.callbacks = callbacks;
  }

  async start(config: ModelEnvConfig, apiKey: string): Promise<void> {
    this.stop();
    const granted = await audioBridge.requestPermission();
    if (!granted) {
      throw new Error('Microphone permission denied.');
    }
    this.isActive = true;
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceFrames = 0;
    this.speechFrames = 0;

    this.sub = audioBridge.onAudioChunk(chunk => {
      if (!this.isActive) {
        return;
      }
      this.callbacks.onMicLevel(chunk.level);
      const isVoice = chunk.level >= 0.14;

      if (isVoice) {
        this.isSpeaking = true;
        this.silenceFrames = 0;
        this.speechFrames += 1;
        this.speechChunks.push(base64ToBytes(chunk.base64));
      } else if (this.isSpeaking) {
        this.silenceFrames += 1;
        this.speechChunks.push(base64ToBytes(chunk.base64));
      }

      // Flush on ~1.1s pause (11 x 100ms chunks) or ~11s max segment
      if (this.isSpeaking && (this.silenceFrames >= 11 || this.speechFrames >= 110)) {
        const segment = this.speechChunks;
        const hadEnoughSpeech = this.speechFrames >= 4;
        this.speechChunks = [];
        this.isSpeaking = false;
        this.silenceFrames = 0;
        this.speechFrames = 0;

        if (hadEnoughSpeech) {
          void this.transcribeSegment(segment, config, apiKey);
        }
      }
    });
    await audioBridge.startSession(false);
  }

  stop(): void {
    this.isActive = false;
    this.sub?.remove();
    this.sub = null;
    this.speechChunks = [];
    this.isSpeaking = false;
    void audioBridge.stopSession();
    this.callbacks.onMicLevel(0);
  }

  private async transcribeSegment(
    chunks: Uint8Array[],
    config: ModelEnvConfig,
    apiKey: string,
  ): Promise<void> {
    try {
      const wav = encodePcm24kToWav(chunks);
      const boundary = `----OpenSpeakBoundary${Date.now()}`;
      const enc = (str: string): Uint8Array => {
        const out = new Uint8Array(str.length);
        for (let i = 0; i < str.length; i++) {
          out[i] = str.charCodeAt(i) & 0xff;
        }
        return out;
      };
      const parts: Uint8Array[] = [
        enc(
          `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${config.transcriptionModel}\r\n`,
        ),
        enc(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ambient.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
        ),
        wav,
        enc(`\r\n--${boundary}--\r\n`),
      ];
      const total = parts.reduce((acc, p) => acc + p.length, 0);
      const body = new Uint8Array(total);
      let pos = 0;
      for (const p of parts) {
        body.set(p, pos);
        pos += p.length;
      }

      const serverUrl = config.tokenServerUrl.trim();
      const endpoint =
        serverUrl.length > 0
          ? `${serverUrl.replace(/\/+$/, '')}/transcribe`
          : `${config.apiBaseUrl}/audio/transcriptions`;

      const headers: Record<string, string> = {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      };
      if (serverUrl.length === 0) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
      } else {
        const authToken = getServerAuthToken();
        if (authToken) {
          headers.Authorization = `Bearer ${authToken}`;
        }
        if (apiKey.trim().length > 0) {
          headers['X-OpenAI-Api-Key'] = apiKey.trim();
        }
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body,
      });
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as { text?: string };
      const text = data.text?.trim() ?? '';
      if (text.length > 1) {
        this.callbacks.onTranscript(text);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Ambient transcription error';
      this.callbacks.onError(msg);
    }
  }
}
