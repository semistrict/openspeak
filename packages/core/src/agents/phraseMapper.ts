import type { ModelEnvConfig } from '../config/env';
import { buildServerHeaders } from '../sync/doClient';
import type { PhraseSegment } from '../types';

export const PHRASE_MAPPING_JSON_SCHEMA = {
  name: 'phrase_mapping',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['fullTranslation', 'phrases'],
    properties: {
      fullTranslation: { type: 'string' },
      phrases: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'translation', 'literal'],
          properties: {
            text: { type: 'string' },
            translation: { type: 'string' },
            literal: { type: 'string' },
          },
        },
      },
    },
  },
} as const;

interface RawPhraseMappingResponse {
  fullTranslation: string;
  phrases: Array<{
    text: string;
    translation: string;
    literal: string;
  }>;
}

export interface PhraseMappingResult {
  fullTranslation: string;
  phrases: PhraseSegment[];
}

export function normalizePhraseMapping(
  originalText: string,
  raw: RawPhraseMappingResponse,
): PhraseMappingResult {
  const trimmedOriginal = originalText.trim();
  const validPhrases: PhraseSegment[] = (raw.phrases ?? [])
    .filter(p => typeof p.text === 'string' && p.text.length > 0)
    .map(p => ({
      text: p.text,
      translation: p.translation?.trim() || '',
      literal: p.literal?.trim() || undefined,
    }));

  if (validPhrases.length === 0) {
    return {
      fullTranslation: raw.fullTranslation?.trim() || trimmedOriginal,
      phrases: [
        {
          text: trimmedOriginal,
          translation: raw.fullTranslation?.trim() || trimmedOriginal,
        },
      ],
    };
  }

  // Reconcile whitespace so joining phrases preserves exact readability
  const normalized: PhraseSegment[] = [];
  let cursor = 0;
  for (const phrase of validPhrases) {
    const idx = trimmedOriginal.indexOf(phrase.text, cursor);
    if (idx > cursor) {
      const gap = trimmedOriginal.slice(cursor, idx);
      if (normalized.length > 0 && /^\s+$/.test(gap)) {
        const last = normalized[normalized.length - 1];
        if (last) {
          last.text += gap;
        }
      } else if (gap.length > 0) {
        normalized.push({ text: gap, translation: '' });
      }
      cursor = idx;
    }
    if (idx !== -1) {
      normalized.push(phrase);
      cursor = idx + phrase.text.length;
    } else {
      normalized.push(phrase);
    }
  }

  if (cursor > 0 && cursor < trimmedOriginal.length) {
    const trailing = trimmedOriginal.slice(cursor);
    if (normalized.length > 0 && /^[\s.,!?。、！？]+$/.test(trailing)) {
      const last = normalized[normalized.length - 1];
      if (last) {
        last.text += trailing;
      }
    } else {
      normalized.push({ text: trailing, translation: '' });
    }
  }

  return {
    fullTranslation: raw.fullTranslation?.trim() || trimmedOriginal,
    phrases: normalized,
  };
}

interface ChatCompletionsPayload {
  choices?: Array<{
    message?: {
      content?: string | null;
      refusal?: string | null;
    };
  }>;
  error?: { message?: string };
}

export async function mapMessagePhrases(
  text: string,
  learningLanguage: string | null,
  config: ModelEnvConfig,
  apiKey: string,
  messageId?: string,
): Promise<PhraseMappingResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { fullTranslation: '', phrases: [] };
  }

  const targetLang = learningLanguage?.trim() || 'the foreign language being learned';

  const systemPrompt = [
    'You segment a language-learning chat message into natural, meaningful multi-word phrases and map each phrase bidirectionally between English and the target language.',
    'Rules:',
    `1. Detect the language of the message: if it is in ${targetLang} (or any non-English language), translate each phrase into natural English. If the message is in English, translate each phrase INTO natural ${targetLang} (with phonetic reading in "literal" for non-Latin scripts like Japanese/Korean/Chinese/Hindi).`,
    '2. Group words that belong together grammatically or idiomatically (e.g. "me gustaría", "un café con leche", "Can I have", "気をつけて", "est-ce que") rather than splitting word-by-word.',
    '3. Every character of the input message MUST appear in order across the phrases array (attach trailing spaces or punctuation to their phrase so concatenating phrases reproduces the exact message).',
    '4. Keep each translation natural and concise. Put a brief literal/grammar note or phonetic reading in "literal" when helpful (otherwise empty string "").',
  ].join(' ');

  const userPrompt = [
    learningLanguage ? `Target language being learned: ${learningLanguage}` : '',
    `Message: ${trimmed}`,
  ]
    .filter(Boolean)
    .join('\n');

  const model = config.phraseMapperModel;
  const serverUrl = config.tokenServerUrl.trim();
  let parsed: RawPhraseMappingResponse;

  if (serverUrl.length > 0) {
    const endpoint = serverUrl.endsWith('/') ? `${serverUrl}map-phrases` : `${serverUrl}/map-phrases`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        model,
        systemPrompt,
        userPrompt,
        schema: PHRASE_MAPPING_JSON_SCHEMA,
        ...(messageId ? { messageId } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Phrase mapper server error (${res.status}): ${body || res.statusText}`);
    }
    parsed = (await res.json()) as RawPhraseMappingResponse;
  } else {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      throw new Error('OpenAI API key is required for phrase mapping.');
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
          json_schema: PHRASE_MAPPING_JSON_SCHEMA,
        },
      }),
    });

    const payload = (await res.json()) as ChatCompletionsPayload;
    if (!res.ok) {
      throw new Error(payload.error?.message ?? `Phrase mapper error (${res.status}).`);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('Phrase mapper returned an empty response.');
    }
    parsed = JSON.parse(content) as RawPhraseMappingResponse;
  }

  return normalizePhraseMapping(trimmed, parsed);
}
