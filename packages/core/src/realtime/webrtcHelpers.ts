import type { ModelEnvConfig } from '../config/env';
import { getCefrVadEagerness, getCefrVadSilenceMs } from '../pedagogy/proficiency';
import { createRealtimeSessionOnDO } from '../sync/doClient';
import type {
  CefrLevel,
  ConversationMemory,
  LearningScene,
  ListeningBriefing,
  PedagogyContext,
  VoiceInputMode,
} from '../types';
import { buildInstructions, REALTIME_TOOLS } from './protocol';

export const PTT_MIN_HOLD_MS = 180;
export const PTT_RELEASE_TAIL_MS = 180;

export interface RealtimeConnectContextBase {
  learningLanguage: string | null;
  memory: ConversationMemory;
  scene: LearningScene | null;
  pedagogy?: PedagogyContext | null;
  voiceInputMode?: VoiceInputMode;
}

interface ClientSecretPayload {
  value?: string;
  client_secret?: { value?: string };
}

/**
 * Mints a short-lived OpenAI Realtime ephemeral token via Cap'n Web RPC through
 * the user's Cloudflare Durable Object (or directly against OpenAI in BYOK mode).
 */
export async function mintRealtimeEphemeralSecret(
  config: ModelEnvConfig,
  apiKey: string,
  context: RealtimeConnectContextBase,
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
      const data = (await res.json()) as ClientSecretPayload;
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

/**
 * Builds the OpenAI Realtime GA `session.update` event for WebRTC transports
 * (Web, Electron, and Expo Mobile) with CEFR-scaled VAD or PTT turn detection.
 */
export function buildWebRtcSessionUpdate(
  config: ModelEnvConfig,
  context: RealtimeConnectContextBase,
  resolvedVoice: string,
): Record<string, unknown> {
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

export function buildUserInputTextEvent(text: string): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text }],
    },
  };
}

export function buildToolOutputEvent(
  callId: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'function_call_output',
      call_id: callId,
      output: JSON.stringify(output),
    },
  };
}

export function buildSceneTapCueText(item: {
  id?: string;
  targetWord: string;
  translation: string;
  phonetic?: string;
  examplePhrase?: string;
}): string {
  const detail = item.examplePhrase
    ? `, example: "${item.examplePhrase}"`
    : item.phonetic
      ? `, ${item.phonetic}`
      : '';
  return `[Scene tap: "${item.targetWord}" (${item.translation}${detail}). Say it naturally and give a quick playful cue to practice it!]`;
}

export function buildBriefingDiscussionCueText(briefing: ListeningBriefing): string {
  const prompt = briefing.comprehensionPrompt?.trim();
  if (prompt) {
    return `[Briefing finished: "${briefing.title}" (${briefing.targetCefr}) — ${prompt}. Open a warm, natural discussion in ${briefing.language} reacting to this listening story and asking the learner about it!]`;
  }
  return `[Briefing finished: "${briefing.title}" (${briefing.targetCefr}) — ${briefing.topic}. Open a warm, natural discussion in ${briefing.language} asking the learner what they caught or thought about it!]`;
}

export function buildWelcomeGreetingCueText(language: string, cefr: CefrLevel | string): string {
  const levelHint =
    cefr === 'A0' || cefr === 'A1'
      ? 'Keep it super short, slow, warm, and beginner-friendly (1-2 simple sentences).'
      : cefr === 'A2' || cefr === 'B1'
        ? 'Keep it friendly, natural, and conversational (1-2 short sentences).'
        : 'Speak at a natural conversational pace (1-2 sentences).';
  return `[Onboarding complete: the learner chose ${language} at level ${cefr}. Give a warm greeting in ${language} and ask one easy opening question. ${levelHint}]`;
}
