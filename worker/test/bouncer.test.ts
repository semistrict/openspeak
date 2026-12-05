import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
	exchangeBouncerWebCode,
	pollBouncerDeviceFlow,
	signPkceCookie,
	startBouncerDeviceFlow,
	startBouncerWebAuth,
	verifyBouncerIdTokenWithJwks,
	verifyPkceCookie,
	type BouncerJwksDocument,
} from "../src/auth/bouncer.ts";
import { verifyJwt } from "../src/auth/crypto.ts";

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
	let bin = "";
	for (const b of bytes) {
		bin += String.fromCharCode(b);
	}
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function makeSignedMlDsaIdToken(
	payload: Record<string, unknown>,
	secretKey: Uint8Array,
	kid = "test-kid-1",
): string {
	const headerB64 = toBase64Url(encoder.encode(JSON.stringify({ alg: "ML-DSA-65", typ: "JWT", kid })));
	const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const sig = ml_dsa65.sign(encoder.encode(`${headerB64}.${payloadB64}`), secretKey);
	return `${headerB64}.${payloadB64}.${toBase64Url(sig)}`;
}

describe("Bouncer Post-Quantum ML-DSA-65 device login", () => {
	it("verifies valid ML-DSA-65 id_token and rejects tampered signatures", () => {
		const { publicKey, secretKey } = ml_dsa65.keygen();
		const jwks: BouncerJwksDocument = {
			keys: [
				{
					kty: "AKP",
					alg: "ML-DSA-65",
					kid: "bouncer-key-1",
					pub: toBase64Url(publicKey),
					use: "sig",
				},
			],
		};

		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = makeSignedMlDsaIdToken(
			{
				iss: "https://bouncer.semistrict.com",
				sub: "usr_abc123",
				aud: "https://openspeak.example",
				config_id: "cfg_123",
				role: "admin",
				preferred_username: "ramon",
				iat: nowSec,
				exp: nowSec + 3600,
			},
			secretKey,
			"bouncer-key-1",
		);

		const claims = verifyBouncerIdTokenWithJwks(idToken, jwks, {
			issuer: "https://bouncer.semistrict.com",
			audience: "https://openspeak.example",
			expectedConfigId: "cfg_123",
			nowSec,
		});
		expect(claims.sub).toBe("usr_abc123");
		expect(claims.role).toBe("admin");
		expect(claims.preferred_username).toBe("ramon");

		// Tampering payload must fail ML-DSA-65 verification
		const parts = idToken.split(".");
		const tamperedPayload = toBase64Url(
			encoder.encode(
				JSON.stringify({
					iss: "https://bouncer.semistrict.com",
					sub: "usr_hacker",
					aud: "https://openspeak.example",
					config_id: "cfg_123",
					role: "admin",
					iat: nowSec,
					exp: nowSec + 3600,
				}),
			),
		);
		const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
		expect(() =>
			verifyBouncerIdTokenWithJwks(tampered, jwks, {
				issuer: "https://bouncer.semistrict.com",
				audience: "https://openspeak.example",
				expectedConfigId: "cfg_123",
				nowSec,
			}),
		).toThrow(/signature verification failed/i);
	});

	it("runs device start, pending poll, and approved poll to mint an OpenSpeak session JWT", async () => {
		const { publicKey, secretKey } = ml_dsa65.keygen();
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = makeSignedMlDsaIdToken(
			{
				iss: "https://bouncer.test",
				sub: "usr_openspeak_42",
				aud: "https://openspeak-server.test",
				config_id: "cfg_os_1",
				role: "member",
				preferred_username: "parakeet",
				iat: nowSec,
				exp: nowSec + 3600,
			},
			secretKey,
			"k1",
		);

		let tokenPolls = 0;
		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "https://bouncer.test/oauth/config") {
				return new Response(JSON.stringify({ config_id: "cfg_os_1" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "https://bouncer.test/oauth/device_authorization") {
				return new Response(
					JSON.stringify({
						device_code: "dev_999",
						user_code: "ABCD-EFGH",
						verification_uri: "https://bouncer.test/device",
						verification_uri_complete: "https://bouncer.test/device?user_code=ABCD-EFGH",
						expires_in: 600,
						interval: 2,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "https://bouncer.test/oauth/token") {
				tokenPolls += 1;
				if (tokenPolls === 1) {
					return new Response(JSON.stringify({ error: "authorization_pending" }), {
						status: 400,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ id_token: idToken, access_token: "at_123" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "https://bouncer.test/.well-known/jwks.json") {
				return new Response(
					JSON.stringify({
						keys: [
							{
								kty: "AKP",
								alg: "ML-DSA-65",
								kid: "k1",
								pub: toBase64Url(publicKey),
								use: "sig",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not found", { status: 404 });
		};

		const config = {
			issuer: "https://bouncer.test",
			origin: "https://openspeak-server.test",
			waitlist: false,
			admins: [],
			requestUsername: true,
			fetchFn: mockFetch,
		};

		const started = await startBouncerDeviceFlow(config);
		expect(started.userCode).toBe("ABCD-EFGH");
		expect(started.deviceCode).toBe("dev_999");
		expect(started.configId).toBe("cfg_os_1");

		const pending = await pollBouncerDeviceFlow({
			config,
			deviceCode: started.deviceCode,
			configId: started.configId,
			jwtSecret: "test-jwt-secret",
		});
		expect(pending.status).toBe("pending");

		const approved = await pollBouncerDeviceFlow({
			config,
			deviceCode: started.deviceCode,
			configId: started.configId,
			jwtSecret: "test-jwt-secret",
		});
		expect(approved.status).toBe("approved");
		if (approved.status === "approved") {
			expect(approved.user.id).toBe("usr_openspeak_42");
			expect(approved.user.email).toBe("parakeet");
			expect(approved.user.provider).toBe("bouncer");
			const verified = await verifyJwt(approved.token, "test-jwt-secret");
			expect(verified?.sub).toBe("usr_openspeak_42");
			expect(verified?.provider).toBe("bouncer");
		}
	});

	it("runs web PKCE OAuth redirect flow with waitlist enabled and signed PKCE cookie", async () => {
		const { publicKey, secretKey } = ml_dsa65.keygen();
		const nowSec = Math.floor(Date.now() / 1000);
		const idToken = makeSignedMlDsaIdToken(
			{
				iss: "https://bouncer.test",
				sub: "usr_web_1",
				aud: "https://openspeak.semistrict.com",
				config_id: "cfg_waitlist_1",
				role: "admin",
				preferred_username: "ramon",
				iat: nowSec,
				exp: nowSec + 3600,
			},
			secretKey,
			"web-k1",
		);

		let registeredWaitlist = false;
		const mockFetch: typeof fetch = async (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "https://bouncer.test/oauth/config") {
				const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
					waitlist?: boolean;
					admins?: string[];
				};
				registeredWaitlist = Boolean(body.waitlist);
				expect(body.admins).toEqual(["ramon@echophase.com"]);
				return new Response(JSON.stringify({ config_id: "cfg_waitlist_1" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "https://bouncer.test/oauth/token") {
				return new Response(JSON.stringify({ id_token: idToken }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "https://bouncer.test/.well-known/jwks.json") {
				return new Response(
					JSON.stringify({
						keys: [
							{
								kty: "AKP",
								alg: "ML-DSA-65",
								kid: "web-k1",
								pub: toBase64Url(publicKey),
								use: "sig",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not found", { status: 404 });
		};

		const config = {
			issuer: "https://bouncer.test",
			origin: "https://openspeak.semistrict.com",
			waitlist: true,
			admins: ["ramon@echophase.com"],
			requestUsername: true,
			fetchFn: mockFetch,
		};

		const started = await startBouncerWebAuth({
			config,
			redirectUri: "https://openspeak.semistrict.com/auth/bouncer/callback",
		});
		expect(registeredWaitlist).toBe(true);
		expect(started.authorizeUrl).toContain("https://bouncer.test/oauth/authorize?");
		expect(started.authorizeUrl).toContain("code_challenge_method=S256");
		expect(started.authorizeUrl).toContain("config_id=cfg_waitlist_1");

		const cookie = await signPkceCookie(
			{
				state: started.state,
				codeVerifier: started.codeVerifier,
				configId: started.configId,
				exp: nowSec + 600,
			},
			"cookie-secret",
		);
		const parsedCookie = await verifyPkceCookie(cookie, "cookie-secret");
		expect(parsedCookie?.state).toBe(started.state);
		expect(await verifyPkceCookie(`${cookie}tamper`, "cookie-secret")).toBeNull();

		const exchanged = await exchangeBouncerWebCode({
			config,
			code: "auth_code_123",
			redirectUri: "https://openspeak.semistrict.com/auth/bouncer/callback",
			codeVerifier: started.codeVerifier,
			configId: started.configId,
			jwtSecret: "jwt-secret",
		});
		expect(exchanged.user.id).toBe("usr_web_1");
		expect(exchanged.user.role).toBe("admin");
		expect(exchanged.user.provider).toBe("bouncer");
	});
});
