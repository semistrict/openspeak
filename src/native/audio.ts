import { NativeEventEmitter, NativeModules, type EmitterSubscription } from 'react-native';

export interface AudioChunkEvent {
  base64: string;
  level: number;
}

export interface PlaybackLevelEvent {
  level: number;
  playing: boolean;
}

export interface AudioErrorEvent {
  code: string;
  message: string;
}

export interface AudioStartInfo {
  sampleRate: number;
  inputHardwareSampleRate: number;
  voiceProcessingEnabled: boolean;
}

interface NativeOpenSpeakAudioSpec {
  requestPermission(): Promise<boolean>;
  startAudioSession(startMuted: boolean): Promise<AudioStartInfo>;
  stopAudioSession(): Promise<boolean>;
  setMuted(muted: boolean): void;
  enqueueAudio(base64Pcm: string): void;
  stopPlayback(): void;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

const nativeAudio = NativeModules.OpenSpeakAudio as NativeOpenSpeakAudioSpec | undefined;
const emitter = nativeAudio ? new NativeEventEmitter(nativeAudio) : null;

export const audioBridge = {
  isAvailable(): boolean {
    return nativeAudio !== undefined;
  },

  async requestPermission(): Promise<boolean> {
    if (!nativeAudio) {
      return false;
    }
    return nativeAudio.requestPermission();
  },

  async startSession(startMuted = false): Promise<AudioStartInfo> {
    if (!nativeAudio) {
      throw new Error('OpenSpeakAudio native module is not linked in this build.');
    }
    return nativeAudio.startAudioSession(startMuted);
  },

  async stopSession(): Promise<void> {
    if (!nativeAudio) {
      return;
    }
    await nativeAudio.stopAudioSession();
  },

  setMuted(muted: boolean): void {
    nativeAudio?.setMuted(muted);
  },

  enqueueAudio(base64Pcm: string): void {
    nativeAudio?.enqueueAudio(base64Pcm);
  },

  stopPlayback(): void {
    nativeAudio?.stopPlayback();
  },

  onAudioChunk(listener: (event: AudioChunkEvent) => void): EmitterSubscription | null {
    return emitter ? emitter.addListener('onAudioChunk', listener) : null;
  },

  onPlaybackLevel(listener: (event: PlaybackLevelEvent) => void): EmitterSubscription | null {
    return emitter ? emitter.addListener('onPlaybackLevel', listener) : null;
  },

  onAudioError(listener: (event: AudioErrorEvent) => void): EmitterSubscription | null {
    return emitter ? emitter.addListener('onAudioError', listener) : null;
  },
};
