import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { initPedagogyTables } from "../src/pedagogy/schema.ts";
import {
	appendShadowTurnToRootConv,
	createTranslatorExtension,
	ensureRecentHistoryInRootConv,
	initTranslatorTables,
	isDefinitelyAlreadyTargetScript,
	pruneTtsCache,
	synthesizePhraseAudio,
} from "../src/pedagogy/translatorAgent.ts";

describe("pi-durable shadow follower, fork context inheritance & cached TTS", () => {
	it("skips pure non-Latin target script turns while catching English and mixed turns", () => {
		expect(isDefinitelyAlreadyTargetScript("おはようございます", "japanese")).toBe(true);
		expect(isDefinitelyAlreadyTargetScript("コーヒーをください", "japanese")).toBe(true);
		expect(isDefinitelyAlreadyTargetScript("Wait, コーヒーをください", "japanese")).toBe(false);
		expect(isDefinitelyAlreadyTargetScript("How do I say that?", "japanese")).toBe(false);
		expect(isDefinitelyAlreadyTargetScript("Hola, ¿cómo estás?", "spanish")).toBe(false);
	});

	it("mirrors live turns into #rootConv with real model messages and forks at any turn without mutating #rootConv", async () => {
		const id = env.OPENSPEAK_DO.idFromName("translator-fork-test");
		const stub = env.OPENSPEAK_DO.get(id);

		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			initPedagogyTables(sql);
			initTranslatorTables(sql);

			const storage = await openDurableObjectSqliteStorage(state.storage, {
				prefix: "pi_tr_test_",
			});
			const registry = createRegistry();
			const translatorExt = createTranslatorExtension({ sql });
			registry.install(translatorExt);

			const harness = await Harness.open(
				storage,
				{
					models: () => createModels({}),
					registry,
				},
				BACKGROUND_CONTEXT,
			);

			const rootConv = await harness.root(BACKGROUND_CONTEXT, {
				agent: {
					model: { provider: "openai", modelId: "gpt-6.2-sol" },
					extensions: [],
					instructions: "Shadow conversation follower.",
				},
			});

			// Seed messages into openspeak_messages
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT,
					pi_entry_id INTEGER,
					contextual_translation_json TEXT
				)`,
			);
			const t0 = 1_760_000_000_000;
			sql.exec(
				`INSERT INTO openspeak_messages (id, role, text, timestamp, language_key) VALUES
					('m1', 'assistant', '¿Cuál taza prefieres, la azul o la roja?', ?, 'spanish'),
					('m2', 'user', 'No, the other one on the left!', ?, 'spanish')`,
				t0,
				t0 + 5_000,
			);

			await ensureRecentHistoryInRootConv(sql, rootConv, "gpt-6.2-sol", 10);

			// Re-calling appendShadowTurnToRootConv must deduplicate via pi_entry_id
			const m2EntryFirst = sql
				.exec<{ pi_entry_id: number | null }>(
					"SELECT pi_entry_id FROM openspeak_messages WHERE id = 'm2'",
				)
				.toArray()[0]?.pi_entry_id;
			expect(m2EntryFirst).toBeGreaterThan(0);

			const m2EntrySecond = await appendShadowTurnToRootConv(sql, rootConv, "gpt-6.2-sol", {
				id: "m2",
				role: "user",
				text: "No, the other one on the left!",
				timestamp: t0 + 5_000,
				languageKey: "spanish",
			});
			expect(Number(m2EntrySecond)).toBe(m2EntryFirst);

			// Verify rootConv context has both real model messages in order
			const rootCtxBefore = await rootConv.context(BACKGROUND_CONTEXT);
			expect(rootCtxBefore.messages).toHaveLength(2);
			expect(rootCtxBefore.messages[0]?.role).toBe("assistant");
			expect(rootCtxBefore.messages[1]?.role).toBe("user");

			// Fork at m2 -> inherits full preceding conversation context, isolated from rootConv
			const fork = await rootConv.fork(
				m2EntryFirst as never,
				{
					ownership: { kind: "ownerless" },
					agent: {
						model: { provider: "openai", modelId: "gpt-6.2-sol" },
						extensions: [translatorExt],
						instructions: "Translator fork.",
					},
				},
				BACKGROUND_CONTEXT,
			);

			const forkCtx = await fork.context(BACKGROUND_CONTEXT);
			expect(forkCtx.messages).toHaveLength(2);
			expect(forkCtx.messages[1]?.role).toBe("user");

			// Append an extra entry on the fork and confirm rootConv stays untouched
			await fork.commit(
				async (tx) =>
					tx.appendEntry(fork.id, {
						kind: "openspeak.fork_note",
						model: [{ role: "user", content: "Translate latest turn", timestamp: t0 + 6_000 }],
					}),
				BACKGROUND_CONTEXT,
			);

			const forkCtxAfter = await fork.context(BACKGROUND_CONTEXT);
			const rootCtxAfter = await rootConv.context(BACKGROUND_CONTEXT);
			expect(forkCtxAfter.messages).toHaveLength(3);
			expect(rootCtxAfter.messages).toHaveLength(2);

			await harness.close(BACKGROUND_CONTEXT);
		});
	});

	it("synthesizes phrase WAV audio via gpt-realtime-2.1-mini WebSocket with caching and LRU pruning", async () => {
		const id = env.OPENSPEAK_DO.idFromName("translator-tts-test");
		const stub = env.OPENSPEAK_DO.get(id);

		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			initTranslatorTables(sql);

			const urlsHit: string[] = [];
			const sentClientEvents: Array<{ type?: string; session?: { audio?: { output?: { voice?: string } } } }> = [];
			// 2400 bytes of PCM16 @ 24kHz mono = 50ms of audio
			const fakePcm = new Uint8Array(2400);
			fakePcm.fill(0x2a);
			let pcmBin = "";
			for (let i = 0; i < fakePcm.length; i += 1) {
				pcmBin += String.fromCharCode(fakePcm[i] ?? 0);
			}
			const fakePcmB64 = btoa(pcmBin);

			const mockFetch: typeof fetch = async (input) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				urlsHit.push(url);
				const pair = new WebSocketPair();
				const [client, server] = Object.values(pair);
				server.accept();
				server.addEventListener("message", (evt) => {
					const parsed = JSON.parse(String(evt.data)) as {
						type?: string;
						session?: { audio?: { output?: { voice?: string } } };
					};
					sentClientEvents.push(parsed);
					if (parsed.type === "response.create") {
						server.send(
							JSON.stringify({
								type: "response.output_audio.delta",
								delta: fakePcmB64,
							}),
						);
						server.send(
							JSON.stringify({
								type: "response.done",
								response: { status: "completed" },
							}),
						);
					}
				});
				queueMicrotask(() => {
					server.send(JSON.stringify({ type: "session.created" }));
				});
				return new Response(null, { status: 101, webSocket: client });
			};

			const first = await synthesizePhraseAudio({
				sql,
				apiKey: "test-key",
				baseUrl: "https://mock.openai.test/v1",
				ttsModel: "gpt-realtime-2.1-mini",
				text: "No, la otra de la izquierda.",
				language: "Spanish",
				cefr: "A2",
				now: 1000,
				fetchFn: mockFetch,
			});
			expect(first.cached).toBe(false);
			expect(first.mimeType).toBe("audio/wav");
			expect(first.audioBytes.byteLength).toBe(44 + fakePcm.byteLength);
			// Verify standard RIFF/WAVE header
			expect(String.fromCharCode(...first.audioBytes.slice(0, 4))).toBe("RIFF");
			expect(String.fromCharCode(...first.audioBytes.slice(8, 12))).toBe("WAVE");
			expect(first.model).toBe("gpt-realtime-2.1-mini:marin");
			expect(urlsHit).toEqual(["https://mock.openai.test/v1/realtime?model=gpt-realtime-2.1-mini"]);
			expect(sentClientEvents.find((e) => e.type === "session.update")?.session?.audio?.output?.voice).toBe("marin");

			// Second call hits DO SQLite cache with 0 network requests!
			const second = await synthesizePhraseAudio({
				sql,
				apiKey: "test-key",
				baseUrl: "https://mock.openai.test/v1",
				ttsModel: "gpt-realtime-2.1-mini",
				text: "No, la otra de la izquierda.",
				language: "Spanish",
				cefr: "A2",
				now: 2000,
				fetchFn: mockFetch,
			});
			expect(second.cached).toBe(true);
			expect(second.mimeType).toBe("audio/wav");
			expect(urlsHit).toHaveLength(1);

			// Add a second distinct clip and prune to keepLatest=1
			await synthesizePhraseAudio({
				sql,
				apiKey: "test-key",
				baseUrl: "https://mock.openai.test/v1",
				ttsModel: "gpt-realtime-2.1-mini",
				text: "¡Qué rico!",
				language: "Spanish",
				cefr: "A2",
				now: 3000,
				fetchFn: mockFetch,
			});
			const pruned = pruneTtsCache(sql, 1);
			expect(pruned).toBe(1);

			// Verify verbatim guard: if attempt #1 paraphrases, automatically retries and returns verbatim attempt #2
			let paraphraseAttempts = 0;
			const retryFetch: typeof fetch = async () => {
				paraphraseAttempts += 1;
				const attempt = paraphraseAttempts;
				const pair = new WebSocketPair();
				const [client, server] = Object.values(pair);
				server.accept();
				server.addEventListener("message", (evt) => {
					const parsed = JSON.parse(String(evt.data)) as { type?: string };
					if (parsed.type === "response.create") {
						server.send(
							JSON.stringify({
								type: "response.output_audio.delta",
								delta: fakePcmB64,
							}),
						);
						server.send(
							JSON.stringify({
								type: "response.output_audio_transcript.done",
								transcript:
									attempt === 1
										? "Por supuesto, vamos a comer algo."
										: "comida y un mapa.",
							}),
						);
						server.send(
							JSON.stringify({
								type: "response.done",
								response: { status: "completed" },
							}),
						);
					}
				});
				queueMicrotask(() => {
					server.send(JSON.stringify({ type: "session.created" }));
				});
				return new Response(null, { status: 101, webSocket: client });
			};
			const retried = await synthesizePhraseAudio({
				sql,
				apiKey: "test-key",
				baseUrl: "https://mock.openai.test/v1",
				ttsModel: "gpt-realtime-2.1-mini",
				text: "comida y un mapa.",
				language: "Spanish",
				cefr: "A2",
				now: 4000,
				fetchFn: retryFetch,
			});
			expect(paraphraseAttempts).toBe(2);
			expect(retried.mimeType).toBe("audio/wav");
		});
	});

	it("blocks unauthenticated /translate-turn and /tts requests with 401", async () => {
		const trRes = await SELF.fetch("https://example.com/translate-turn", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ messageId: "m1" }),
		});
		expect(trRes.status).toBe(401);

		const ttsRes = await SELF.fetch("https://example.com/tts", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: "Hola", language: "Spanish" }),
		});
		expect(ttsRes.status).toBe(401);
	});
});
