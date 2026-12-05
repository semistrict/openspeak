# OpenSpeak

An open-source, real-time voice language-learning companion for **macOS** (Electron) and **iOS** (Expo / React Native), backed by **Cloudflare Workers + Durable Objects** (`@earendil-works/pi-durable`), **Bouncer** post-quantum login, and OpenAI's latest 2026 audio & reasoning models.

## Features

- **Web & iOS Home Screen PWA (`https://openspeak.semistrict.com`)**: Hosted directly on Cloudflare Workers Static Assets — open in Safari on iPhone and tap **Share → Add to Home Screen** for a full-screen standalone app.
- **Real-time Voice Immersion (`gpt-realtime-2.1`)**: Speak naturally (Push-to-Talk by default or hands-free VAD) in any language with an adaptive tutor that speaks only in your target language.
- **In-Context Forked Translations (`@earendil-works/pi-durable` + `gpt-6.2-sol`)**: When you speak in English or mix languages, a background agent continuously shadowing the conversation forks at your exact turn to produce a natural, context-aware target-language phrasing.
- **Native-Speaker Speak Aloud (`gpt-realtime-2.1-mini`)**: Hear your translations, any clicked phrase, or any tutor reply pronounced verbatim by a native voice, cached in Durable Object SQLite.
- **Inline Personalized Stories & Interactive Scenes**: Generate i+1 listening stories with synced transcripts and animated vocabulary dioramas right inside the chat stream — collapsible in place so they never clutter the transcript.
- **Click-to-Translate & Stealth SRS**: Click/tap any phrase in chat or stories for instant translation and automatic FSRS-5 spaced-repetition recycling + CEFR proficiency tracking.
- **Bouncer Login**: Passwordless Post-Quantum (`ML-DSA-65`) OIDC Device Flow via [`bouncer.semistrict.com`](https://bouncer.semistrict.com) (plus email magic-link fallback).

## Monorepo Layout

- `packages/core` — Shared TypeScript protocol, CEFR & FSRS-5 pedagogy, context harness, and DO sync client
- `worker` — Cloudflare Worker + SQLite Durable Objects (`OpenSpeakDO`, `AuthDO`), `pi-durable` agents, Bouncer auth (via the [`@bouncer/client`](https://bouncer.semistrict.com/docs/typescript) SDK, resolved from Bouncer's own registry per `worker/.npmrc`), and Realtime TTS
- `desktop` — macOS Electron companion app
- `mobile` — Expo / React Native iOS app

## Quick Start

```bash
cp .env.example .env
pnpm install
```

### Deploy Backend (Cloudflare Workers)

```bash
cd worker
pnpm exec cf deploy
```

Set `OPENAI_API_KEY` and `JWT_SECRET` as Worker secrets, then point `OPENSPEAK_TOKEN_SERVER_URL` in `.env` at your Worker URL.

### Run Desktop (macOS)

```bash
pnpm --filter openspeak-desktop build
pnpm desktop
```

### Run Mobile (iOS)

```bash
pnpm expo
```

### Test & Typecheck

```bash
pnpm typecheck && pnpm test
cd worker && pnpm typecheck && pnpm test
```

## License

[MIT](./LICENSE)
