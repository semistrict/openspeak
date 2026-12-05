import {
	BouncerClient,
	base64UrlEncode,
	claimsToUser,
	type BouncerIdTokenClaims,
} from "@bouncer/client";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
	mintBouncerSession,
	signPkceCookie,
	toDeviceLoginStart,
	verifyPkceCookie,
} from "../src/auth/bouncer.ts";
import { verifyJwt } from "../src/auth/crypto.ts";

const encoder = new TextEncoder();
const ISSUER = "https://bouncer.test";

function signIdToken(payload: Record<string, unknown>, secretKey: Uint8Array, kid: string): string {
	const headerB64 = base64UrlEncode(
		encoder.encode(JSON.stringify({ alg: "ML-DSA-65", typ: "JWT", kid })),
	);
	const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
	const sig = ml_dsa65.sign(encoder.encode(`${headerB64}.${payloadB64}`), secretKey);
	return `${headerB64}.${payloadB64}.${base64UrlEncode(sig)}`;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function requestUrl(input: RequestInfo | URL): string {
	return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

/** A fake Bouncer issuer that signs ID tokens with a fresh ML-DSA-65 key. */
function fakeBouncer(kid: string) {
	const { publicKey, secretKey } = ml_dsa65.keygen();
	const jwks = {
		keys: [{ kty: "AKP", alg: "ML-DSA-65", kid, pub: base64UrlEncode(publicKey), use: "sig" }],
	};
	return {
		sign: (payload: Record<string, unknown>) => signIdToken(payload, secretKey, kid),
		jwksResponse: () => json(jwks),
	};
}

/** A client whose fake Bouncer approves a device poll with `idToken` (config `cfg_1`). */
function clientApproving(bouncer: ReturnType<typeof fakeBouncer>, idToken: string): BouncerClient {
	const mockFetch: typeof fetch = async (input) => {
		switch (requestUrl(input)) {
			case `${ISSUER}/oauth/config`:
				return json({ config_id: "cfg_1" });
			case `${ISSUER}/oauth/token`:
				return json({ id_token: idToken, access_token: "at_1", expires_in: 3600, scope: "openid" });
			case `${ISSUER}/.well-known/jwks.json`:
				return bouncer.jwksResponse();
			default:
				return new Response("Not found", { status: 404 });
		}
	};
	return new BouncerClient({
		issuer: ISSUER,
		origin: "https://openspeak.example",
		fetch: mockFetch,
	});
}

describe("Bouncer device login polled one request at a time", () => {
	it("polls pending, then verifies the ML-DSA-65 id_token and mints an OpenSpeak session JWT", async () => {
		const bouncer = fakeBouncer("k1");
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = bouncer.sign({
			iss: ISSUER,
			sub: "usr_openspeak_42",
			aud: "https://openspeak-server.test",
			config_id: "cfg_os_1",
			role: "member",
			preferred_username: "parakeet",
			iat: nowSec,
			exp: nowSec + 3600,
		});

		let tokenPolls = 0;
		const mockFetch: typeof fetch = async (input) => {
			switch (requestUrl(input)) {
				case `${ISSUER}/oauth/config`:
					return json({ config_id: "cfg_os_1" });
				case `${ISSUER}/oauth/token`:
					tokenPolls += 1;
					return tokenPolls === 1
						? json({ error: "authorization_pending" }, 400)
						: json({ id_token: idToken, access_token: "at_123" });
				case `${ISSUER}/.well-known/jwks.json`:
					return bouncer.jwksResponse();
				default:
					return new Response("Not found", { status: 404 });
			}
		};
		const client = new BouncerClient({
			issuer: ISSUER,
			origin: "https://openspeak-server.test",
			requestUsername: true,
			fetch: mockFetch,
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
		const nowSec = Math.floor(Date.now() / 1000);
		const claims = {
			iss: ISSUER,
			sub: "usr_abc123",
			aud: "https://openspeak.example",
			config_id: "cfg_1",
			role: "member",
			iat: nowSec,
			exp: nowSec + 3600,
		};
		const [headerB64, , sigB64] = bouncer.sign(claims).split(".");
		const forgedPayload = base64UrlEncode(
			encoder.encode(JSON.stringify({ ...claims, sub: "usr_hacker", role: "admin" })),
		);
		const tampered = `${headerB64}.${forgedPayload}.${sigB64}`;

		await expect(
			clientApproving(bouncer, tampered).pollDeviceLoginOnce({ deviceCode: "dev_1" }),
		).rejects.toThrow("ID token signature verification failed");
	});

	it("rejects an approved id_token without a subject", async () => {
		const bouncer = fakeBouncer("k-nosub");
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = bouncer.sign({
			iss: ISSUER,
			aud: "https://openspeak.example",
			config_id: "cfg_1",
			role: "admin",
			iat: nowSec,
			exp: nowSec + 3600,
		});

		await expect(
			clientApproving(bouncer, idToken).pollDeviceLoginOnce({ deviceCode: "dev_1" }),
		).rejects.toThrow("ID token is missing sub claim");
	});

	it("surfaces Bouncer's error_description for terminal device-code errors", async () => {
		const mockFetch: typeof fetch = async () =>
			json({ error: "expired_token", error_description: "The device code has expired." }, 400);
		const client = new BouncerClient({
			issuer: ISSUER,
			origin: "https://openspeak.example",
			fetch: mockFetch,
		});

		await expect(client.pollDeviceLoginOnce({ deviceCode: "dev_1" })).rejects.toThrow(
			"The device code has expired.",
		);
	});
});

describe("Bouncer web PKCE redirect flow", () => {
	it("registers the waitlist policy, round-trips the signed PKCE cookie, and mints an admin session", async () => {
		const bouncer = fakeBouncer("web-k1");
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = bouncer.sign({
			iss: ISSUER,
			sub: "usr_web_1",
			aud: "https://openspeak.semistrict.com",
			config_id: "cfg_waitlist_1",
			role: "admin",
			preferred_username: "ramon",
			iat: nowSec,
			exp: nowSec + 3600,
		});

		let registeredPolicy: { waitlist?: boolean; admins?: string[]; request_username?: boolean } =
			{};
		const mockFetch: typeof fetch = async (input, init) => {
			switch (requestUrl(input)) {
				case `${ISSUER}/oauth/config`:
					registeredPolicy = JSON.parse(String(init?.body));
					return json({ config_id: "cfg_waitlist_1" });
				case `${ISSUER}/oauth/token`:
					return json({
						id_token: idToken,
						access_token: "at_web",
						expires_in: 3600,
						scope: "openid",
					});
				case `${ISSUER}/.well-known/jwks.json`:
					return bouncer.jwksResponse();
				default:
					return new Response("Not found", { status: 404 });
			}
		};
		const client = new BouncerClient({
			issuer: ISSUER,
			origin: "https://openspeak.semistrict.com",
			redirectUri: "https://openspeak.semistrict.com/auth/bouncer/callback",
			waitlist: true,
			admins: ["ramon@echophase.com"],
			requestUsername: true,
			fetch: mockFetch,
		});

		const started = await client.createAuthorizationUrl();
		expect(registeredPolicy).toEqual({
			origin: "https://openspeak.semistrict.com",
			waitlist: true,
			admins: ["ramon@echophase.com"],
			request_username: true,
		});
		expect(started.url).toContain(`${ISSUER}/oauth/authorize?`);
		expect(started.url).toContain("code_challenge_method=S256");
		expect(started.url).toContain("config_id=cfg_waitlist_1");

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

	it("grants admin only for an exact admin role, never a substring of a string roles claim", async () => {
		expect((await mint({ roles: "superadmin" })).user.role).toBe("member");
		expect((await mint({ roles: ["editor", "admin"] })).user.role).toBe("admin");
		expect((await mint({ role: "admin" })).user.role).toBe("admin");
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
		const mockFetch: typeof fetch = async (input) => {
			switch (requestUrl(input)) {
				case `${ISSUER}/oauth/config`:
					return json({ config_id: "cfg_1" });
				case `${ISSUER}/oauth/device_authorization`:
					return json(body);
				default:
					return new Response("Not found", { status: 404 });
			}
		};
		const client = new BouncerClient({
			issuer: ISSUER,
			origin: "https://openspeak.example",
			fetch: mockFetch,
		});
		return toDeviceLoginStart(await client.startDeviceLogin({ offlineAccess: false }));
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
