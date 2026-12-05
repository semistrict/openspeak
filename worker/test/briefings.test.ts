import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import {
	allocateSegmentTimestamps,
	BRIEFING_JSON_SCHEMA,
	buildBriefingAudioResponse,
	buildBriefingPrompts,
	computeTextSpeechWeight,
	ensureBriefingTables,
	estimateMp3DurationMs,
	generateListeningBriefing,
	getCefrTtsSpeed,
	getLatestBriefing,
	INTER_SEGMENT_PAUSE_MS,
	listBriefings,
	markBriefingListened,
	normalizeSegmentPhrases,
	pruneBriefingAudio,
	resolveTtsVoiceForLanguage,
	type CefrLevel,
} from "../src/pedagogy/briefingGenerator.ts";

/**
 * Construct valid MPEG1 Layer III 128kbps 44.1kHz CBR frames for duration parsing tests.
 * Each frame is floor((1152/8 * 128000) / 44100) = 417 bytes (~26.122ms).
 */
function makeSyntheticMpeg1Mp3(frameCount: number, withId3v2 = false): Uint8Array {
	const frameSize = 417;
	const id3Size = withId3v2 ? 20 : 0;
	const totalBytes = id3Size + frameCount * frameSize;
	const buf = new Uint8Array(totalBytes);

	if (withId3v2) {
		// "ID3" v2.3, 10-byte payload (syncsafe size = 10)
		buf[0] = 0x49;
		buf[1] = 0x44;
		buf[2] = 0x33;
		buf[3] = 0x03;
		buf[4] = 0x00;
		buf[5] = 0x00;
		buf[6] = 0x00;
		buf[7] = 0x00;
		buf[8] = 0x00;
		buf[9] = 10;
	}

	for (let f = 0; f < frameCount; f += 1) {
		const offset = id3Size + f * frameSize;
		// 0xFF 0xFB => sync (11 bits), MPEG1 (11), Layer III (01), no CRC (1)
		// 0x90 => bitrate index 9 (128kbps), sampleRate index 0 (44.1kHz), padding 0
		// 0x00 => stereo
		buf[offset] = 0xff;
		buf[offset + 1] = 0xfb;
		buf[offset + 2] = 0x90;
		buf[offset + 3] = 0x00;
	}

	return buf;
}

/**
 * Construct MPEG2 Layer III 64kbps 24kHz CBR frames (OpenAI TTS style).
 * Each frame is floor((576/8 * 64000) / 24000) = 192 bytes (24ms per frame).
 */
function makeSyntheticMpeg2Mp3(frameCount: number): Uint8Array {
	const frameSize = 192;
	const buf = new Uint8Array(frameCount * frameSize);
	for (let f = 0; f < frameCount; f += 1) {
		const offset = f * frameSize;
		// 0xFF 0xF3 => sync (11 bits), MPEG2 (10), Layer III (01), no CRC (1)
		// 0x84 => bitrate index 8 (64kbps for MPEG2 L3), sampleRate index 1 (24kHz), padding 0
		buf[offset] = 0xff;
		buf[offset + 1] = 0xf3;
		buf[offset + 2] = 0x84;
		buf[offset + 3] = 0x00;
	}
	return buf;
}

describe("getCefrTtsSpeed", () => {
	it("maps every CEFR band to its calibrated speech speed", () => {
		const expected: Record<CefrLevel, number> = {
			A0: 0.85,
			A1: 0.85,
			A2: 0.92,
			B1: 0.97,
			B2: 1.0,
			C1: 1.0,
			C2: 1.0,
		};

		for (const [level, speed] of Object.entries(expected) as Array<[CefrLevel, number]>) {
			expect(getCefrTtsSpeed(level)).toBe(speed);
		}
	});
});

describe("resolveTtsVoiceForLanguage", () => {
	const supportedVoices = new Set(["marin", "coral", "shimmer", "sage", "alloy", "verse"]);

	it("maps languages to supported gpt-4o-mini-tts voices with native-accent instructions", () => {
		const ja = resolveTtsVoiceForLanguage("Japanese", "A1");
		expect(supportedVoices.has(ja.voice)).toBe(true);
		expect(ja.voice).toBe("shimmer");
		expect(ja.instructions).toContain("authentic native Japanese accent");
		expect(ja.instructions).toContain("unhurried");

		const fr = resolveTtsVoiceForLanguage("French", "B1");
		expect(fr.voice).toBe("coral");
		expect(fr.instructions).toContain("authentic native French accent");

		const de = resolveTtsVoiceForLanguage("German", "B2");
		expect(de.voice).toBe("sage");
		expect(de.instructions).toContain("authentic native German accent");

		const zh = resolveTtsVoiceForLanguage("Mandarin Chinese");
		expect(zh.voice).toBe("alloy");
		expect(zh.instructions).toContain("authentic native Mandarin Chinese accent");

		const hi = resolveTtsVoiceForLanguage("Hindi");
		expect(hi.voice).toBe("verse");
		expect(hi.instructions).toContain("authentic native Hindi accent");

		const es = resolveTtsVoiceForLanguage("Spanish", "A2");
		expect(es.voice).toBe("marin");
		expect(es.instructions).toContain("authentic native Spanish accent");
	});
});

describe("buildBriefingPrompts", () => {
	it("exposes a strict OpenAI json_schema matching ListeningBriefing script fields", () => {
		expect(BRIEFING_JSON_SCHEMA.strict).toBe(true);
		expect(BRIEFING_JSON_SCHEMA.schema.additionalProperties).toBe(false);
		expect(BRIEFING_JSON_SCHEMA.schema.required).toEqual([
			"title",
			"topic",
			"seriesTag",
			"comprehensionPrompt",
			"segments",
		]);
		expect(BRIEFING_JSON_SCHEMA.schema.properties.segments.items.required).toEqual([
			"text",
			"translation",
			"phrases",
		]);
		expect(
			BRIEFING_JSON_SCHEMA.schema.properties.segments.items.properties.phrases.items.required,
		).toEqual(["text", "translation", "literal"]);
	});

	it("tailors word count and complexity to CEFR i+1 levels", () => {
		const a1 = buildBriefingPrompts({ language: "Japanese", targetCefr: "A1" });
		expect(a1.systemPrompt).toContain("5-6");
		expect(a1.systemPrompt).toContain("90-130 words");

		const a2 = buildBriefingPrompts({ language: "Spanish", targetCefr: "A2" });
		expect(a2.systemPrompt).toContain("130-170 words");

		const b1 = buildBriefingPrompts({ language: "French", targetCefr: "B1" });
		expect(b1.systemPrompt).toContain("170-210 words");

		const c1 = buildBriefingPrompts({ language: "German", targetCefr: "C1" });
		expect(c1.systemPrompt).toContain("185-240 words");
	});

	it("weaves learner profile, islands, active errors, due SRS phrases (capped at 4), seriesTag, topicOverride, and recentTitles", () => {
		const { systemPrompt, userPrompt } = buildBriefingPrompts({
			language: "Japanese",
			targetCefr: "B1",
			topicOverride: "Brewing Ethiopian light-roast coffee on a rainy Sunday",
			seriesTag: "tokyo-coffee",
			islandId: "island-coffee",
			recentTitles: ["Morning V60 Routine", "Choosing a Burr Grinder"],
			profile: {
				nativeLanguage: "English",
				occupation: "Distributed systems engineer",
				interests: ["pour-over coffee", "bouldering"],
				hobbies: ["cycling", "film photography"],
				goalsByLanguage: { japanese: "Chat comfortably with baristas in Kyoto" },
				islands: [
					{
						id: "island-coffee",
						languageKey: "japanese",
						title: "Specialty Coffee",
						topic: "Talking about V60 pour-over brewing and light roasts",
						keyPhrases: ["浅煎り", "ハンドドリップ"],
						readiness: "building",
					},
				],
			},
			proficiency: {
				cefr: "B1",
				notes: "Strong domain vocab, occasionally confuses は and が.",
				recurringErrors: [
					{
						pattern: "Confuses topic は with subject が in descriptions",
						exampleRight: "香りがいいです",
						resolvedAt: null,
					},
					{
						pattern: "Old resolved error",
						resolvedAt: 1_700_000_000_000,
					},
				],
			},
			dueItems: [
				{ id: "lex-1", phrase: "浅煎り", translation: "light roast", literal: "あさいり" },
				{
					id: "lex-2",
					phrase: "抽出する",
					translation: "to brew/extract",
					literal: "ちゅうしゅつする",
				},
				{ id: "lex-3", phrase: "酸味", translation: "acidity", literal: "さんみ" },
				{ id: "lex-4", phrase: "後味", translation: "aftertaste", literal: "あとあじ" },
				{ id: "lex-5", phrase: "余分な項目", translation: "extra item beyond cap" },
			],
		});

		expect(systemPrompt).toContain("Japanese");
		expect(systemPrompt).toContain("CEFR B1");
		expect(userPrompt).toContain("Brewing Ethiopian light-roast coffee on a rainy Sunday");
		expect(userPrompt).toContain("tokyo-coffee");
		expect(userPrompt).toContain("Distributed systems engineer");
		expect(userPrompt).toContain("pour-over coffee");
		expect(userPrompt).toContain("cycling");
		expect(userPrompt).toContain("Chat comfortably with baristas in Kyoto");
		expect(userPrompt).toContain("Specialty Coffee");
		expect(userPrompt).toContain("Confuses topic は with subject が");
		expect(userPrompt).not.toContain("Old resolved error");

		// Due SRS items: first 4 included, 5th excluded by cap
		expect(userPrompt).toContain("浅煎り");
		expect(userPrompt).toContain("抽出する");
		expect(userPrompt).toContain("酸味");
		expect(userPrompt).toContain("後味");
		expect(userPrompt).not.toContain("余分な項目");

		// Recent titles deduplication
		expect(userPrompt).toContain("DO NOT duplicate");
		expect(userPrompt).toContain("Morning V60 Routine");
		expect(userPrompt).toContain("Choosing a Burr Grinder");
	});
});

describe("normalizeSegmentPhrases", () => {
	it("preserves every character in order for Latin sentences with missing spaces and trailing punctuation", () => {
		const text = "Me gustaría un café con leche, por favor!";
		const phrases = normalizeSegmentPhrases(text, [
			{ text: "Me gustaría", translation: "I would like", literal: "it would please me" },
			{ text: "un café con leche", translation: "a coffee with milk", literal: "" },
			{ text: "por favor", translation: "please", literal: "" },
		]);

		expect(phrases.map((p) => p.text).join("")).toBe(text);
		expect(phrases[0]?.literal).toBe("it would please me");
		expect(phrases[1]?.literal).toBeUndefined();
		expect(phrases[phrases.length - 1]?.text).toBe("por favor!");
	});

	it("preserves every character in order for CJK sentences with Japanese punctuation and quotes", () => {
		const text = "「浅煎りの豆」は、とてもフルーティーでおいしいですね！";
		const phrases = normalizeSegmentPhrases(text, [
			{ text: "浅煎りの豆", translation: "light-roast beans", literal: "あさいりのまめ" },
			{ text: "は", translation: "(topic marker)", literal: "wa" },
			{ text: "とてもフルーティーで", translation: "very fruity and", literal: "" },
			{ text: "おいしいですね", translation: "it's delicious, isn't it", literal: "" },
		]);

		expect(phrases.map((p) => p.text).join("")).toBe(text);
		expect(phrases.some((p) => p.text === "「")).toBe(true);
		expect(phrases[phrases.length - 1]?.text.endsWith("！")).toBe(true);
	});

	it("handles Korean Hangul, hallucinated phrases, and empty inputs without ever breaking the exact-character invariant", () => {
		const koText = "오늘 아침에 핸드드립 커피를 마셨어요.";
		const koPhrases = normalizeSegmentPhrases(koText, [
			{ text: "오늘 아침에", translation: "this morning", literal: "oneul achime" },
			{ text: "존재하지 않는 문구", translation: "hallucinated phrase", literal: "" },
			{ text: "핸드드립 커피를", translation: "pour-over coffee", literal: "" },
			{ text: "마셨어요", translation: "I drank", literal: "" },
		]);
		expect(koPhrases.map((p) => p.text).join("")).toBe(koText);
		expect(koPhrases.some((p) => p.text.includes("존재하지"))).toBe(false);

		const fallback = normalizeSegmentPhrases("Bonjour tout le monde.", [], "Hello everyone.");
		expect(fallback).toEqual([{ text: "Bonjour tout le monde.", translation: "Hello everyone." }]);

		expect(normalizeSegmentPhrases("   ", [])).toEqual([]);
	});
});

describe("allocateSegmentTimestamps", () => {
	it("allocates monotonic startMs..endMs with 350ms inter-segment breath pauses", () => {
		const segments = [
			{ id: "seg-1", text: "abcdefghij" }, // weight 10
			{ id: "seg-2", text: "abcdefghijabcdefghij" }, // weight 20
			{ id: "seg-3", text: "abcdefghij" }, // weight 10
		];

		// speechBudget = 10_000, 2 gaps * 350ms = 700ms => total 10_700ms
		const timed = allocateSegmentTimestamps(segments, 10_700);
		expect(timed).toHaveLength(3);
		expect(timed[0]).toMatchObject({ id: "seg-1", startMs: 0, endMs: 2500 });
		expect(timed[1]).toMatchObject({ id: "seg-2", startMs: 2850, endMs: 7850 });
		expect(timed[2]).toMatchObject({ id: "seg-3", startMs: 8200, endMs: 10_700 });
		expect(timed[1]!.startMs - timed[0]!.endMs).toBe(INTER_SEGMENT_PAUSE_MS);
		expect(timed[2]!.startMs - timed[1]!.endMs).toBe(INTER_SEGMENT_PAUSE_MS);
	});

	it("weights CJK/kana/hangul characters at 2.2x Latin characters", () => {
		expect(computeTextSpeechWeight("aaaaaaaaaa")).toBeCloseTo(10, 5);
		expect(computeTextSpeechWeight("日本語のコーヒーです")).toBeCloseTo(22, 5);
		expect(computeTextSpeechWeight("안녕하세요")).toBeCloseTo(11, 5);

		const timed = allocateSegmentTimestamps(
			[
				{ id: "latin", text: "abcdefghij" }, // weight 10
				{ id: "cjk", text: "日本語のコーヒーです" }, // weight 22 (2.2x)
			],
			32_350, // 32_000 speech + 350 pause
		);
		expect(timed[0]!.endMs - timed[0]!.startMs).toBe(10_000);
		expect(timed[1]!.endMs - timed[1]!.startMs).toBe(22_000);
		expect(timed[1]!.startMs - timed[0]!.endMs).toBe(350);
		expect(timed[1]!.endMs).toBe(32_350);
	});

	it("handles empty, single-segment, and very short duration inputs cleanly", () => {
		expect(allocateSegmentTimestamps([], 5000)).toEqual([]);

		const single = allocateSegmentTimestamps([{ id: "only", text: "Hello." }], 4200);
		expect(single).toEqual([{ id: "only", text: "Hello.", startMs: 0, endMs: 4200 }]);

		const short = allocateSegmentTimestamps(
			[
				{ id: "s1", text: "Hi." },
				{ id: "s2", text: "Bye." },
			],
			400,
		);
		expect(short[0]!.startMs).toBe(0);
		expect(short[0]!.endMs).toBeLessThanOrEqual(short[1]!.startMs);
		expect(short[1]!.endMs).toBe(400);
	});
});

describe("estimateMp3DurationMs", () => {
	it("estimates duration accurately from MPEG1 and MPEG2 MP3 frame headers (with or without ID3v2)", () => {
		// 100 frames * 417 bytes = 41_700 bytes at 128 kbps => (41700 * 8) / 128 = 2606ms
		const mpeg1 = makeSyntheticMpeg1Mp3(100, false);
		expect(estimateMp3DurationMs(mpeg1, [{ text: "short" }])).toBe(2606);

		const mpeg1WithId3 = makeSyntheticMpeg1Mp3(100, true);
		expect(estimateMp3DurationMs(mpeg1WithId3, [{ text: "short" }])).toBe(2606);

		// 100 frames * 192 bytes = 19_200 bytes at 64 kbps => (19200 * 8) / 64 = 2400ms
		const mpeg2 = makeSyntheticMpeg2Mp3(100);
		expect(estimateMp3DurationMs(mpeg2, [{ text: "short" }])).toBe(2400);
	});

	it("falls back to speech-rate estimation when MP3 bytes are absent or non-MP3", () => {
		const segments = [
			{ text: "毎朝ハンドドリップでコーヒーを入れます。" },
			{ text: "エチオピアの浅煎りの豆がとても好きです。" },
		];
		const a1Estimate = estimateMp3DurationMs(null, segments, "A1");
		const b2Estimate = estimateMp3DurationMs(new Uint8Array([1, 2, 3, 4]), segments, "B2");
		expect(a1Estimate).toBeGreaterThan(3000);
		expect(b2Estimate).toBeGreaterThan(2500);
		expect(a1Estimate).toBeGreaterThan(b2Estimate);
		expect(estimateMp3DurationMs(null, [])).toBe(0);
	});
});

describe("Durable Object SQLite briefings, Range audio, and LRU pruning", () => {
	it("serves 200 full, 206 byte ranges, 404 missing, and 416 invalid ranges via buildBriefingAudioResponse", async () => {
		const id = env.OPENSPEAK_DO.idFromName("briefing-range-test");
		const stub = env.OPENSPEAK_DO.get(id);

		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			ensureBriefingTables(sql);

			// 32 predictable bytes: 0..31
			const payload = new Uint8Array(32);
			for (let i = 0; i < payload.length; i += 1) {
				payload[i] = i;
			}

			sql.exec(
				`INSERT INTO openspeak_briefing_audio (briefing_id, mime_type, audio_bytes, size_bytes, created_at)
				 VALUES (?, ?, ?, ?, ?)`,
				"brf-range-1",
				"audio/mpeg",
				payload.buffer,
				payload.byteLength,
				1_700_000_000_000,
			);

			const cors = { "Access-Control-Allow-Origin": "*" };

			// 200 full
			const fullRes = buildBriefingAudioResponse(sql, "brf-range-1", null, cors);
			expect(fullRes.status).toBe(200);
			expect(fullRes.headers.get("Content-Type")).toBe("audio/mpeg");
			expect(fullRes.headers.get("Accept-Ranges")).toBe("bytes");
			expect(fullRes.headers.get("Cache-Control")).toBe("private, max-age=86400");
			expect(fullRes.headers.get("Content-Length")).toBe("32");
			expect(fullRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
			const fullBytes = new Uint8Array(await fullRes.arrayBuffer());
			expect(Array.from(fullBytes)).toEqual(Array.from(payload));

			// 206 explicit start-end
			const partialRes = buildBriefingAudioResponse(sql, "brf-range-1", "bytes=4-11", cors);
			expect(partialRes.status).toBe(206);
			expect(partialRes.headers.get("Accept-Ranges")).toBe("bytes");
			expect(partialRes.headers.get("Cache-Control")).toBe("private, max-age=86400");
			expect(partialRes.headers.get("Content-Range")).toBe("bytes 4-11/32");
			expect(partialRes.headers.get("Content-Length")).toBe("8");
			const partialBytes = new Uint8Array(await partialRes.arrayBuffer());
			expect(Array.from(partialBytes)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);

			// 206 open-ended start-
			const openRes = buildBriefingAudioResponse(sql, "brf-range-1", "bytes=28-", cors);
			expect(openRes.status).toBe(206);
			expect(openRes.headers.get("Content-Range")).toBe("bytes 28-31/32");
			expect(openRes.headers.get("Content-Length")).toBe("4");
			expect(Array.from(new Uint8Array(await openRes.arrayBuffer()))).toEqual([28, 29, 30, 31]);

			// 206 suffix range -N
			const suffixRes = buildBriefingAudioResponse(sql, "brf-range-1", "bytes=-3", cors);
			expect(suffixRes.status).toBe(206);
			expect(suffixRes.headers.get("Content-Range")).toBe("bytes 29-31/32");
			expect(Array.from(new Uint8Array(await suffixRes.arrayBuffer()))).toEqual([29, 30, 31]);

			// 206 clamped end beyond total length (RFC 9110)
			const clampedRes = buildBriefingAudioResponse(sql, "brf-range-1", "bytes=30-999", cors);
			expect(clampedRes.status).toBe(206);
			expect(clampedRes.headers.get("Content-Range")).toBe("bytes 30-31/32");
			expect(Array.from(new Uint8Array(await clampedRes.arrayBuffer()))).toEqual([30, 31]);

			// 404 missing briefing
			const missingRes = buildBriefingAudioResponse(sql, "brf-does-not-exist", null, cors);
			expect(missingRes.status).toBe(404);
			expect(missingRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

			// 416 invalid ranges
			for (const badRange of [
				"bytes=32-40",
				"bytes=20-10",
				"bytes=abc-def",
				"bytes=-",
				"bytes=-0",
				"items=0-5",
				"bytes=0-1, 2-3",
			]) {
				const invalidRes = buildBriefingAudioResponse(sql, "brf-range-1", badRange, cors);
				expect(invalidRes.status).toBe(416);
				expect(invalidRes.headers.get("Content-Range")).toBe("bytes */32");
			}
		});
	});

	it("prunes oldest audio blobs beyond keepLatest while preserving briefing metadata", async () => {
		const id = env.OPENSPEAK_DO.idFromName("briefing-prune-test");
		const stub = env.OPENSPEAK_DO.get(id);

		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			ensureBriefingTables(sql);

			const dummyMp3 = makeSyntheticMpeg2Mp3(4);
			for (let i = 1; i <= 12; i += 1) {
				const briefingId = `brf-${String(i).padStart(2, "0")}`;
				const createdAt = 1_700_000_000_000 + i * 1000;
				sql.exec(
					`INSERT INTO openspeak_briefings (
						id, language_key, language, title, topic, target_cefr, voice,
						audio_duration_ms, segments_json, comprehension_prompt,
						recycled_lexical_ids_json, created_at, listened_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					briefingId,
					"japanese",
					"Japanese",
					`Episode ${i}`,
					"Coffee",
					"B1",
					"shimmer",
					5000,
					"[]",
					"どう思いましたか？",
					"[]",
					createdAt,
					null,
				);
				sql.exec(
					`INSERT INTO openspeak_briefing_audio (briefing_id, mime_type, audio_bytes, size_bytes, created_at)
					 VALUES (?, ?, ?, ?, ?)`,
					briefingId,
					"audio/mpeg",
					dummyMp3.buffer,
					dummyMp3.byteLength,
					createdAt,
				);
			}

			const removed = pruneBriefingAudio(sql, 10);
			expect(removed).toBe(2);

			// Calling again is a no-op
			expect(pruneBriefingAudio(sql, 10)).toBe(0);

			const briefings = listBriefings(sql, "japanese", 20);
			expect(briefings).toHaveLength(12);
			// Newest 10 retain audio
			for (const b of briefings.slice(0, 10)) {
				expect(b.hasAudio).toBe(true);
				expect(buildBriefingAudioResponse(sql, b.id, null).status).toBe(200);
			}
			// Oldest 2 (brf-02, brf-01) have audio pruned, metadata preserved
			expect(briefings[10]?.id).toBe("brf-02");
			expect(briefings[10]?.hasAudio).toBe(false);
			expect(briefings[11]?.id).toBe("brf-01");
			expect(briefings[11]?.hasAudio).toBe(false);
			expect(buildBriefingAudioResponse(sql, "brf-01", null).status).toBe(404);
			expect(buildBriefingAudioResponse(sql, "brf-02", null).status).toBe(404);
		});
	});

	it("generates, persists, lists, marks listened, and gracefully falls back if TTS fails", async () => {
		const id = env.OPENSPEAK_DO.idFromName("briefing-e2e-test");
		const stub = env.OPENSPEAK_DO.get(id);

		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
			const capturedRealtimeEvents: Array<{ type?: string; session?: { audio?: { output?: { voice?: string } } } }> = [];
			// 288,000 bytes of 24kHz mono PCM16 = exact 6000ms story audio (sent in 6 chunks of 48,000 bytes)
			const oneSecondPcm = new Uint8Array(48_000);
			let bin = "";
			for (let i = 0; i < oneSecondPcm.length; i += 1) {
				bin += String.fromCharCode(0);
			}
			const oneSecondB64 = btoa(bin);

			const mockFetch: typeof fetch = async (input, init) => {
				const url =
					typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				const parsedBody =
					typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
				capturedRequests.push({ url, body: parsedBody });

				if (url.endsWith("/chat/completions")) {
					return new Response(
						JSON.stringify({
							choices: [
								{
									message: {
										content: JSON.stringify({
											title: "Rainy Sunday Pour-Over",
											topic: "Light-roast pour-over coffee",
											seriesTag: "kyoto-coffee",
											comprehensionPrompt: "普段はどんな豆でコーヒーを入れますか？",
											segments: [
												{
													text: "日曜日の朝、浅煎りの豆を挽きます。",
													translation: "On Sunday morning, I grind light-roast beans.",
													phrases: [
														{
															text: "日曜日の朝",
															translation: "Sunday morning",
															literal: "にちようびのあさ",
														},
														{
															text: "浅煎りの豆を",
															translation: "light-roast beans",
															literal: "あさいりのまめを",
														},
														{ text: "挽きます", translation: "I grind", literal: "ひきます" },
													],
												},
												{
													text: "お湯をゆっくり注ぐと、いい香りが広がります！",
													translation: "When you pour hot water slowly, a lovely aroma spreads!",
													phrases: [
														{
															text: "お湯をゆっくり注ぐと",
															translation: "when pouring hot water slowly",
															literal: "",
														},
														{
															text: "いい香りが広がります",
															translation: "a nice aroma spreads",
															literal: "",
														},
													],
												},
											],
										}),
									},
								},
							],
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}

				if (url.includes("/realtime?model=")) {
					const pair = new WebSocketPair();
					const [client, server] = Object.values(pair);
					server.accept();
					server.addEventListener("message", (evt) => {
						const parsed = JSON.parse(String(evt.data)) as {
							type?: string;
							session?: { audio?: { output?: { voice?: string } } };
						};
						capturedRealtimeEvents.push(parsed);
						if (parsed.type === "response.create") {
							for (let sec = 0; sec < 6; sec += 1) {
								server.send(
									JSON.stringify({
										type: "response.output_audio.delta",
										delta: oneSecondB64,
									}),
								);
							}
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
				}

				throw new Error(`Unexpected fetch URL: ${url}`);
			};

			const saved = await generateListeningBriefing({
				sql,
				apiKey: "sk-test-key",
				baseUrl: "https://mock.openai.test/v1",
				language: "Japanese",
				targetCefr: "A2",
				profile: {
					occupation: "Engineer",
					interests: ["specialty coffee"],
					hobbies: ["cycling"],
				},
				dueItems: [
					{ id: "lex-asairi", phrase: "浅煎り", translation: "light roast" },
					{ id: "lex-unused", phrase: "登山", translation: "mountaineering" },
				],
				now: 1_700_000_010_000,
				fetchFn: mockFetch,
			});

			expect(capturedRequests).toHaveLength(2);
			expect(capturedRequests[0]?.url).toBe("https://mock.openai.test/v1/chat/completions");
			expect(capturedRequests[0]?.body.model).toBe("gpt-6.2-sol");
			expect(capturedRequests[0]?.body.reasoning_effort).toBe("low");
			expect(capturedRequests[1]?.url).toBe(
				"https://mock.openai.test/v1/realtime?model=gpt-realtime-2.1-mini",
			);
			expect(
				capturedRealtimeEvents.find((e) => e.type === "session.update")?.session?.audio?.output
					?.voice,
			).toBe("shimmer");

			expect(saved.languageKey).toBe("japanese");
			expect(saved.hasAudio).toBe(true);
			expect(saved.audioDurationMs).toBe(6000);
			expect(saved.recycledLexicalIds).toEqual(["lex-asairi"]);
			expect(saved.listenedAt).toBeNull();
			expect(saved.segments).toHaveLength(2);
			for (const seg of saved.segments) {
				expect(seg.phrases.map((p) => p.text).join("")).toBe(seg.text);
			}
			expect(saved.segments[0]!.startMs).toBe(0);
			expect(saved.segments[1]!.endMs).toBe(6000);

			// Verify latest & list & listened update
			const latest = getLatestBriefing(sql, "Japanese");
			expect(latest?.id).toBe(saved.id);
			expect(latest?.hasAudio).toBe(true);

			const marked = markBriefingListened(sql, saved.id, 1_700_000_099_000);
			expect(marked).toEqual({ ok: true, listenedAt: 1_700_000_099_000 });
			expect(getLatestBriefing(sql, "japanese")?.listenedAt).toBe(1_700_000_099_000);
			expect(markBriefingListened(sql, "brf-missing")).toEqual({ ok: false, listenedAt: null });

			// Verify audio is servable via Range request
			const audioRange = buildBriefingAudioResponse(sql, saved.id, "bytes=0-191");
			expect(audioRange.status).toBe(206);
			expect(audioRange.headers.get("Content-Length")).toBe("192");

			// Graceful fallback when Realtime TTS endpoint fails
			const failingTtsFetch: typeof fetch = async (input, init) => {
				const url =
					typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (url.includes("/realtime?model=")) {
					return new Response("TTS unavailable", { status: 503 });
				}
				return mockFetch(input, init);
			};

			const fallbackBriefing = await generateListeningBriefing({
				sql,
				apiKey: "sk-test-key",
				baseUrl: "https://mock.openai.test/v1",
				language: "Japanese",
				targetCefr: "A1",
				now: 1_700_000_020_000,
				fetchFn: failingTtsFetch,
			});

			expect(fallbackBriefing.hasAudio).toBe(false);
			expect(fallbackBriefing.audioDurationMs).toBeGreaterThan(1000);
			expect(fallbackBriefing.segments).toHaveLength(2);
			expect(buildBriefingAudioResponse(sql, fallbackBriefing.id, null).status).toBe(404);

			// Verify second call included previous title in prompt for deduplication
			const secondChatReq = capturedRequests.find(
				(req, idx) => idx >= 2 && req.url.endsWith("/chat/completions"),
			);
			expect(JSON.stringify(secondChatReq?.body.messages)).toContain("Rainy Sunday Pour-Over");
		});
	});
});
