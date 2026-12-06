import { env } from "cloudflare:test";
import {
	CLIENT_ASSERTION_TYPE,
	base64UrlDecode,
	base64UrlEncode,
	claimsToUser,
	createBouncerClientCache,
	generateOriginKeyPair,
	type BouncerIdTokenClaims,
	type BouncerWellKnownDocument,
} from "@bouncer/client";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
	OPENSPEAK_SESSION_PATH,
	handleBouncerRequest,
	mintBouncerSession,
	type BouncerEnv,
} from "../src/auth/bouncer.ts";
import { verifyJwt } from "../src/auth/crypto.ts";
import { decodeJwtPart, fakeBouncer, json, requestUrl, type FakeBouncer } from "./fakeBouncer.ts";

const encoder = new TextEncoder();
const ISSUER = "https://bouncer.test";
const ORIGIN = "https://openspeak.semistrict.com";
const JWT_SECRET = "bouncer-test-jwt-secret";

const TEST_ENV: BouncerEnv = {
	BOUNCER_ISSUER: ISSUER,
	BOUNCER_WAITLIST: "true",
	BOUNCER_ORIGIN_SEED: env.BOUNCER_ORIGIN_SEED,
	ALLOWED_EMAILS: "ramon@echophase.com",
	JWT_SECRET,
};

interface FakeRoutes {
	token?: (form: URLSearchParams) => Response;
	deviceAuthorization?: (form: URLSearchParams) => Response;
}

/**
 * OpenSpeak's Bouncer routes, talking to a fake Bouncer at `ISSUER`, with a browser-like
 * cookie jar so a sign-in can carry its cookies from one request to the next.
 */
function openspeakWorker(bouncer: FakeBouncer, routes: FakeRoutes = {}) {
	const fakeFetch: typeof fetch = async (input, init) => {
		// The SDK posts every form as a urlencoded string.
		const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
		const url = requestUrl(input);
		if (url === `${ISSUER}/.well-known/jwks.json`) {
			return bouncer.jwksResponse();
		}
		if (url === `${ISSUER}/oauth/token` && routes.token) {
			return routes.token(form);
		}
		if (url === `${ISSUER}/oauth/device_authorization` && routes.deviceAuthorization) {
			return routes.deviceAuthorization(form);
		}
		return new Response("Not found", { status: 404 });
	};
	const overrides = { fetch: fakeFetch, cache: createBouncerClientCache() };
	const cookies = new Map<string, string>();

	return {
		async request(path: string, init: RequestInit = {}): Promise<Response> {
			const headers = new Headers(init.headers);
			if (cookies.size > 0) {
				headers.set("Cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
			}
			const res = await handleBouncerRequest(
				new Request(new URL(path, ORIGIN), { ...init, headers }),
				TEST_ENV,
				overrides,
			);
			if (!res) {
				throw new Error(`no Bouncer route for ${path}`);
			}
			for (const cookie of res.headers.getSetCookie()) {
				const [pair = "", ...attributes] = cookie.split(";");
				const eq = pair.indexOf("=");
				const name = pair.slice(0, eq).trim();
				const cleared = attributes.some((a) => a.trim().toLowerCase() === "max-age=0");
				if (cleared) {
					cookies.delete(name);
				} else {
					cookies.set(name, pair.slice(eq + 1).trim());
				}
			}
			return res;
		},
		postJson(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
			return this.request(path, {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		},
	};
}

function idTokenClaims(extra: Record<string, unknown>): Record<string, unknown> {
	const nowSec = Math.floor(Date.now() / 1000);
	return { iss: ISSUER, aud: ORIGIN, iat: nowSec, exp: nowSec + 3600, ...extra };
}

/** The OpenSpeak session JWT a landing redirect carries in its `#bouncer_token=` fragment. */
function bouncerTokenFrom(res: Response): string {
	const location = new URL(res.headers.get("Location") ?? "");
	expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/`);
	return new URLSearchParams(location.hash.slice(1)).get("bouncer_token") ?? "";
}

describe("OpenSpeak's /.well-known/bouncer.json", () => {
	it("publishes the origin key and seals OpenSpeak's policy so only Bouncer can read it", async () => {
		const bouncer = fakeBouncer("k-wk");
		const res = await openspeakWorker(bouncer).request("/.well-known/bouncer.json");
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");

		const text = await res.text();
		const doc = JSON.parse(text) as BouncerWellKnownDocument;
		const originKey = await generateOriginKeyPair({ seed: env.BOUNCER_ORIGIN_SEED });
		expect(doc.origin).toBe(ORIGIN);
		expect(doc.keys).toEqual([originKey.wellKnownKey]);
		expect(doc.policy.kid).toBe(bouncer.encryptionKid);
		expect(text).not.toContain("ramon@echophase.com");
		expect(await bouncer.openPolicy(doc)).toEqual({
			v: 1,
			name: "OpenSpeak",
			waitlist: true,
			admins: ["ramon@echophase.com"],
			request_username: true,
			native_clients: true,
		});
	});
});

describe("Bouncer web sign-in", () => {
	it("signs in through Bouncer with a client assertion and lands in the web app with an OpenSpeak session", async () => {
		const bouncer = fakeBouncer("web-k1");
		const idToken = bouncer.sign(
			idTokenClaims({
				sub: "usr_web_1",
				app_role: "admin",
				role: "admin",
				preferred_username: "ramon",
			}),
		);
		let tokenForm = new URLSearchParams();
		const worker = openspeakWorker(bouncer, {
			token: (form) => {
				tokenForm = form;
				return json({
					id_token: idToken,
					access_token: "at_web",
					refresh_token: "rt_web",
					expires_in: 3600,
				});
			},
		});

		const login = await worker.request("/auth/bouncer/login");
		expect(login.status).toBe(302);
		const authorizeUrl = new URL(login.headers.get("Location") ?? "");
		expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(`${ISSUER}/oauth/authorize`);
		expect(authorizeUrl.searchParams.get("client_id")).toBe(ORIGIN);
		expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/bouncer/callback`);
		expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
		expect(authorizeUrl.searchParams.has("config_id")).toBe(false);
		// Hand-off only: OpenSpeak mints its own session, so it asks for no refresh token.
		expect(authorizeUrl.searchParams.get("scope")).toBe("openid");

		const state = authorizeUrl.searchParams.get("state") ?? "";
		const callback = await worker.request(
			`/auth/bouncer/callback?code=auth_code_123&state=${state}`,
		);
		expect(callback.status).toBe(302);
		expect(callback.headers.get("Location")).toBe(`${ORIGIN}${OPENSPEAK_SESSION_PATH}`);

		// The code exchange authenticates OpenSpeak with an assertion signed by its origin key.
		expect(tokenForm.get("grant_type")).toBe("authorization_code");
		expect(tokenForm.get("code")).toBe("auth_code_123");
		expect(tokenForm.get("client_id")).toBe(ORIGIN);
		expect(tokenForm.get("client_assertion_type")).toBe(CLIENT_ASSERTION_TYPE);
		const assertion = tokenForm.get("client_assertion") ?? "";
		const originKey = await generateOriginKeyPair({ seed: env.BOUNCER_ORIGIN_SEED });
		expect(decodeJwtPart(assertion, 0)).toEqual({
			alg: "ML-DSA-65",
			typ: "JWT",
			kid: originKey.kid,
		});
		expect(decodeJwtPart(assertion, 1)).toMatchObject({
			iss: ORIGIN,
			sub: ORIGIN,
			aud: `${ISSUER}/oauth/token`,
		});
		const [headerB64, payloadB64, sigB64] = assertion.split(".");
		expect(
			ml_dsa65.verify(
				base64UrlDecode(sigB64 ?? ""),
				encoder.encode(`${headerB64}.${payloadB64}`),
				base64UrlDecode(originKey.publicKey),
			),
		).toBe(true);

		const landing = await worker.request(OPENSPEAK_SESSION_PATH);
		expect(landing.status).toBe(302);
		const verified = await verifyJwt(bouncerTokenFrom(landing), JWT_SECRET);
		expect(verified).toMatchObject({
			sub: "usr_web_1",
			email: "ramon",
			role: "admin",
			provider: "bouncer",
		});
	});

	it("lands a failed sign-in in the web app as an auth error", async () => {
		const worker = openspeakWorker(fakeBouncer("web-k2"));
		const login = await worker.request("/auth/bouncer/login");
		const state = new URL(login.headers.get("Location") ?? "").searchParams.get("state") ?? "";

		const callback = await worker.request(
			`/auth/bouncer/callback?error=access_denied&state=${state}`,
		);
		expect(callback.headers.get("Location")).toBe(
			`${ORIGIN}${OPENSPEAK_SESSION_PATH}?bouncer_error=access_denied`,
		);
		const landing = await worker.request(`${OPENSPEAK_SESSION_PATH}?bouncer_error=access_denied`);
		expect(landing.headers.get("Location")).toBe(
			`${ORIGIN}/#auth_error=${encodeURIComponent("Bouncer sign-in failed: access_denied")}`,
		);
	});

	it("lands a callback without its sign-in state in the web app as an auth error", async () => {
		const worker = openspeakWorker(fakeBouncer("web-k4"));
		const callback = await worker.request("/auth/bouncer/callback?code=c1&state=never-started");
		expect(callback.status).toBe(302);
		expect(callback.headers.get("Location")).toBe(
			`${ORIGIN}${OPENSPEAK_SESSION_PATH}?bouncer_error=invalid_state`,
		);
	});

	it("lands in the web app with an auth error when there is no Bouncer session", async () => {
		const landing = await openspeakWorker(fakeBouncer("web-k3")).request(OPENSPEAK_SESSION_PATH);
		expect(landing.headers.get("Location")).toBe(
			`${ORIGIN}/#auth_error=${encodeURIComponent("Bouncer sign-in did not complete. Please try again.")}`,
		);
	});
});

describe("Native device login through the Worker", () => {
	it("polls pending, then trades the approved Bouncer session for an OpenSpeak session JWT", async () => {
		const bouncer = fakeBouncer("k1");
		const idToken = bouncer.sign(
			idTokenClaims({
				sub: "usr_openspeak_42",
				role: "member",
				preferred_username: "parakeet",
				client_auth: "none",
			}),
		);
		let deviceForm = new URLSearchParams();
		const tokenForms: URLSearchParams[] = [];
		const worker = openspeakWorker(bouncer, {
			deviceAuthorization: (form) => {
				deviceForm = form;
				return json({
					device_code: "dev_999",
					user_code: "ABCD-EFGH",
					verification_uri: `${ISSUER}/device`,
					verification_uri_complete: `${ISSUER}/device?code=ABCD-EFGH`,
					expires_in: 600,
					interval: 2,
				});
			},
			token: (form) => {
				tokenForms.push(form);
				return tokenForms.length === 1
					? json({ error: "authorization_pending" }, 400)
					: json({ id_token: idToken, access_token: "at_123", refresh_token: "rt_123" });
			},
		});

		const started = (await (await worker.postJson("/auth/bouncer/device/start", {})).json()) as {
			device_token: string;
		};
		expect(started).toMatchObject({
			user_code: "ABCD-EFGH",
			verification_uri: `${ISSUER}/device`,
			verification_uri_complete: `${ISSUER}/device?code=ABCD-EFGH`,
			expires_in: 600,
			interval: 2,
		});
		// The device code stays sealed inside device_token.
		expect(JSON.stringify(started)).not.toContain("dev_999");
		expect(deviceForm.get("client_id")).toBe(ORIGIN);
		expect(deviceForm.get("scope")).toBe("openid");

		const poll = { device_token: started.device_token, mode: "token" };
		expect(await (await worker.postJson("/auth/bouncer/device/poll", poll)).json()).toEqual({
			status: "pending",
			interval: 5,
			slow_down: false,
		});
		const approved = (await (await worker.postJson("/auth/bouncer/device/poll", poll)).json()) as {
			status: string;
			session: string;
		};
		expect(approved.status).toBe("approved");
		// The device grant is a native-client grant: client_id is the origin, with no assertion.
		expect(Object.fromEntries(tokenForms[1] ?? [])).toEqual({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			device_code: "dev_999",
			client_id: ORIGIN,
		});

		const exchanged = await worker.postJson(
			OPENSPEAK_SESSION_PATH,
			{},
			{ Authorization: `Bearer ${approved.session}` },
		);
		expect(exchanged.status).toBe(200);
		const body = (await exchanged.json()) as { ok: boolean; token: string; user: unknown };
		expect(body.user).toEqual({
			id: "usr_openspeak_42",
			email: "parakeet",
			role: "member",
			provider: "bouncer",
		});
		expect(await verifyJwt(body.token, JWT_SECRET)).toMatchObject({
			sub: "usr_openspeak_42",
			role: "member",
		});
	});

	it("refuses to mint an OpenSpeak session without a Bouncer session", async () => {
		const res = await openspeakWorker(fakeBouncer("k-none")).postJson(
			OPENSPEAK_SESSION_PATH,
			{},
			{
				Authorization: "Bearer bws1.not-a-real-session",
			},
		);
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			error: "Bouncer session is missing or expired. Please sign in again.",
		});
	});

	const startAndApprove = async (bouncer: FakeBouncer, tokenResponse: () => Response) => {
		const worker = openspeakWorker(bouncer, {
			deviceAuthorization: () =>
				json({
					device_code: "dev_1",
					user_code: "ABCD-EFGH",
					verification_uri: `${ISSUER}/device`,
					expires_in: 600,
				}),
			token: tokenResponse,
		});
		const started = (await (await worker.postJson("/auth/bouncer/device/start", {})).json()) as {
			device_token: string;
		};
		return worker.postJson("/auth/bouncer/device/poll", {
			device_token: started.device_token,
			mode: "token",
		});
	};

	it("rejects an approved id_token whose payload was tampered", async () => {
		const bouncer = fakeBouncer("bouncer-key-1");
		const claims = idTokenClaims({ sub: "usr_abc123", role: "member" });
		const [headerB64, , sigB64] = bouncer.sign(claims).split(".");
		const forgedPayload = base64UrlEncode(
			encoder.encode(JSON.stringify({ ...claims, sub: "usr_hacker", app_role: "admin" })),
		);
		const tampered = `${headerB64}.${forgedPayload}.${sigB64}`;

		const res = await startAndApprove(bouncer, () =>
			json({ id_token: tampered, access_token: "at_1" }),
		);
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			status: "error",
			error: "invalid_signature",
			error_description: "ID token signature verification failed",
		});
	});

	it("rejects an approved id_token without a subject", async () => {
		const bouncer = fakeBouncer("k-nosub");
		const idToken = bouncer.sign(idTokenClaims({ app_role: "admin" }));

		const res = await startAndApprove(bouncer, () =>
			json({ id_token: idToken, access_token: "at_1" }),
		);
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			status: "error",
			error: "invalid_token",
			error_description: "ID token is missing sub claim",
		});
	});

	it("passes Bouncer's terminal device-code errors through to the app", async () => {
		const res = await startAndApprove(fakeBouncer("k-expired"), () =>
			json({ error: "expired_token", error_description: "The device code has expired." }, 400),
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			status: "error",
			error: "expired_token",
			error_description: "The device code has expired.",
		});
	});
});

describe("OpenSpeak session minting from a Bouncer user", () => {
	const baseClaims: BouncerIdTokenClaims = {
		iss: ISSUER,
		sub: "usr_1",
		aud: ORIGIN,
		exp: 0,
		iat: 0,
		role: "member",
	};
	const mint = (extra: Record<string, unknown>) =>
		mintBouncerSession(
			claimsToUser({ ...baseClaims, ...extra } as BouncerIdTokenClaims),
			"jwt-secret",
		);

	it("grants admin only from the app-level app_role, never from an organization role", async () => {
		expect((await mint({ app_role: "admin" })).user.role).toBe("admin");
		expect((await mint({ app_role: "member", role: "admin", roles: ["admin"] })).user.role).toBe(
			"member",
		);
		expect((await mint({ org_id: "org_1", role: "admin", roles: ["admin"] })).user.role).toBe(
			"member",
		);
		expect((await mint({ app_role: "superadmin" })).user.role).toBe("member");
	});

	it("prefers the per-app username, then name, given_name, then sub as the display handle", async () => {
		const handle = async (extra: Record<string, unknown>) => (await mint(extra)).user.email;
		expect(await handle({ preferred_username: " parakeet ", name: "Ramon N" })).toBe("parakeet");
		expect(await handle({ name: "Ramon N", given_name: "Ramon" })).toBe("Ramon N");
		expect(await handle({ given_name: "Ramon" })).toBe("Ramon");
		expect(await handle({ preferred_username: "  " })).toBe("usr_1");
	});
});
