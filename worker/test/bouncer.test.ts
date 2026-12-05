import { env } from "cloudflare:test";
import {
	CLIENT_ASSERTION_TYPE,
	base64UrlDecode,
	base64UrlEncode,
	claimsToUser,
	createBouncerClientCache,
	generateOriginKeyPair,
	type BouncerClient,
	type BouncerIdTokenClaims,
} from "@bouncer/client";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
	createBouncerClient,
	mintBouncerSession,
	signPkceCookie,
	toDeviceLoginStart,
	verifyPkceCookie,
	type BouncerEnv,
} from "../src/auth/bouncer.ts";
import { verifyJwt } from "../src/auth/crypto.ts";
import { decodeJwtPart, fakeBouncer, json, requestUrl, type FakeBouncer } from "./fakeBouncer.ts";

const encoder = new TextEncoder();
const ISSUER = "https://bouncer.test";
const ORIGIN = "https://openspeak.semistrict.com";

const TEST_ENV: BouncerEnv = {
	BOUNCER_ISSUER: ISSUER,
	BOUNCER_WAITLIST: "true",
	BOUNCER_ORIGIN_SEED: env.BOUNCER_ORIGIN_SEED,
	ALLOWED_EMAILS: "ramon@echophase.com",
};

interface FakeRoutes {
	token?: (form: URLSearchParams) => Response;
	deviceAuthorization?: (form: URLSearchParams) => Response;
}

/** OpenSpeak's real Bouncer client, talking to a fake Bouncer at `ISSUER`. */
function openspeakClient(bouncer: FakeBouncer | null, routes: FakeRoutes = {}): BouncerClient {
	const fakeFetch: typeof fetch = async (input, init) => {
		// The SDK posts every form as a urlencoded string.
		const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
		const url = requestUrl(input);
		if (url === `${ISSUER}/.well-known/jwks.json` && bouncer) {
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
	return createBouncerClient(TEST_ENV, ORIGIN, {
		fetch: fakeFetch,
		cache: createBouncerClientCache(),
	});
}

function idTokenClaims(extra: Record<string, unknown>): Record<string, unknown> {
	const nowSec = Math.floor(Date.now() / 1000);
	return { iss: ISSUER, aud: ORIGIN, iat: nowSec, exp: nowSec + 3600, ...extra };
}

describe("OpenSpeak's /.well-known/bouncer.json", () => {
	it("publishes the origin key and seals OpenSpeak's policy so only Bouncer can read it", async () => {
		const bouncer = fakeBouncer("k-wk");
		const doc = await openspeakClient(bouncer).getWellKnownBouncerJson();
		const originKey = await generateOriginKeyPair({ seed: env.BOUNCER_ORIGIN_SEED });

		expect(doc.origin).toBe(ORIGIN);
		expect(doc.keys).toEqual([originKey.wellKnownKey]);
		expect(doc.policy.alg).toBe("ML-KEM-768+A256GCM");
		expect(doc.policy.kid).toBe(bouncer.encryptionKid);
		expect(JSON.stringify(doc)).not.toContain("ramon@echophase.com");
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

describe("Bouncer device login polled one request at a time", () => {
	it("polls pending, then verifies the ML-DSA-65 id_token and mints an OpenSpeak session JWT", async () => {
		const bouncer = fakeBouncer("k1");
		const idToken = bouncer.sign(
			idTokenClaims({
				sub: "usr_openspeak_42",
				role: "member",
				preferred_username: "parakeet",
				client_auth: "none",
			}),
		);
		const tokenForms: URLSearchParams[] = [];
		const client = openspeakClient(bouncer, {
			token: (form) => {
				tokenForms.push(form);
				return tokenForms.length === 1
					? json({ error: "authorization_pending" }, 400)
					: json({ id_token: idToken, access_token: "at_123" });
			},
		});

		expect(await client.pollDeviceLoginOnce({ deviceCode: "dev_999" })).toEqual({
			status: "pending",
			intervalSec: 5,
		});

		const approved = await client.pollDeviceLoginOnce({ deviceCode: "dev_999" });
		if (approved.status !== "approved") {
			throw new Error(`expected approved poll, got ${approved.status}`);
		}
		expect(approved.result.user.sub).toBe("usr_openspeak_42");
		// The device grant is a native-client grant: client_id is the origin, with no assertion.
		expect(Object.fromEntries(tokenForms[1] ?? [])).toEqual({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			device_code: "dev_999",
			client_id: ORIGIN,
		});

		const session = await mintBouncerSession(approved.result, "test-jwt-secret");
		expect(session.user).toEqual({
			id: "usr_openspeak_42",
			email: "parakeet",
			role: "member",
			provider: "bouncer",
		});
		const verified = await verifyJwt(session.token, "test-jwt-secret");
		expect(verified?.sub).toBe("usr_openspeak_42");
		expect(verified?.email).toBe("parakeet");
		expect(verified?.provider).toBe("bouncer");
	});

	it("rejects an approved id_token whose payload was tampered", async () => {
		const bouncer = fakeBouncer("bouncer-key-1");
		const claims = idTokenClaims({ sub: "usr_abc123", role: "member" });
		const [headerB64, , sigB64] = bouncer.sign(claims).split(".");
		const forgedPayload = base64UrlEncode(
			encoder.encode(JSON.stringify({ ...claims, sub: "usr_hacker", role: "admin" })),
		);
		const tampered = `${headerB64}.${forgedPayload}.${sigB64}`;
		const client = openspeakClient(bouncer, {
			token: () => json({ id_token: tampered, access_token: "at_1" }),
		});

		await expect(client.pollDeviceLoginOnce({ deviceCode: "dev_1" })).rejects.toThrow(
			"ID token signature verification failed",
		);
	});

	it("rejects an approved id_token without a subject", async () => {
		const bouncer = fakeBouncer("k-nosub");
		const idToken = bouncer.sign(idTokenClaims({ role: "admin" }));
		const client = openspeakClient(bouncer, {
			token: () => json({ id_token: idToken, access_token: "at_1" }),
		});

		await expect(client.pollDeviceLoginOnce({ deviceCode: "dev_1" })).rejects.toThrow(
			"ID token is missing sub claim",
		);
	});

	it("surfaces Bouncer's error_description for terminal device-code errors", async () => {
		const client = openspeakClient(null, {
			token: () =>
				json({ error: "expired_token", error_description: "The device code has expired." }, 400),
		});

		await expect(client.pollDeviceLoginOnce({ deviceCode: "dev_1" })).rejects.toThrow(
			"The device code has expired.",
		);
	});
});

describe("Bouncer web PKCE redirect flow", () => {
	it("starts at the origin's client_id, round-trips the PKCE cookie, and exchanges the code with a client assertion", async () => {
		const bouncer = fakeBouncer("web-k1");
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = bouncer.sign(
			idTokenClaims({
				sub: "usr_web_1",
				app_role: "admin",
				role: "admin",
				preferred_username: "ramon",
			}),
		);
		let tokenForm = new URLSearchParams();
		const client = openspeakClient(bouncer, {
			token: (form) => {
				tokenForm = form;
				return json({ id_token: idToken, access_token: "at_web", expires_in: 3600 });
			},
		});

		const started = await client.createAuthorizationUrl();
		const authorizeUrl = new URL(started.url);
		expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(`${ISSUER}/oauth/authorize`);
		expect(authorizeUrl.searchParams.get("client_id")).toBe(ORIGIN);
		expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/bouncer/callback`);
		expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
		expect(authorizeUrl.searchParams.has("config_id")).toBe(false);

		const cookie = await signPkceCookie(
			{ state: started.state, codeVerifier: started.codeVerifier, exp: nowSec + 600 },
			"cookie-secret",
		);
		expect(await verifyPkceCookie(cookie, "cookie-secret")).toEqual({
			state: started.state,
			codeVerifier: started.codeVerifier,
			exp: nowSec + 600,
		});
		expect(await verifyPkceCookie(`${cookie}tamper`, "cookie-secret")).toBeNull();
		expect(await verifyPkceCookie(cookie, "other-secret")).toBeNull();

		const auth = await client.exchangeCode({
			code: "auth_code_123",
			codeVerifier: started.codeVerifier,
		});
		const session = await mintBouncerSession(auth, "jwt-secret");
		expect(session.user).toEqual({
			id: "usr_web_1",
			email: "ramon",
			role: "admin",
			provider: "bouncer",
		});

		// The code exchange authenticates OpenSpeak with an assertion signed by its origin key.
		expect(tokenForm.get("grant_type")).toBe("authorization_code");
		expect(tokenForm.get("code")).toBe("auth_code_123");
		expect(tokenForm.get("code_verifier")).toBe(started.codeVerifier);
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
	});

	it("rejects an expired PKCE cookie", async () => {
		const cookie = await signPkceCookie(
			{ state: "s", codeVerifier: "v", exp: Math.floor(Date.now() / 1000) - 1 },
			"cookie-secret",
		);
		expect(await verifyPkceCookie(cookie, "cookie-secret")).toBeNull();
	});
});

describe("OpenSpeak session minting from verified Bouncer claims", () => {
	const baseClaims: BouncerIdTokenClaims = {
		iss: ISSUER,
		sub: "usr_1",
		aud: "https://openspeak.example",
		exp: 0,
		iat: 0,
		role: "member",
	};
	const mint = (extra: Record<string, unknown>) => {
		const claims = { ...baseClaims, ...extra } as BouncerIdTokenClaims;
		return mintBouncerSession({ user: claimsToUser(claims), claims }, "jwt-secret");
	};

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

	it("prefers preferred_username, then username, name, given_name, then sub as the display handle", async () => {
		const handle = async (extra: Record<string, unknown>) => (await mint(extra)).user.email;
		expect(await handle({ preferred_username: " parakeet ", username: "legacy" })).toBe("parakeet");
		expect(await handle({ username: "legacy", name: "Ramon N" })).toBe("legacy");
		expect(await handle({ name: "Ramon N", given_name: "Ramon" })).toBe("Ramon N");
		expect(await handle({ given_name: "Ramon" })).toBe("Ramon");
		expect(await handle({ preferred_username: "  " })).toBe("usr_1");
	});
});

describe("Device login start", () => {
	const startWith = async (body: Record<string, unknown>) => {
		let deviceForm = new URLSearchParams();
		const client = openspeakClient(null, {
			deviceAuthorization: (form) => {
				deviceForm = form;
				return json(body);
			},
		});
		const started = toDeviceLoginStart(await client.startDeviceLogin({ offlineAccess: false }));
		expect(Object.fromEntries(deviceForm)).toEqual({ client_id: ORIGIN, scope: "openid" });
		return started;
	};

	it("maps a complete RFC 8628 response to the app payload", async () => {
		expect(
			await startWith({
				device_code: "dev_1",
				user_code: "ABCD-EFGH",
				verification_uri: `${ISSUER}/device`,
				verification_uri_complete: `${ISSUER}/device?user_code=ABCD-EFGH&x=1`,
				expires_in: 600,
				interval: 2,
			}),
		).toEqual({
			deviceCode: "dev_1",
			userCode: "ABCD-EFGH",
			verificationUri: `${ISSUER}/device`,
			verificationUriComplete: `${ISSUER}/device?user_code=ABCD-EFGH&x=1`,
			expiresIn: 600,
			interval: 2,
		});
	});

	it("defaults the optional verification_uri_complete and interval", async () => {
		expect(
			await startWith({
				device_code: "dev_1",
				user_code: "ABCD-EFGH",
				verification_uri: `${ISSUER}/device`,
				expires_in: 600,
			}),
		).toEqual({
			deviceCode: "dev_1",
			userCode: "ABCD-EFGH",
			verificationUri: `${ISSUER}/device`,
			verificationUriComplete: `${ISSUER}/device?user_code=ABCD-EFGH`,
			expiresIn: 600,
			interval: 5,
		});
	});

	it("rejects a response missing required fields", async () => {
		await expect(startWith({ device_code: "dev_1" })).rejects.toThrow(
			"Device authorization response is missing device_code, user_code, verification_uri, or expires_in",
		);
	});
});
