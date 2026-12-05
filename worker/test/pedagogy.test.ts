import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createRegistry,
	Harness,
	MemoryStorage,
	type Wake,
} from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
	applyProficiencyObservation,
	COMMIT_PROFICIENCY_TOOL_NAME,
	createEmptyProficiency,
	createProficiencyExtension,
	ensureAssessorConversation,
	PROFICIENCY_EXTENSION_NAME,
	recordUserTurnAndMaybeAssess,
	runAssessmentNow,
} from "../src/pedagogy/proficiencyAgent.ts";
import {
	bumpPedagogyVersion,
	getLearnerProfile,
	getMetaValue,
	getPedagogySnapshot,
	getPedagogyVersion,
	getProficiency,
	initPedagogyTables,
	listProficiencies,
	listProficiencyHistory,
	normalizeLanguageKey,
	patchLearnerProfile,
	resetAllPedagogy,
	seedSelfReportedProficiency,
	setMetaValue,
} from "../src/pedagogy/schema.ts";
import {
	captureLexicalItem,
	computeNextIntervalDays,
	computeRetrievability,
	detectAndRecordProductionMatches,
	getDueLexicalItems,
	listLexicalItems,
	markLexicalItemsInjected,
	normalizePhraseKey,
	recordLexicalReviewInDb,
} from "../src/pedagogy/srsStore.ts";

function getIsolatedStub(name: string) {
	const id = env.OPENSPEAK_DO.idFromName(`pedagogy-test-${name}`);
	return env.OPENSPEAK_DO.get(id);
}

describe("Pedagogy SQLite Schema, Migration & Learner Profile", () => {
	it("initializes all pedagogy tables idempotently and migrates openspeak_messages.language_key", async () => {
		const stub = getIsolatedStub("schema-migration");
		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			// Create a pre-migration openspeak_messages table to test schema migration helper
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL
				)`,
			);

			const beforeCols = sql
				.exec<{ name: string }>("PRAGMA table_info(openspeak_messages)")
				.toArray()
				.map((c) => c.name);
			expect(beforeCols).toContain("id");

			// Run twice to guarantee idempotency
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);

			const afterCols = sql
				.exec<{ name: string }>("PRAGMA table_info(openspeak_messages)")
				.toArray()
				.map((c) => c.name);
			expect(afterCols).toContain("language_key");

			const tables = sql
				.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
				.toArray()
				.map((t) => t.name);

			expect(tables).toContain("openspeak_proficiency");
			expect(tables).toContain("openspeak_proficiency_history");
			expect(tables).toContain("openspeak_learner_profile");
			expect(tables).toContain("openspeak_islands");
			expect(tables).toContain("openspeak_lexical_items");
			expect(tables).toContain("openspeak_briefings");
			expect(tables).toContain("openspeak_briefing_audio");

			expect(getPedagogyVersion(sql)).toBe(0);
			expect(bumpPedagogyVersion(sql)).toBe(1);
			expect(bumpPedagogyVersion(sql)).toBe(2);
			expect(getPedagogyVersion(sql)).toBe(2);
		});
	});

	it("normalizes language keys across ISO codes, native names, and whitespace", () => {
		expect(normalizeLanguageKey("Japanese")).toBe("japanese");
		expect(normalizeLanguageKey("日本語")).toBe("japanese");
		expect(normalizeLanguageKey("ja")).toBe("japanese");
		expect(normalizeLanguageKey("Español")).toBe("spanish");
		expect(normalizeLanguageKey("Français")).toBe("french");
		expect(normalizeLanguageKey("Deutsch")).toBe("german");
		expect(normalizeLanguageKey("한국어")).toBe("korean");
		expect(normalizeLanguageKey("Mandarin Chinese")).toBe("chinese");
		expect(normalizeLanguageKey("  ")).toBeNull();
		expect(normalizeLanguageKey(null)).toBeNull();
	});

	it("supports additive voice-tool profile merges, UI replacements, islands, self-reported CEFR, and resetAllPedagogy", async () => {
		const stub = getIsolatedStub("profile-crud");
		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);

			const empty = getLearnerProfile(sql);
			expect(empty.nativeLanguage).toBe("English");
			expect(empty.correctionStyle).toBe("gentle_recast");
			expect(empty.interests).toEqual([]);

			// Voice tool additive merge
			const p1 = patchLearnerProfile(
				sql,
				{
					displayName: "Ramon",
					occupation: "Systems engineer",
					addInterests: ["pour-over coffee", "cycling"],
					addHobbies: ["espresso"],
					languageKey: "Japanese",
					languageGoal: "Chat with baristas in Kyoto",
					addIsland: {
						title: "Kyoto Cafes",
						topic: "Ordering pour-over coffee",
						keyPhrases: ["浅煎り", "おすすめはどれですか"],
						readiness: "building",
					},
					selfReportedCefr: "B1",
				},
				1_700_000_000_000,
			);

			expect(p1.displayName).toBe("Ramon");
			expect(p1.occupation).toBe("Systems engineer");
			expect(p1.interests).toEqual(["pour-over coffee", "cycling"]);
			expect(p1.hobbies).toEqual(["espresso"]);
			expect(p1.goalsByLanguage).toEqual({ japanese: "Chat with baristas in Kyoto" });
			expect(p1.islands).toHaveLength(1);
			expect(p1.islands[0].languageKey).toBe("japanese");
			expect(getPedagogyVersion(sql)).toBe(1);

			// Self-reported CEFR seeded B1 at midpoint 3.0 with confidence 0.25
			const jaProf = getProficiency(sql, "japanese");
			expect(jaProf?.cefr).toBe("B1");
			expect(jaProf?.numericLevel).toBe(3.0);
			expect(jaProf?.confidence).toBe(0.25);
			expect(jaProf?.selfReportedCefr).toBe("B1");

			// Second voice merge adds without overwriting existing interests (case-insensitive dedupe)
			const p2 = patchLearnerProfile(
				sql,
				{
					addInterests: ["Cycling", "sci-fi"],
					addHobbies: ["hiking"],
				},
				1_700_000_010_000,
			);
			expect(p2.interests).toEqual(["pour-over coffee", "cycling", "sci-fi"]);
			expect(p2.hobbies).toEqual(["espresso", "hiking"]);
			expect(getPedagogyVersion(sql)).toBe(2);

			// UI editor explicit replace + island removal + correction style
			const islandId = p2.islands[0].id;
			const p3 = patchLearnerProfile(
				sql,
				{
					replaceInterests: ["specialty coffee", "sci-fi"],
					replaceHobbies: ["hiking"],
					correctionStyle: "explicit_brief",
					removeIslandId: islandId,
				},
				1_700_000_020_000,
			);
			expect(p3.interests).toEqual(["specialty coffee", "sci-fi"]);
			expect(p3.hobbies).toEqual(["hiking"]);
			expect(p3.correctionStyle).toBe("explicit_brief");
			expect(p3.islands).toHaveLength(0);
			expect(getPedagogyVersion(sql)).toBe(3);

			// Seed a second language and check snapshot
			seedSelfReportedProficiency(sql, "Spanish", "Spanish", "A2", 1_700_000_030_000);
			setMetaValue(sql, "learning_language", "Japanese");

			// Insert a briefing for Japanese + Spanish to check language scoping in snapshot
			sql.exec(
				`INSERT INTO openspeak_briefings
					(id, language_key, language, title, topic, target_cefr, voice, audio_duration_ms, segments_json, comprehension_prompt, recycled_lexical_ids_json, created_at)
				 VALUES
					('br-ja', 'japanese', 'Japanese', 'Kyoto Roasters', 'coffee', 'B2', 'shimmer', 52000, '[]', 'What roast?', '[]', 1000),
					('br-es', 'spanish', 'Spanish', 'Madrid Tapas', 'food', 'B1', 'coral', 48000, '[]', 'What dish?', '[]', 2000)`,
			);
			sql.exec(
				`INSERT INTO openspeak_briefing_audio (briefing_id, mime_type, audio_bytes, size_bytes, created_at)
				 VALUES ('br-ja', 'audio/mpeg', X'494433', 3, 1000)`,
			);

			const snapshot = getPedagogySnapshot(sql);
			expect(Object.keys(snapshot.proficiencyByLanguage).sort()).toEqual([
				"japanese",
				"spanish",
			]);
			expect(snapshot.activeBriefing?.id).toBe("br-ja");
			expect(snapshot.activeBriefing?.hasAudio).toBe(true);
			expect(snapshot.pedagogyVersion).toBe(4);

			// Explicit pedagogy reset wipes everything and bumps version
			const afterResetVersion = resetAllPedagogy(sql);
			expect(afterResetVersion).toBe(5);
			expect(getLearnerProfile(sql).occupation).toBe("");
			expect(listProficiencies(sql)).toEqual({});
			expect(getPedagogySnapshot(sql).activeBriefing).toBeNull();
		});
	});
});

describe("CEFR Hysteresis Engine", () => {
	it("supports cold-start calibration, enforces promotion/demotion dead-bands, and caps steady-state jumps to +/-1 band", () => {
		const t0 = 1_700_000_000_000;

		// 1. Cold-start direct calibration without self-reported CEFR (weight >= 0.5)
		const cold = createEmptyProficiency("Japanese", "Japanese", { now: t0 });
		const calibrated = applyProficiencyObservation(
			cold,
			{
				observedSubSkills: {
					speakingFluency: 3.1,
					lexicalRange: 3.0,
					grammarAccuracy: 2.9,
					listeningComprehension: 3.2,
					pragmatics: 3.0,
				},
				batchEvidenceWeight: 0.75,
				turnsEvaluated: 3,
				tutorNote: "Strong conversational B1 learner.",
			},
			t0 + 10_000,
		);
		expect(calibrated.cefr).toBe("B1");
		expect(calibrated.numericLevel).toBeGreaterThanOrEqual(2.9);
		expect(calibrated.lastPromotedAt).toBe(t0 + 10_000);

		// 2. Promotion dead-band: A2 learner crossing 2.55 (< 2.5 + 0.20 = 2.70) does NOT promote yet
		const a2Base = {
			...createEmptyProficiency("Spanish", "Spanish", { initialCefr: "A2", now: t0 }),
			numericLevel: 2.4,
			confidence: 0.8,
			assessedUserTurns: 8,
			subSkills: {
				speakingFluency: 2.4,
				lexicalRange: 2.4,
				grammarAccuracy: 2.4,
				listeningComprehension: 2.4,
				pragmatics: 2.4,
			},
		};
		const insideDeadband = applyProficiencyObservation(
			a2Base,
			{
				observedSubSkills: {
					speakingFluency: 3.2,
					lexicalRange: 3.2,
					grammarAccuracy: 3.2,
					listeningComprehension: 3.2,
					pragmatics: 3.2,
				},
				batchEvidenceWeight: 1.0,
				turnsEvaluated: 4,
			},
			t0 + 20_000,
		);
		// alpha = 0.18 -> 2.4 + 0.18 * (3.2 - 2.4) = 2.544 < 2.70 -> stays A2
		expect(insideDeadband.numericLevel).toBeGreaterThan(2.5);
		expect(insideDeadband.numericLevel).toBeLessThan(2.7);
		expect(insideDeadband.cefr).toBe("A2");

		// 3. Single assessment promotes at most +1 band even with C2-level score; sustained performance reaches B2
		const highA2 = {
			...a2Base,
			numericLevel: 3.4,
			subSkills: {
				speakingFluency: 3.4,
				lexicalRange: 3.4,
				grammarAccuracy: 3.4,
				listeningComprehension: 3.4,
				pragmatics: 3.4,
			},
		};
		const oneStep = applyProficiencyObservation(
			highA2,
			{
				observedSubSkills: {
					speakingFluency: 6.0,
					lexicalRange: 6.0,
					grammarAccuracy: 6.0,
					listeningComprehension: 6.0,
					pragmatics: 6.0,
				},
				batchEvidenceWeight: 1.0,
				turnsEvaluated: 4,
				confidenceHint: 0.9,
			},
			t0 + 60_000,
		);
		// numericLevel is 3.868 (well into B2), yet discrete band caps at +1 (A2 -> B1)
		expect(oneStep.numericLevel).toBeGreaterThan(3.7);
		expect(oneStep.cefr).toBe("B1");

		let prog = a2Base;
		for (let i = 0; i < 4; i++) {
			prog = applyProficiencyObservation(
				prog,
				{
					observedSubSkills: {
						speakingFluency: 5.5,
						lexicalRange: 5.5,
						grammarAccuracy: 5.5,
						listeningComprehension: 5.5,
						pragmatics: 5.5,
					},
					batchEvidenceWeight: 1.0,
					turnsEvaluated: 4,
					confidenceHint: 0.9,
				},
				t0 + (i + 1) * 60_000,
			);
		}
		expect(prog.cefr).toBe("B2");

		// 4. Demotion dead-band: B1 learner (boundary 2.5, demote <= 2.25) resists small dip to 2.35
		const b1Base = {
			...createEmptyProficiency("French", "French", { initialCefr: "B1", now: t0 }),
			numericLevel: 2.55,
			confidence: 0.8,
			assessedUserTurns: 12,
			subSkills: {
				speakingFluency: 2.55,
				lexicalRange: 2.55,
				grammarAccuracy: 2.55,
				listeningComprehension: 2.55,
				pragmatics: 2.55,
			},
		};
		const mildDip = applyProficiencyObservation(
			b1Base,
			{
				observedSubSkills: {
					speakingFluency: 1.8,
					lexicalRange: 1.8,
					grammarAccuracy: 1.8,
					listeningComprehension: 1.8,
					pragmatics: 1.8,
				},
				batchEvidenceWeight: 1.0,
				turnsEvaluated: 4,
				confidenceHint: 0.85,
			},
			t0 + 10_000,
		);
		// 2.55 + 0.18 * (1.8 - 2.55) = 2.415 > 2.25 -> holds B1
		expect(mildDip.cefr).toBe("B1");

		let demoted = b1Base;
		for (let i = 0; i < 3; i++) {
			demoted = applyProficiencyObservation(
				demoted,
				{
					observedSubSkills: {
						speakingFluency: 1.2,
						lexicalRange: 1.2,
						grammarAccuracy: 1.2,
						listeningComprehension: 1.2,
						pragmatics: 1.2,
					},
					batchEvidenceWeight: 1.0,
					turnsEvaluated: 4,
					confidenceHint: 0.9,
				},
				t0 + (i + 1) * 30_000,
			);
		}
		expect(demoted.numericLevel).toBeLessThanOrEqual(2.25);
		expect(demoted.cefr).toBe("A2");
	});
});

describe("FSRS-5 Stealth SRS Store", () => {
	const DAY = 86_400_000;

	it("captures, dedupes, debounces lapses, detects exact production, and respects due/cooldown rules in SQLite", async () => {
		const stub = getIsolatedStub("srs-store");
		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);
			const t0 = 1_700_000_000_000;

			// Capture new Japanese phrase
			const c1 = captureLexicalItem(sql, {
				languageKey: "Japanese",
				phrase: "気をつけて。",
				translation: "be careful / take care",
				literal: "ki o tsukete",
				category: "expression",
				source: "phrase_hold",
				now: t0,
			});
			expect(c1.isNew).toBe(true);
			expect(c1.isLapse).toBe(false);
			expect(c1.item.languageKey).toBe("japanese");
			expect(c1.item.normalizedPhrase).toBe("気をつけて");
			expect(c1.item.state).toBe("new");
			expect(c1.item.dueAt).toBe(t0);
			expect(c1.pedagogyVersion).toBe(1);
			expect(computeRetrievability(0, c1.item.stabilityDays)).toBe(1);
			expect(computeNextIntervalDays(c1.item.stabilityDays)).toBeGreaterThan(0);

			// Re-capture within 2 minutes -> deduped & debounced (no lapse)
			const c2 = captureLexicalItem(sql, {
				languageKey: "ja",
				phrase: "  気をつけて！ ",
				translation: "be careful",
				source: "phrase_hold",
				now: t0 + 60_000,
			});
			expect(c2.isNew).toBe(false);
			expect(c2.isLapse).toBe(false);
			expect(c2.item.id).toBe(c1.item.id);
			expect(c2.item.lapses).toBe(0);
			expect(c2.pedagogyVersion).toBe(1);

			// Re-capture after >2 minutes -> stealth lapse!
			const c3 = captureLexicalItem(sql, {
				languageKey: "japanese",
				phrase: "気をつけて",
				translation: "be careful",
				source: "phrase_hold",
				now: t0 + 5 * 60_000,
			});
			expect(c3.isNew).toBe(false);
			expect(c3.isLapse).toBe(true);
			expect(c3.item.lapses).toBe(1);
			expect(c3.item.state).toBe("learning");
			expect(c3.item.difficulty).toBeGreaterThan(c1.item.difficulty);
			expect(c3.item.stabilityDays).toBeLessThanOrEqual(c1.item.stabilityDays);
			expect(c3.pedagogyVersion).toBe(2);

			// Capture Spanish items to test word-boundary production detection & language isolation
			const esTe = captureLexicalItem(sql, {
				languageKey: "Spanish",
				phrase: "te",
				translation: "you (object)",
				category: "pronoun",
				source: "phrase_hold",
				now: t0,
			});
			const esGustaria = captureLexicalItem(sql, {
				languageKey: "Spanish",
				phrase: "Me gustaría",
				translation: "I would like",
				category: "verb_phrase",
				source: "phrase_hold",
				now: t0,
			});
			expect(normalizePhraseKey("  ¿Me   GUSTARÍA? ")).toBe("me gustaría");

			// "te" must NOT match inside "restaurante", while "me gustaría" DOES match
			const esMatch = detectAndRecordProductionMatches(
				sql,
				"Spanish",
				"Hoy me gustaría ir al restaurante.",
				t0 + 2 * DAY,
			);
			expect(esMatch.matchedIds).toEqual([esGustaria.item.id]);
			expect(esMatch.updatedItems[0].reps).toBe(1);
			expect(esMatch.updatedItems[0].lastProducedAt).toBe(t0 + 2 * DAY);
			expect(esMatch.updatedItems[0].stabilityDays).toBeGreaterThan(
				esGustaria.item.stabilityDays,
			);

			// CJK substring production match
			const jaMatch = detectAndRecordProductionMatches(
				sql,
				"Japanese",
				"じゃあ、気をつけて帰ってね！",
				t0 + 2 * DAY,
			);
			expect(jaMatch.matchedIds).toEqual([c1.item.id]);

			// Due query + injection cooldown
			const dueBeforeCooldown = getDueLexicalItems(sql, "spanish", t0 + 3 * DAY, 3);
			expect(dueBeforeCooldown.map((i) => i.id)).toContain(esTe.item.id);

			markLexicalItemsInjected(sql, [esTe.item.id], t0 + 3 * DAY);
			const dueDuringCooldown = getDueLexicalItems(
				sql,
				"spanish",
				t0 + 3 * DAY + 3 * 60_000,
				3,
			);
			expect(dueDuringCooldown.map((i) => i.id)).not.toContain(esTe.item.id);

			// Receptive reviews stay capped <= 7d and never master; productive reviews graduate to mastered
			let current = esTe.item;
			for (let i = 1; i <= 5; i++) {
				const next = recordLexicalReviewInDb(sql, current.id, "easy", {
					wasProducedByUser: false,
					now: t0 + (3 + i * 4) * DAY,
				});
				expect(next).not.toBeNull();
				current = next!;
			}
			expect(current.stabilityDays).toBeLessThanOrEqual(7);
			expect(current.state).not.toBe("mastered");

			let clock = t0 + 30 * DAY;
			for (let i = 0; i < 4; i++) {
				clock += Math.max(2, Math.ceil(current.stabilityDays)) * DAY;
				const next = recordLexicalReviewInDb(sql, current.id, "easy", {
					wasProducedByUser: true,
					now: clock,
				});
				expect(next).not.toBeNull();
				current = next!;
			}
			expect(current.state).toBe("mastered");
			expect(current.stabilityDays).toBeGreaterThanOrEqual(30);

			// Mastered items are excluded from due selection and listLexicalItems respects language filter
			expect(getDueLexicalItems(sql, "spanish", clock + 100 * DAY, 5).map((i) => i.id)).not.toContain(
				esTe.item.id,
			);
			expect(listLexicalItems(sql, "japanese").every((i) => i.languageKey === "japanese")).toBe(
				true,
			);
		});
	});
});

describe("pi-durable Proficiency Assessor Extension & Cadence", () => {
	it("registers extension, renders current_proficiency section, runs commit_proficiency_assessment with terminate:true, credits SRS, and resets every 5 runs", async () => {
		const stub = getIsolatedStub("pi-durable-assessor");
		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);
			setMetaValue(sql, "learning_language", "Japanese");

			const t0 = 1_700_000_000_000;

			// Seed an active SRS lexical item so the assessor can credit conjugated/inflected production
			const lex = captureLexicalItem(sql, {
				id: "lex-ja-tabeteshimau",
				languageKey: "japanese",
				phrase: "食べてしまう",
				translation: "end up eating completely",
				source: "phrase_hold",
				now: t0,
			});

			const committedEvents: Array<{
				languageKey: string;
				cefr: string;
				assessmentCount: number;
				producedLexicalIds: string[];
			}> = [];

			const proficiencyExt = createProficiencyExtension({
				sql,
				now: () => t0 + 5 * 60_000,
				onCommitted(ev) {
					committedEvents.push({
						languageKey: ev.languageKey,
						cefr: ev.proficiency.cefr,
						assessmentCount: ev.assessmentCount,
						producedLexicalIds: ev.producedLexicalIds,
					});
				},
			});

			expect(proficiencyExt.name).toBe(PROFICIENCY_EXTENSION_NAME);
			expect(proficiencyExt.tools?.map((t) => t.name)).toContain(
				COMMIT_PROFICIENCY_TOOL_NAME,
			);

			const registry = createRegistry();
			registry.install(proficiencyExt);

			const observedContexts: TranscriptContext[] = [];
			const faux = fauxProvider({
				provider: "faux-openai",
				models: [{ id: "gpt-6.2-sol-faux" }],
			});
			const models = createModels();
			models.setProvider(faux.provider);

			const storage = new MemoryStorage();
			const harness = await Harness.open(
				storage,
				{
					models,
					registry,
					settings: { extensions: [] },
				},
				BACKGROUND_CONTEXT,
			);

			const assessorConv = await ensureAssessorConversation(
				harness,
				sql,
				"gpt-6.2-sol-faux",
				{ provider: "faux-openai", extension: proficiencyExt },
			);

			// Calling ensureAssessorConversation again reuses the persisted conversation ID
			const sameConv = await ensureAssessorConversation(harness, sql, "gpt-6.2-sol-faux", {
				provider: "faux-openai",
				extension: proficiencyExt,
			});
			expect(sameConv.id).toBe(assessorConv.id);
			expect(getMetaValue(sql, "assessor_conversation_id")).toBe(String(assessorConv.id));

			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			const insertMsg = (id: string, role: "user" | "assistant", text: string, ts: number) => {
				sql.exec(
					`INSERT INTO openspeak_messages (id, role, text, timestamp, language_key)
					 VALUES (?, ?, ?, ?, 'japanese')`,
					id,
					role,
					text,
					ts,
				);
			};

			// Turn 1 & 2: below cold-start threshold (3)
			insertMsg("m1", "user", "こんにちは、今日は京都のカフェに行きました。", t0 + 1000);
			const r1 = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				hasApiKey: true,
				now: t0 + 1000,
			});
			expect(r1.recorded).toBe(true);
			expect(r1.enqueued).toBe(false);
			expect(r1.reason).toBe("below_threshold");
			expect(r1.threshold).toBe(3);

			insertMsg("m2", "user", "浅煎りのコーヒーを飲んで、ケーキも食べちゃった！", t0 + 2000);
			const r2 = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				hasApiKey: true,
				now: t0 + 2000,
			});
			expect(r2.enqueued).toBe(false);
			expect(r2.reason).toBe("below_threshold");

			// Turn 3 without API key -> cleanly defers
			insertMsg("m3", "user", "明日は友達と鴨川の近くをサイクリングする予定です。", t0 + 3000);
			const r3NoKey = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				hasApiKey: false,
				now: t0 + 3000,
			});
			expect(r3NoKey.enqueued).toBe(false);
			expect(r3NoKey.reason).toBe("no_api_key");

			// Queue faux tool call response for cold-start assessment
			faux.setResponses([
				(context) => {
					observedContexts.push(context);
					return fauxAssistantMessage(
						[
							fauxToolCall(COMMIT_PROFICIENCY_TOOL_NAME, {
								languageKey: "japanese",
								turnsEvaluated: 3,
								observedSubSkills: {
									speakingFluency: 3.1,
									lexicalRange: 3.0,
									grammarAccuracy: 2.9,
									listeningComprehension: 3.1,
									pragmatics: 3.0,
								},
								batchEvidenceWeight: 0.8,
								newMilestones: [
									{
										id: "b1-describe-daily-plans",
										level: "B1",
										domain: "daily_life",
										statement:
											"Can describe café visits and weekend cycling plans naturally",
										evidenceQuote:
											"明日は友達と鴨川の近くをサイクリングする予定です。",
									},
								],
								errorObservations: [
									{
										id: "ja-register-mix",
										pattern:
											"Occasionally mixes casual 食べちゃった with polite です/ます",
										category: "register",
										exampleWrong: "ケーキも食べちゃった！ ... 予定です。",
										exampleRight: "ケーキも食べてしまいました。",
									},
								],
								producedLexicalIds: [lex.item.id],
								tutorNote:
									"Natural B1 speaker; gently reinforce register consistency.",
							}),
						],
						{ stopReason: "toolUse" },
					);
				},
			]);

			const armedWakes: Wake[] = [];
			const r3 = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				hasApiKey: true,
				armAlarm: async (wake) => {
					armedWakes.push(wake);
				},
				now: t0 + 4000,
			});
			expect(r3.enqueued).toBe(true);
			expect(r3.reason).toBe("enqueued");
			expect(armedWakes.length).toBeGreaterThanOrEqual(1);

			// Wait for background pi-durable run to finish (1 turn only due to control: { terminate: true }!)
			await assessorConv.waitForIdle(BACKGROUND_CONTEXT);
			expect(faux.state.callCount).toBe(1);

			// Verify <current_proficiency> section was injected with activeLexicalItems
			const leadingSystem = observedContexts[0]?.messages.find((m) => m.role === "system");
			expect(leadingSystem?.role).toBe("system");
			if (leadingSystem?.role === "system") {
				const renderedSection = leadingSystem.sections?.current_proficiency ?? "";
				expect(renderedSection).toContain("lex-ja-tabeteshimau");
				expect(renderedSection).toContain("食べてしまう");
			}

			// Verify proficiency + history + stealth SRS production credit were committed
			const updatedProf = getProficiency(sql, "japanese");
			expect(updatedProf?.cefr).toBe("B1");
			expect(updatedProf?.assessedUserTurns).toBe(3);
			expect(updatedProf?.milestones).toHaveLength(1);
			expect(updatedProf?.recurringErrors).toHaveLength(1);
			expect(updatedProf?.notes).toContain("Natural B1 speaker");

			const history = listProficiencyHistory(sql, "japanese");
			expect(history).toHaveLength(1);
			expect(history[0].cefr).toBe("B1");

			const updatedLex = listLexicalItems(sql, "japanese").find((i) => i.id === lex.item.id);
			expect(updatedLex?.reps).toBe(1);
			expect(updatedLex?.lastProducedAt).not.toBeNull();
			expect(committedEvents).toHaveLength(1);
			expect(committedEvents[0].producedLexicalIds).toEqual([lex.item.id]);

			// Steady-state cadence now uses assessEveryNTurns (e.g. 6) instead of 3
			insertMsg("m4", "user", "そうですね、敬語も少しずつ練習したいです。", t0 + 5000);
			const rSteady = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				assessEveryNTurns: 6,
				hasApiKey: true,
				now: t0 + 5000,
			});
			expect(rSteady.enqueued).toBe(false);
			expect(rSteady.threshold).toBe(6);

			// Run 4 more manual assessments (bringing total to 5) -> verify periodic reset triggers on #5!
			for (let run = 2; run <= 5; run++) {
				faux.appendResponses([
					fauxAssistantMessage(
						[
							fauxToolCall(COMMIT_PROFICIENCY_TOOL_NAME, {
								languageKey: "japanese",
								turnsEvaluated: 1,
								observedSubSkills: {
									speakingFluency: 3.2,
									lexicalRange: 3.1,
									grammarAccuracy: 3.0,
									listeningComprehension: 3.2,
									pragmatics: 3.1,
								},
								batchEvidenceWeight: 0.6,
								newMilestones: [],
								errorObservations: [],
								producedLexicalIds: [],
								tutorNote: `Assessment #${run}`,
							}),
						],
						{ stopReason: "toolUse" },
					),
				]);
				const manual = await runAssessmentNow({
					sql,
					harness,
					assessorConv,
					languageKey: "japanese",
					hasApiKey: true,
					waitForCompletion: true,
					now: t0 + run * 10_000,
				});
				expect(manual.queued).toBe(true);
				expect(manual.completed).toBe(true);
			}

			expect(getMetaValue(sql, "assessor_run_count")).toBe("5");
			expect(getMetaValue(sql, "assessor_last_reset_count")).toBe("5");
			expect(listProficiencyHistory(sql, "japanese")).toHaveLength(5);

			// Transcript context was reset after the 5th assessment
			const postResetContext = await assessorConv.context(BACKGROUND_CONTEXT);
			expect(postResetContext.head?.kind).toBe("pi.reset");

			await harness.close(BACKGROUND_CONTEXT);
		});
	});

	it("defers assessment when user turns have insufficient non-whitespace signal (< 20 chars)", async () => {
		const stub = getIsolatedStub("insufficient-signal");
		await runInDurableObject(stub, async (_instance, state) => {
			const sql = state.storage.sql;
			sql.exec(
				`CREATE TABLE IF NOT EXISTS openspeak_messages (
					id TEXT PRIMARY KEY,
					role TEXT NOT NULL,
					text TEXT NOT NULL,
					timestamp INTEGER NOT NULL,
					language_key TEXT
				)`,
			);
			initPedagogyTables(sql);

			const registry = createRegistry();
			const models = createModels();
			const harness = await Harness.open(
				new MemoryStorage(),
				{ models, registry },
				BACKGROUND_CONTEXT,
			);
			const assessorConv = await ensureAssessorConversation(harness, sql, "gpt-6.2-sol");

			const t0 = 1_700_000_000_000;
			for (let i = 1; i <= 3; i++) {
				sql.exec(
					`INSERT INTO openspeak_messages (id, role, text, timestamp, language_key)
					 VALUES (?, 'user', 'はい', ?, 'japanese')`,
					`short-${i}`,
					t0 + i * 1000,
				);
			}

			// 3 short turns = 6 chars total (< 20)
			for (let i = 1; i <= 2; i++) {
				await recordUserTurnAndMaybeAssess({
					sql,
					harness,
					assessorConv,
					languageKey: "Japanese",
					hasApiKey: true,
					now: t0 + i * 1000,
				});
			}
			const r3 = await recordUserTurnAndMaybeAssess({
				sql,
				harness,
				assessorConv,
				languageKey: "Japanese",
				hasApiKey: true,
				now: t0 + 3000,
			});
			expect(r3.recorded).toBe(true);
			expect(r3.enqueued).toBe(false);
			expect(r3.reason).toBe("insufficient_signal");

			await harness.close(BACKGROUND_CONTEXT);
		});
	});
});
