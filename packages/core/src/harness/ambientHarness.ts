import type { ModelEnvConfig } from '../config/env';
import { buildServerHeaders } from '../sync/doClient';
import {
  createEmptyAmbientContext,
  type AmbientContext,
  type AmbientUtterance,
} from '../types';

export const AMBIENT_COMPRESSION_JSON_SCHEMA = {
  name: 'ambient_summary',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'topics'],
    properties: {
      summary: { type: 'string' },
      topics: {
        type: 'array',
        items: { type: 'string' },
      },
    },
  },
} as const;

export function isAmbientStale(
  ambient: AmbientContext,
  resetMs: number,
  now = Date.now(),
): boolean {
  if (ambient.lastHeardAt === null) {
    return false;
  }
  return now - ambient.lastHeardAt > resetMs;
}

export function ensureFreshAmbientContext(
  ambient: AmbientContext,
  resetMs: number,
  now = Date.now(),
): { ambient: AmbientContext; wasReset: boolean } {
  if (isAmbientStale(ambient, resetMs, now)) {
    return {
      ambient: createEmptyAmbientContext(now),
      wasReset: true,
    };
  }
  return { ambient, wasReset: false };
}

export function appendAmbientUtterance(
  ambient: AmbientContext,
  text: string,
  resetMs: number,
  now = Date.now(),
): { ambient: AmbientContext; utterance: AmbientUtterance; wasReset: boolean } {
  const { ambient: base, wasReset } = ensureFreshAmbientContext(ambient, resetMs, now);
  const utterance: AmbientUtterance = {
    id: `amb-u-${now}-${Math.random().toString(36).slice(2, 6)}`,
    text: text.trim(),
    timestamp: now,
  };
  return {
    wasReset,
    utterance,
    ambient: {
      ...base,
      startedAt: base.startedAt || now,
      lastHeardAt: now,
      utterances: [...base.utterances, utterance],
    },
  };
}

export function shouldCompressAmbient(ambient: AmbientContext): boolean {
  return ambient.utterances.length - ambient.compressedUpToIndex >= 14;
}

interface ChatCompletionsPayload {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: { message?: string };
}

export async function compressAmbientContext(
  ambient: AmbientContext,
  learningLanguage: string | null,
  config: ModelEnvConfig,
  apiKey: string,
): Promise<AmbientContext | null> {
  const keepRecent = 6;
  const targetEnd = Math.max(0, ambient.utterances.length - keepRecent);
  if (targetEnd <= ambient.compressedUpToIndex) {
    return null;
  }

  const lines = ambient.utterances
    .slice(ambient.compressedUpToIndex, targetEnd)
    .map(u => u.text)
    .join('\n');

  const systemPrompt = [
    'You are an ambient listening sub-agent summarizing a TV show, movie, or real-world conversation for a language learner.',
    'Merge the existing summary with the new overheard lines into a concise plot/context summary (under 140 words) plus key characters, idioms, or topics.',
  ].join(' ');

  const userPrompt = [
    learningLanguage ? `Target language: ${learningLanguage}` : '',
    `Previous summary: ${ambient.summary || '(none)'}`,
    `Previous topics: ${ambient.topics.join(', ') || '(none)'}`,
    'New overheard lines:',
    lines,
  ]
    .filter(Boolean)
    .join('\n\n');

  const model = config.sceneDesignerModel;
  const serverUrl = config.tokenServerUrl.trim();
  let parsed: { summary: string; topics: string[] };

  if (serverUrl.length > 0) {
    const endpoint = serverUrl.endsWith('/')
      ? `${serverUrl}compress-context`
      : `${serverUrl}/compress-context`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        model,
        systemPrompt,
        userPrompt,
        schema: AMBIENT_COMPRESSION_JSON_SCHEMA,
      }),
    });
    if (!res.ok) {
      throw new Error(`Ambient compression error (${res.status}).`);
    }
    parsed = (await res.json()) as { summary: string; topics: string[] };
  } else {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      return null;
    }
    const res = await fetch(`${config.apiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: AMBIENT_COMPRESSION_JSON_SCHEMA,
        },
      }),
    });
    const payload = (await res.json()) as ChatCompletionsPayload;
    if (!res.ok) {
      throw new Error(payload.error?.message ?? `Ambient compression error (${res.status}).`);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      return null;
    }
    parsed = JSON.parse(content) as { summary: string; topics: string[] };
  }

  return {
    ...ambient,
    compressedUpToIndex: targetEnd,
    summary: parsed.summary?.trim() || ambient.summary,
    topics: Array.isArray(parsed.topics) ? parsed.topics.slice(0, 16) : ambient.topics,
  };
}

export async function askAmbientSubagent(
  question: string,
  ambient: AmbientContext,
  learningLanguage: string | null,
  config: ModelEnvConfig,
  apiKey: string,
): Promise<string> {
  const fresh = ensureFreshAmbientContext(ambient, config.ambientResetMs);
  const ctx = fresh.ambient;

  if (ctx.utterances.length === 0 && !ctx.summary) {
    return fresh.wasReset
      ? 'It has been over an hour since the last ambient clip, so I reset my listening memory. Tap Listen to capture new audio.'
      : 'I haven’t heard any ambient conversation yet. Tap Listen while your show or conversation is playing, then ask me anything about it!';
  }

  const recentLines = ctx.utterances
    .slice(-14)
    .map(u => `- ${u.text}`)
    .join('\n');

  const systemPrompt = [
    'You are an ambient listening sub-agent helping a language learner understand a TV show, movie, or real-world conversation they are listening to.',
    'Answer the user’s question clearly, concisely, and helpfully based on the overheard context below.',
    'Quote relevant short phrases from what was heard and explain idioms, nuance, or plot context cleanly.',
  ].join(' ');

  const userPrompt = [
    learningLanguage ? `Target language: ${learningLanguage}` : '',
    ctx.summary ? `Earlier summary: ${ctx.summary}` : '',
    ctx.topics.length > 0 ? `Key topics/characters: ${ctx.topics.join(', ')}` : '',
    'Recent overheard transcript:',
    recentLines,
    '',
    `User question: ${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const model = config.sceneDesignerModel;
  const serverUrl = config.tokenServerUrl.trim();

  if (serverUrl.length > 0) {
    const endpoint = serverUrl.endsWith('/') ? `${serverUrl}ask-ambient` : `${serverUrl}/ask-ambient`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        question,
        targetLanguage: learningLanguage,
        model,
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Ambient sub-agent server error (${res.status}): ${body || res.statusText}`);
    }
    const data = (await res.json()) as { answer?: string };
    return data.answer?.trim() || 'I could not answer that from the ambient transcript.';
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('OpenAI API key is required to query the ambient sub-agent.');
  }

  const res = await fetch(`${config.apiBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${trimmedKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  const payload = (await res.json()) as ChatCompletionsPayload;
  if (!res.ok) {
    throw new Error(payload.error?.message ?? `Ambient sub-agent error (${res.status}).`);
  }
  return payload.choices?.[0]?.message?.content?.trim() || 'I could not answer that right now.';
}
