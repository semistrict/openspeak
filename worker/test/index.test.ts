import { env, runInDurableObject, SELF } from "cloudflare:test";
import { generateOriginKeyPair, type BouncerWellKnownDocument } from "@bouncer/client";
import { newHttpBatchRpcSession } from "capnweb";
import { expect, it, vi } from "vite-plus/test";
import { signJwt } from "../src/auth/crypto.ts";
import type { OpenSpeakState } from "../src/types.ts";
import { fakeBouncer, json, requestUrl } from "./fakeBouncer.ts";

const TEST_JWT_SECRET = "test-jwt-secret-for-vitest-only-do-not-use-in-prod";

async function makeBearer(user: {
	sub: string;
	email: string;
	role: "admin" | "member";
}): Promise<Record<string, string>> {
	const token = await signJwt(user, TEST_JWT_SECRET);
	return { Authorization: `Bearer ${token}` };
}

it("exposes public /health and blocks unauthenticated API requests with 401", async () => {
	const healthRes = await SELF.fetch("https://example.com/health");
	expect(healthRes.status).toBe(200);
	const body = (await healthRes.json()) as {
		ok: boolean;
		authRequired: boolean;
		authMode: string;
		authModes: string[];
		bouncerIssuer: string;
		inviteOnly: boolean;
		emailFrom: string;
		models: { realtime: string; subagent: string; transcription: string; tts: string };
	};
	expect(body.ok).toBe(true);
	expect(body.authRequired).toBe(true);
	expect(body.authMode).toBe("bouncer");
	expect(body.authModes).toEqual(["bouncer", "magic-link"]);
	expect(body.bouncerIssuer).toBe("https://bouncer.semistrict.com");
	expect(body.inviteOnly).toBe(true);
	expect(body.emailFrom).toBe("login@mail.semistrict.com");
	expect(body.models.realtime).toBe("gpt-realtime-2.1");
	expect(body.models.subagent).toBe("gpt-6.2-sol");
	expect(body.models.transcription).toBe("gpt-transcribe");
	expect(body.models.tts).toBe("gpt-realtime-2.1-mini");

	const stateRes = await SELF.fetch("https://example.com/state");
	expect(stateRes.status).toBe(401);

	const sessionRes = await SELF.fetch("https://example.com/session", { method: "POST" });
	expect(sessionRes.status).toBe(401);

	const invitesRes = await SELF.fetch("https://example.com/admin/invites");
	expect(invitesRes.status).toBe(401);

	const mapPhrasesRes = await SELF.fetch("https://example.com/map-phrases", { method: "POST" });
	expect(mapPhrasesRes.status).toBe(401);

	const designSceneRes = await SELF.fetch("https://example.com/design-scene", { method: "POST" });
	expect(designSceneRes.status).toBe(401);

	const profileRes = await SELF.fetch("https://example.com/profile", { method: "POST" });
	expect(profileRes.status).toBe(401);

	const srsDueRes = await SELF.fetch("https://example.com/srs/due");
	expect(srsDueRes.status).toBe(401);
});

it("serves OpenSpeak's sealed Bouncer origin document at /.well-known/bouncer.json without auth", async () => {
	const bouncer = fakeBouncer("k-index");
	const originalFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
		requestUrl(input) === "https://bouncer.semistrict.com/.well-known/jwks.json"
			? Promise.resolve(bouncer.jwksResponse())
			: originalFetch(input, init),
	);
	try {
		const res = await SELF.fetch("https://example.com/.well-known/bouncer.json", {
			redirect: "manual",
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");

		const doc = (await res.json()) as BouncerWellKnownDocument;
		const expectedKey = await generateOriginKeyPair({ seed: env.BOUNCER_ORIGIN_SEED });
		expect(doc.origin).toBe("https://example.com");
		expect(doc.keys).toEqual([expectedKey.wellKnownKey]);
		expect(doc.keys[0]?.alg).toBe("ML-DSA-65");
		expect(await bouncer.openPolicy(doc)).toEqual({
			v: 1,
			name: "OpenSpeak",
			waitlist: true,
			admins: ["ramon@echophase.com"],
			request_username: true,
			native_clients: true,
		});
	} finally {
		vi.stubGlobal("fetch", originalFetch);
	}
});

it("serves native device login with the API's CORS headers for the Electron renderer", async () => {
	const originalFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
		requestUrl(input) === "https://bouncer.semistrict.com/oauth/device_authorization"
			? Promise.resolve(
					json({
						device_code: "dev_cors",
						user_code: "WXYZ-1234",
						verification_uri: "https://bouncer.semistrict.com/device",
						expires_in: 600,
						interval: 5,
					}),
				)
			: originalFetch(input, init),
	);
	try {
		const res = await SELF.fetch("https://example.com/auth/bouncer/device/start", {
			method: "POST",
			headers: { Origin: "file://", "Content-Type": "application/json" },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		const body = (await res.json()) as { user_code: string; device_token: string };
		expect(body.user_code).toBe("WXYZ-1234");
		expect(body.device_token).toMatch(/^bws1\./);
	} finally {
		vi.stubGlobal("fetch", originalFetch);
	}
});

it("enforces invite-only magic-link requests via Cloudflare Email Sending", async () => {
	// Stranger gets 403
	const strangerRes = await SELF.fetch("https://example.com/auth/request", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: "stranger@evil.example" }),
	});
	expect(strangerRes.status).toBe(403);

	// Invited admin receives magic link + 6-digit code via env.EMAIL.send
	const invitedRes = await SELF.fetch("https://example.com/auth/request", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: "ramon@echophase.com" }),
	});
	expect(invitedRes.status).toBe(200);
	const payload = (await invitedRes.json()) as { ok: boolean; email: string };
	expect(payload.ok).toBe(true);
	expect(payload.email).toBe("ramon@echophase.com");
});

it("isolates each user in their own Durable Object and supports live invite/revocation", async () => {
	const adminHeaders = await makeBearer({
		sub: "usr_admin_ramon",
		email: "ramon@echophase.com",
		role: "admin",
	});

	// Admin writes personal state to their DO
	const writeRes = await SELF.fetch("https://example.com/state/meta", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...adminHeaders },
		body: JSON.stringify({ learningLanguage: "Japanese", activeVoice: "harema" }),
	});
	expect(writeRes.status).toBe(200);

	const msgRes = await SELF.fetch("https://example.com/state/message", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...adminHeaders },
		body: JSON.stringify({
			id: "m1",
			role: "assistant",
			text: "おはようございます！",
			timestamp: 1_700_000_000_000,
			fullTranslation: "Good morning!",
		}),
	});
	expect(msgRes.status).toBe(200);

	// Admin invites friend@example.com
	const inviteRes = await SELF.fetch("https://example.com/admin/invites", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...adminHeaders },
		body: JSON.stringify({ email: "friend@example.com", role: "member" }),
	});
	expect(inviteRes.status).toBe(200);

	const friendHeaders = await makeBearer({
		sub: "usr_member_friend",
		email: "friend@example.com",
		role: "member",
	});

	// Friend tries to spoof session param/header to read Admin's DO -> still gets ONLY their own empty DO!
	const friendStateRes = await SELF.fetch(
		"https://example.com/state?session=usr_admin_ramon",
		{
			headers: {
				...friendHeaders,
				"X-OpenSpeak-Session": "usr_admin_ramon",
			},
		},
	);
	expect(friendStateRes.status).toBe(200);
	const friendState = (await friendStateRes.json()) as OpenSpeakState;
	expect(friendState.sessionId).toBe("usr_member_friend");
	expect(friendState.messages).toHaveLength(0);
	expect(friendState.learningLanguage).toBeNull();

	// Friend cannot manage invites
	const friendAdminAttempt = await SELF.fetch("https://example.com/admin/invites", {
		headers: friendHeaders,
	});
	expect(friendAdminAttempt.status).toBe(403);

	// Admin revokes friend -> friend's existing JWT is rejected immediately!
	const revokeRes = await SELF.fetch("https://example.com/admin/invites", {
		method: "DELETE",
		headers: { "Content-Type": "application/json", ...adminHeaders },
		body: JSON.stringify({ email: "friend@example.com" }),
	});
	expect(revokeRes.status).toBe(200);

	const revokedAccess = await SELF.fetch("https://example.com/state", {
		headers: friendHeaders,
	});
	expect(revokedAccess.status).toBe(403);
});

it("keeps ambient TV-show context across short pauses and auto-resets after >1 hour of silence", async () => {
	const headers = await makeBearer({
		sub: "usr_ambient_test",
		email: "ramon@echophase.com",
		role: "admin",
	});
	const t0 = Date.now();

	const u1 = await SELF.fetch("https://example.com/ambient/utterance", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ text: "Detective: The train leaves at midnight.", timestamp: t0 }),
	});
	expect(u1.status).toBe(200);

	const u2 = await SELF.fetch("https://example.com/ambient/utterance", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({
			text: "Suspect: I never bought a ticket!",
			timestamp: t0 + 15 * 60_000,
		}),
	});
	expect(u2.status).toBe(200);
	const b2 = (await u2.json()) as {
		autoResetTriggered: boolean;
		ambient: { utterances: Array<{ text: string }> };
	};
	expect(b2.autoResetTriggered).toBe(false);
	expect(b2.ambient.utterances).toHaveLength(2);

	// >60 min gap -> pi-durable ambient subagent auto-resets
	const u3 = await SELF.fetch("https://example.com/ambient/utterance", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({
			text: "News anchor: Welcome to the evening broadcast.",
			timestamp: t0 + 95 * 60_000,
		}),
	});
	expect(u3.status).toBe(200);
	const b3 = (await u3.json()) as {
		autoResetTriggered: boolean;
		ambient: { utterances: Array<{ text: string }>; resetCount: number };
	};
	expect(b3.autoResetTriggered).toBe(true);
	expect(b3.ambient.resetCount).toBe(1);
	expect(b3.ambient.utterances).toHaveLength(1);
});

it("fires the Durable Object alarm automatically when ambient context is older than 1 hour", async () => {
	const headers = await makeBearer({
		sub: "usr_alarm_test",
		email: "ramon@echophase.com",
		role: "admin",
	});
	const staleTs = Date.now() - 65 * 60_000;

	const u1 = await SELF.fetch("https://example.com/ambient/utterance", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ text: "Old show dialogue from over an hour ago.", timestamp: staleTs }),
	});
	expect(u1.status).toBe(200);

	const stateRes = await SELF.fetch("https://example.com/state", { headers });
	expect(stateRes.status).toBe(200);
	const state = (await stateRes.json()) as OpenSpeakState;
	expect(state.ambient.utterances).toHaveLength(0);
	expect(state.ambient.resetCount).toBeGreaterThanOrEqual(1);
});

it("persists learner profile, proficiency seed, stealth FSRS-5 production credit, and preserves pedagogy across /state/clear", async () => {
	// Unauthenticated pedagogy routes must return 401
	for (const path of ["/state/pedagogy", "/profile", "/srs/due", "/briefings"]) {
		const unauth = await SELF.fetch(`https://example.com${path}`);
		expect(unauth.status).toBe(401);
	}

	const headers = await makeBearer({
		sub: "usr_pedagogy_e2e",
		email: "ramon@echophase.com",
		role: "admin",
	});

	// Set active language to Japanese
	const metaRes = await SELF.fetch("https://example.com/state/meta", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ learningLanguage: "Japanese" }),
	});
	expect(metaRes.status).toBe(200);

	// Update learner profile with interests, conversational islands, and self-reported B1 seed
	const profileRes = await SELF.fetch("https://example.com/profile", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({
			displayName: "Ramon",
			occupation: "Systems engineer",
			replaceInterests: ["distributed systems", "pour-over coffee"],
			replaceHobbies: ["bouldering"],
			languageKey: "japanese",
			languageGoal: "Discuss architecture trade-offs naturally",
			correctionStyle: "gentle_recast",
			selfReportedCefr: "B1",
			addIsland: {
				languageKey: "japanese",
				title: "Explaining distributed databases",
				topic: "Describing consensus, durability, and latency trade-offs",
				keyPhrases: ["分散システム", "遅延を減らす"],
			},
		}),
	});
	expect(profileRes.status).toBe(200);
	const profilePayload = (await profileRes.json()) as {
		ok: boolean;
		profile: {
			displayName?: string;
			occupation?: string;
			interests: string[];
			hobbies: string[];
			islands: Array<{ title: string }>;
		};
		proficiencyByLanguage: Record<string, { cefr: string; selfReportedCefr?: string | null }>;
		pedagogyVersion: number;
	};
	expect(profilePayload.ok).toBe(true);
	expect(profilePayload.profile.occupation).toBe("Systems engineer");
	expect(profilePayload.profile.interests).toContain("pour-over coffee");
	expect(profilePayload.profile.hobbies).toContain("bouldering");
	expect(profilePayload.profile.islands).toHaveLength(1);
	expect(profilePayload.proficiencyByLanguage.japanese?.cefr).toBe("B1");
	expect(profilePayload.proficiencyByLanguage.japanese?.selfReportedCefr).toBe("B1");
	const vAfterProfile = profilePayload.pedagogyVersion;
	expect(vAfterProfile).toBeGreaterThan(0);

	// Capture a phrase via press-and-hold SRS capture
	const captureRes = await SELF.fetch("https://example.com/srs/capture", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({
			language: "Japanese",
			phrase: "分散システム",
			translation: "distributed systems",
			source: "phrase_hold",
		}),
	});
	expect(captureRes.status).toBe(200);
	const captureBody = (await captureRes.json()) as {
		ok: boolean;
		item: { id: string; phrase: string; reps: number };
		pedagogyVersion: number;
	};
	expect(captureBody.ok).toBe(true);
	expect(captureBody.item.phrase).toBe("分散システム");
	expect(captureBody.pedagogyVersion).toBeGreaterThan(vAfterProfile);

	// User produces the phrase naturally in conversation -> 0-LLM stealth FSRS-5 production credit
	const turnTs = Date.now() + 5_000;
	const msgRes = await SELF.fetch("https://example.com/state/message", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({
			id: "u-srs-1",
			role: "user",
			text: "仕事で分散システムを作っています。",
			timestamp: turnTs,
		}),
	});
	expect(msgRes.status).toBe(200);

	// Verify pedagogy snapshot shows production credit and intact profile/proficiency
	const pedRes = await SELF.fetch("https://example.com/state/pedagogy", { headers });
	expect(pedRes.status).toBe(200);
	const ped = (await pedRes.json()) as {
		profile: { interests: string[] };
		proficiencyByLanguage: Record<string, { cefr: string; totalUserTurns: number }>;
		lexicalItems: Array<{ phrase: string; reps: number; lastProducedAt?: number | null }>;
		pedagogyVersion: number;
	};
	expect(ped.profile.interests).toContain("distributed systems");
	expect(ped.proficiencyByLanguage.japanese?.totalUserTurns).toBe(1);
	const tracked = ped.lexicalItems.find((i) => i.phrase === "分散システム");
	expect(tracked).toBeDefined();
	expect(tracked?.reps).toBeGreaterThanOrEqual(1);
	expect(tracked?.lastProducedAt).toBe(turnTs);

	// Briefings list & missing audio 404
	const briefingsRes = await SELF.fetch("https://example.com/briefings?language=japanese", {
		headers,
	});
	expect(briefingsRes.status).toBe(200);
	const briefingsBody = (await briefingsRes.json()) as { briefings: unknown[] };
	expect(briefingsBody.briefings).toEqual([]);

	const missingAudio = await SELF.fetch("https://example.com/briefings/does-not-exist/audio", {
		headers,
	});
	expect(missingAudio.status).toBe(404);

	// Default /state/clear removes chat messages but PRESERVES profile, proficiency, and lexical items
	const clearRes = await SELF.fetch("https://example.com/state/clear", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({}),
	});
	expect(clearRes.status).toBe(200);
	const clearedState = ((await clearRes.json()) as { state: OpenSpeakState }).state;
	expect(clearedState.messages).toHaveLength(0);
	expect(clearedState.profile?.occupation).toBe("Systems engineer");
	expect(clearedState.proficiencyByLanguage?.japanese?.cefr).toBe("B1");
	expect(clearedState.lexicalItems?.length).toBeGreaterThanOrEqual(1);

	// Explicit resetPedagogy: true clears durable pedagogy tables
	const hardClearRes = await SELF.fetch("https://example.com/state/clear", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ resetPedagogy: true }),
	});
	expect(hardClearRes.status).toBe(200);
	const hardCleared = ((await hardClearRes.json()) as { state: OpenSpeakState }).state;
	expect(hardCleared.profile?.interests).toEqual([]);
	expect(Object.keys(hardCleared.proficiencyByLanguage ?? {})).toHaveLength(0);
	expect(hardCleared.lexicalItems ?? []).toHaveLength(0);
});

it("supports Cap'n Web RPC (/rpc) pipelining directly into per-user SQLite Durable Objects via Workers RPC", async () => {
	const token = await signJwt(
		{
			sub: "usr_capnweb_test",
			email: "ramon@echophase.com",
			role: "admin",
			provider: "bouncer",
		},
		TEST_JWT_SECRET,
	);

	interface TestUserSessionRpc {
		getCurrentUser(): Promise<{ id: string; email: string; role: "admin" | "member" }>;
		updateMeta(patch: {
			learningLanguage?: string | null;
			activeVoice?: string | null;
		}): Promise<{ ok: true; state: OpenSpeakState; pedagogyVersion: number }>;
		upsertMessage(msg: {
			id: string;
			role: "user" | "assistant";
			text: string;
			timestamp: number;
		}): Promise<{ ok: true; id: string; pedagogyVersion: number }>;
		getState(): Promise<OpenSpeakState>;
	}
	interface TestRootRpc {
		authenticate(token: string, apiKey?: string): TestUserSessionRpc;
	}

	const originalFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
		SELF.fetch(input, init),
	);
	try {
		// Pipelined authenticate + updateMeta + upsertMessage + getState in a single Cap'n Web batch!
		const api = newHttpBatchRpcSession<TestRootRpc>("https://example.com/rpc");
		const session = api.authenticate(token);
		const userPromise = session.getCurrentUser();
		const metaPromise = session.updateMeta({ learningLanguage: "Spanish", activeVoice: "marin" });
		const msgPromise = session.upsertMessage({
			id: "rpc-msg-1",
			role: "assistant",
			text: "¡Hola! ¿Cómo estás hoy?",
			timestamp: 1_700_000_000_000,
		});
		const [user, metaRes, msgRes] = await Promise.all([userPromise, metaPromise, msgPromise]);
		expect(user.id).toBe("usr_capnweb_test");
		expect(user.role).toBe("admin");
		expect(metaRes.ok).toBe(true);
		expect(msgRes.ok).toBe(true);

		// Second batch verifies durability in per-user SQLite DO
		const api2 = newHttpBatchRpcSession<TestRootRpc>("https://example.com/rpc");
		const state = await api2.authenticate(token).getState();
		expect(state.sessionId).toBe("usr_capnweb_test");
		expect(state.learningLanguage).toBe("Spanish");
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]?.text).toBe("¡Hola! ¿Cómo estás hoy?");

		// Reject invalid token
		const api3 = newHttpBatchRpcSession<TestRootRpc>("https://example.com/rpc");
		await expect(api3.authenticate("not-a-valid-jwt").getState()).rejects.toThrow();
	} finally {
		vi.stubGlobal("fetch", originalFetch);
	}
});

it("stores all state canonically in @earendil-works/pi-durable (zero openspeak_messages table) and supports completeOnboarding over Cap'n Web", async () => {
	const healthRes = await SELF.fetch("https://example.com/health");
	const health = (await healthRes.json()) as {
		canonicalStore: string;
		storage: string;
		doTransport: string;
		clientRpc: string;
	};
	expect(health.canonicalStore).toBe("@earendil-works/pi-durable");
	expect(health.storage).toBe("sqlite-only");
	expect(health.doTransport).toBe("workers-rpc");
	expect(health.clientRpc).toBe("capnweb");

	const token = await signJwt(
		{
			sub: "usr_pi_canonical",
			email: "ramon@echophase.com",
			role: "admin",
			provider: "bouncer",
		},
		TEST_JWT_SECRET,
	);

	interface OnboardingRpc {
		authenticate(
			token: string,
		): {
			completeOnboarding(input: {
				language: string;
				cefr: "A1" | "A2" | "B1" | "B2" | "C1" | "C2";
				activeVoice?: string | null;
			}): Promise<{ ok: true; state: OpenSpeakState; pedagogyVersion: number }>;
			getState(): Promise<OpenSpeakState>;
		};
	}

	const originalFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
		SELF.fetch(input, init),
	);
	try {
		const api = newHttpBatchRpcSession<OnboardingRpc>("https://example.com/rpc");
		const res = await api.authenticate(token).completeOnboarding({
			language: "French",
			cefr: "A2",
			activeVoice: "cedar",
		});
		expect(res.ok).toBe(true);
		expect(res.state.learningLanguage).toBe("French");
		expect(res.state.activeVoice).toBe("cedar");
		expect(res.state.proficiencyByLanguage?.french?.cefr).toBe("A2");
	} finally {
		vi.stubGlobal("fetch", originalFetch);
	}

	// Verify inside SQLite DO directly that legacy openspeak_messages table does NOT exist
	const stub = env.OPENSPEAK_DO.get(env.OPENSPEAK_DO.idFromName("usr_pi_canonical"));
	const tables = await runInDurableObject(stub, (_instance, state) => {
		return state.storage.sql
			.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
			.toArray()
			.map((row) => row.name);
	});
	expect(tables).not.toContain("openspeak_messages");
	expect(tables).not.toContain("openspeak_meta");
	expect(tables).not.toContain("openspeak_ambient");
	expect(tables).toContain("openspeak_briefing_audio");
	expect(tables).toContain("openspeak_tts_cache");
});
