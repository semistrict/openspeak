import type { ModelEnvConfig } from '../config/env';
import { buildServerHeaders } from '../sync/doClient';
import type {
  LearningScene,
  SceneAmbientProp,
  SceneAnimationSpeed,
  SceneAnimationType,
  SceneItem,
} from '../types';

export interface SceneDesignRequest {
  topic: string;
  language: string;
  focusWords?: string[];
  settingHint?: string;
}

interface RawSceneResponse {
  title: string;
  settingDescription: string;
  palette: {
    skyTop: string;
    skyBottom: string;
    groundColor: string;
    accentColor: string;
  };
  ambientProps: Array<{
    id: string;
    emoji: string;
    x: number;
    y: number;
    scale: number;
    animation: SceneAnimationType;
    speed: SceneAnimationSpeed;
  }>;
  items: Array<{
    id: string;
    emoji: string;
    targetWord: string;
    translation: string;
    phonetic: string;
    examplePhrase: string;
    x: number;
    y: number;
    accentColor: string;
    animation: SceneAnimationType;
    speed: SceneAnimationSpeed;
  }>;
}

const ANIMATION_ENUM: readonly SceneAnimationType[] = [
  'float',
  'bounce',
  'pulse',
  'sway',
  'orbit',
  'slide',
  'wiggle',
];

const SPEED_ENUM: readonly SceneAnimationSpeed[] = ['slow', 'normal', 'lively'];

export const LEARNING_SCENE_JSON_SCHEMA = {
  name: 'learning_scene',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'settingDescription', 'palette', 'ambientProps', 'items'],
    properties: {
      title: { type: 'string' },
      settingDescription: { type: 'string' },
      palette: {
        type: 'object',
        additionalProperties: false,
        required: ['skyTop', 'skyBottom', 'groundColor', 'accentColor'],
        properties: {
          skyTop: { type: 'string' },
          skyBottom: { type: 'string' },
          groundColor: { type: 'string' },
          accentColor: { type: 'string' },
        },
      },
      ambientProps: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'emoji', 'x', 'y', 'scale', 'animation', 'speed'],
          properties: {
            id: { type: 'string' },
            emoji: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            scale: { type: 'number' },
            animation: { type: 'string', enum: [...ANIMATION_ENUM] },
            speed: { type: 'string', enum: [...SPEED_ENUM] },
          },
        },
      },
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'id',
            'emoji',
            'targetWord',
            'translation',
            'phonetic',
            'examplePhrase',
            'x',
            'y',
            'accentColor',
            'animation',
            'speed',
          ],
          properties: {
            id: { type: 'string' },
            emoji: { type: 'string' },
            targetWord: { type: 'string' },
            translation: { type: 'string' },
            phonetic: { type: 'string' },
            examplePhrase: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            accentColor: { type: 'string' },
            animation: { type: 'string', enum: [...ANIMATION_ENUM] },
            speed: { type: 'string', enum: [...SPEED_ENUM] },
          },
        },
      },
    },
  },
} as const;

export function buildSceneDesignerPrompts(request: SceneDesignRequest): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    'You are a whimsical, playful storybook language-learning scene designer.',
    'Design a compact, lively, visually cohesive animated mini-scene to teach 4 to 6 high-value vocabulary words in the requested target language.',
    'Coordinates x and y are normalized between 0.12 and 0.88 (0,0 is top-left, 1,1 is bottom-right).',
    'Spread interactive items cleanly across the stage so they do NOT overlap (maintain at least 0.22 distance between items, keep items in y between 0.28 and 0.82).',
    'Include 2 to 4 playful ambientProps (clouds, lanterns, steam, stars, birds, waves) using fitting animations.',
    'Use bright, cheerful, warm picture-book hex colors for skyTop, skyBottom, groundColor, and punchy accentColors.',
    'Use short slug-style unique IDs for items (e.g. "croissant", "coffee", "receipt").',
    'Provide accurate targetWord (with article if helpful in that language), concise English translation, approachable phonetic pronunciation guide, and one natural examplePhrase in the target language.',
  ].join(' ');

  const focusLine =
    request.focusWords && request.focusWords.length > 0
      ? `Focus words to include if natural: ${request.focusWords.join(', ')}.`
      : '';
  const settingLine = request.settingHint ? `Setting details: ${request.settingHint}.` : '';

  const userPrompt = [
    `Target language: ${request.language}`,
    `Scenario topic: ${request.topic}`,
    focusLine,
    settingLine,
  ]
    .filter(Boolean)
    .join('\n');

  return { systemPrompt, userPrompt };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return (min + max) / 2;
  }
  return Math.max(min, Math.min(max, value));
}

function sanitizeHex(color: string, fallback: string): string {
  const trimmed = color.trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed) ? trimmed : fallback;
}

function sanitizeAnimation(value: string): SceneAnimationType {
  return (ANIMATION_ENUM as readonly string[]).includes(value)
    ? (value as SceneAnimationType)
    : 'float';
}

function sanitizeSpeed(value: string): SceneAnimationSpeed {
  return (SPEED_ENUM as readonly string[]).includes(value)
    ? (value as SceneAnimationSpeed)
    : 'normal';
}

export function normalizeDesignedScene(
  raw: RawSceneResponse,
  language: string,
  model: string,
  now = Date.now(),
): LearningScene {
  const ambientProps: SceneAmbientProp[] = (raw.ambientProps ?? []).slice(0, 5).map((prop, idx) => ({
    id: prop.id?.trim() || `ambient-${idx}`,
    emoji: prop.emoji?.trim() || '✨',
    x: clamp(prop.x, 0.06, 0.94),
    y: clamp(prop.y, 0.08, 0.45),
    scale: clamp(prop.scale, 0.65, 1.5),
    animation: sanitizeAnimation(prop.animation),
    speed: sanitizeSpeed(prop.speed),
  }));

  const items: SceneItem[] = (raw.items ?? []).slice(0, 6).map((item, idx) => ({
    id: item.id?.trim() || `item-${idx}`,
    emoji: item.emoji?.trim() || '💬',
    targetWord: item.targetWord?.trim() || 'Word',
    translation: item.translation?.trim() || '',
    phonetic: item.phonetic?.trim() || '',
    examplePhrase: item.examplePhrase?.trim() || '',
    x: clamp(item.x, 0.12, 0.88),
    y: clamp(item.y, 0.24, 0.82),
    accentColor: sanitizeHex(item.accentColor, '#FF5E3A'),
    animation: sanitizeAnimation(item.animation),
    speed: sanitizeSpeed(item.speed),
    state: 'idle',
  }));

  return {
    id: `scene-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title: raw.title?.trim() || 'Vocabulary Scene',
    settingDescription: raw.settingDescription?.trim() || '',
    language,
    designedByModel: model,
    createdAt: now,
    palette: {
      skyTop: sanitizeHex(raw.palette?.skyTop ?? '', '#BCE7FD'),
      skyBottom: sanitizeHex(raw.palette?.skyBottom ?? '', '#FFF1C9'),
      groundColor: sanitizeHex(raw.palette?.groundColor ?? '', '#A7E8BD'),
      accentColor: sanitizeHex(raw.palette?.accentColor ?? '', '#FF5E3A'),
    },
    ambientProps,
    items,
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

export async function designLearningScene(
  request: SceneDesignRequest,
  config: ModelEnvConfig,
  apiKey: string,
): Promise<LearningScene> {
  const model = config.sceneDesignerModel;
  const { systemPrompt, userPrompt } = buildSceneDesignerPrompts(request);
  const serverUrl = config.tokenServerUrl.trim();

  if (serverUrl.length > 0) {
    const endpoint = serverUrl.endsWith('/')
      ? `${serverUrl}design-scene`
      : `${serverUrl}/design-scene`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildServerHeaders(apiKey),
      body: JSON.stringify({
        model,
        systemPrompt,
        userPrompt,
        schema: LEARNING_SCENE_JSON_SCHEMA,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Scene designer server error (${res.status}): ${text || res.statusText}`);
    }
    const raw = (await res.json()) as RawSceneResponse;
    return normalizeDesignedScene(raw, request.language, model);
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('OpenAI API key is required to run the Scene Designer sub-agent.');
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
        json_schema: LEARNING_SCENE_JSON_SCHEMA,
      },
    }),
  });

  const payload = (await res.json()) as ChatCompletionsPayload;
  if (!res.ok) {
    throw new Error(payload.error?.message ?? `Scene designer error (${res.status}).`);
  }

  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    const refusal = payload.choices?.[0]?.message?.refusal;
    throw new Error(refusal ?? 'Scene designer returned an empty response.');
  }

  const parsed = JSON.parse(content) as RawSceneResponse;
  return normalizeDesignedScene(parsed, request.language, model);
}
