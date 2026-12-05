import http from 'node:http';

try {
  process.loadEnvFile();
} catch {
  // .env is optional if env vars are supplied directly
}

const PORT = Number(process.env.PORT ?? 8787);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? '';
const OPENAI_API_BASE_URL = (process.env.OPENAI_API_BASE_URL ?? 'https://api.openai.com/v1').replace(
  /\/+$/,
  '',
);
const DEFAULT_REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL ?? 'gpt-realtime-2.1';
const DEFAULT_REALTIME_VOICE = process.env.OPENAI_REALTIME_VOICE ?? 'marin';
const DEFAULT_SUBAGENT_MODEL = process.env.OPENAI_SCENE_DESIGNER_MODEL ?? 'gpt-6.2-sol';

interface SessionRequestBody {
  model?: string;
  voice?: string;
  instructions?: string;
}

interface StructuredCompletionRequestBody {
  model?: string;
  systemPrompt?: string;
  userPrompt?: string;
  schema?: Record<string, unknown>;
}

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const buf = await readRawBody(req);
  if (buf.length === 0) {
    return {} as T;
  }
  return JSON.parse(buf.toString('utf8')) as T;
}

async function handleStructuredChat(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  wrapAnswer = false,
): Promise<void> {
  try {
    const body = await readJsonBody<StructuredCompletionRequestBody>(req);
    const response = await fetch(`${OPENAI_API_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: body.model ?? DEFAULT_SUBAGENT_MODEL,
        messages: [
          { role: 'system', content: body.systemPrompt ?? '' },
          { role: 'user', content: body.userPrompt ?? '' },
        ],
        response_format: body.schema
          ? { type: 'json_schema', json_schema: body.schema }
          : undefined,
      }),
    });

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      error?: { message?: string };
    };
    if (!response.ok) {
      res.writeHead(response.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: payload.error?.message ?? 'OpenAI request failed' }));
      return;
    }

    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Model returned empty content' }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(wrapAnswer ? JSON.stringify({ answer: content }) : content);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected server error';
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: message }));
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (!OPENAI_API_KEY) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'OPENAI_API_KEY is not set on the server.' }));
    return;
  }

  if (req.method === 'POST' && req.url === '/session') {
    try {
      const body = await readJsonBody<SessionRequestBody>(req);
      const response = await fetch(`${OPENAI_API_BASE_URL}/realtime/client_secrets`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          session: {
            type: 'realtime',
            model: body.model ?? DEFAULT_REALTIME_MODEL,
            instructions: body.instructions,
            audio: {
              output: {
                voice: body.voice ?? DEFAULT_REALTIME_VOICE,
              },
            },
          },
        }),
      });

      const text = await response.text();
      res.writeHead(response.status, { 'Content-Type': 'application/json' });
      res.end(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected server error';
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    }
    return;
  }

  if (
    req.method === 'POST' &&
    (req.url === '/design-scene' || req.url === '/compress-context' || req.url === '/map-phrases')
  ) {
    await handleStructuredChat(req, res, false);
    return;
  }

  if (req.method === 'POST' && req.url === '/ask-ambient') {
    await handleStructuredChat(req, res, true);
    return;
  }

  if (req.method === 'POST' && req.url === '/transcribe') {
    try {
      const rawBody = await readRawBody(req);
      const contentType = req.headers['content-type'] ?? '';
      const response = await fetch(`${OPENAI_API_BASE_URL}/audio/transcriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': contentType,
        },
        body: new Uint8Array(rawBody),
      });
      const text = await response.text();
      res.writeHead(response.status, { 'Content-Type': 'application/json' });
      res.end(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Transcription proxy error';
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found.' }));
});

server.listen(PORT, () => {
  console.log(`OpenSpeak server listening on http://localhost:${PORT}`);
  console.log(`  Realtime model: ${DEFAULT_REALTIME_MODEL} (voice: ${DEFAULT_REALTIME_VOICE})`);
  console.log(`  Sub-agents:     ${DEFAULT_SUBAGENT_MODEL}`);
});
