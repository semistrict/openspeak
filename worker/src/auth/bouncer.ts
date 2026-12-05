/**
 * Post-Quantum (NIST FIPS 204 ML-DSA-65) OpenID Connect Device Authorization Flow
 * integration with Bouncer (`https://bouncer.semistrict.com`).
 *
 * Uses zero client secrets: OpenSpeak identifies itself to Bouncer by its Worker
 * origin URL, registers its policy via `/oauth/config`, starts RFC 8628 Device
 * Authorization, cryptographically verifies the returned `ML-DSA-65` `id_token`
 * against Bouncer's `/.well-known/jwks.json`, and mints an OpenSpeak session JWT.
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomUrlToken, signJwt } from "./crypto.ts";

export const DEFAULT_BOUNCER_ISSUER = "https://bouncer.semistrict.com";
const ML_DSA_65_ALG = "ML-DSA-65";
const ML_DSA_65_PUBLIC_KEY_LEN = 1952;
const ML_DSA_65_SIGNATURE_LEN = 3309;
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface BouncerConfig {
	issuer: string;
	origin: string;
	waitlist: boolean;
	admins: string[];
	requestUsername?: boolean;
	fetchFn?: typeof fetch;
}

export interface BouncerPublicJwk {
	kty: string;
	alg?: string;
	kid?: string;
	pub?: string;
	use?: string;
}

export interface BouncerJwksDocument {
	keys: BouncerPublicJwk[];
}

export interface BouncerIdTokenClaims {
	iss: string;
	sub: string;
	aud: string | string[];
	exp: number;
	iat?: number;
	config_id?: string;
	role?: string;
	roles?: string[];
	preferred_username?: string;
	username?: string;
	name?: string;
	given_name?: string;
}

export interface BouncerDeviceStartResponse {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	verificationUriComplete: string;
	expiresIn: number;
	interval: number;
	configId: string;
}

export type BouncerDevicePollResult =
	| { status: "pending"; interval: number }
	| {
			status: "approved";
			token: string;
			user: {
				id: string;
				email: string;
				role: "admin" | "member";
				provider: "bouncer";
			};
	  };

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) {
		binary += String.fromCharCode(b);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Uint8Array {
	const padded =
		input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	const binary = atob(padded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

function decodeBase64UrlJson<T>(segment: string): T {
	return JSON.parse(decoder.decode(base64UrlDecode(segment))) as T;
}

function normalizeIssuer(issuer: string | undefined): string {
	return (issuer?.trim() || DEFAULT_BOUNCER_ISSUER).replace(/\/+$/, "");
}

function getBoundFetch(fetchFn?: typeof fetch): typeof fetch {
	return fetchFn ? fetchFn : (input, init) => globalThis.fetch(input, init);
}

const jwksCacheByIssuer = new Map<string, { doc: BouncerJwksDocument; fetchedAt: number }>();

async function fetchJwks(
	issuer: string,
	fetchImpl: typeof fetch,
	forceRefresh = false,
): Promise<BouncerJwksDocument> {
	const now = Date.now();
	const cached = jwksCacheByIssuer.get(issuer);
	if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
		return cached.doc;
	}
	const res = await fetchImpl(`${issuer}/.well-known/jwks.json`, {
		headers: { Accept: "application/json" },
	});
	if (!res.ok) {
		throw new Error(`Failed to fetch Bouncer JWKS (${res.status}).`);
	}
	const doc = (await res.json()) as BouncerJwksDocument;
	if (!doc || !Array.isArray(doc.keys)) {
		throw new Error("Malformed Bouncer JWKS document.");
	}
	jwksCacheByIssuer.set(issuer, { doc, fetchedAt: now });
	return doc;
}

export function verifyBouncerIdTokenWithJwks(
	idToken: string,
	jwks: BouncerJwksDocument,
	options: {
		issuer: string;
		audience: string;
		expectedConfigId?: string;
		clockSkewSec?: number;
		nowSec?: number;
	},
): BouncerIdTokenClaims {
	const parts = idToken.split(".");
	if (parts.length !== 3) {
		throw new Error("Malformed Bouncer ID token: expected 3 JWT segments.");
	}
	const [headerB64, payloadB64, sigB64] = parts;
	if (!headerB64 || !payloadB64 || !sigB64) {
		throw new Error("Malformed Bouncer ID token segments.");
	}

	let header: { alg?: string; kid?: string };
	let payload: BouncerIdTokenClaims;
	try {
		header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
		payload = decodeBase64UrlJson<BouncerIdTokenClaims>(payloadB64);
	} catch {
		throw new Error("Malformed Bouncer ID token encoding.");
	}

	if (header.alg !== ML_DSA_65_ALG) {
		throw new Error(`Unsupported Bouncer JWT algorithm: ${header.alg ?? "none"}`);
	}

	const jwk = header.kid
		? jwks.keys.find((k) => k.kid === header.kid)
		: jwks.keys[0];
	if (!jwk) {
		const err = new Error(`Signing key "${header.kid ?? ""}" not found in Bouncer JWKS.`);
		(err as Error & { code?: string }).code = "unknown_kid";
		throw err;
	}
	if (jwk.kty !== "AKP" || jwk.alg !== ML_DSA_65_ALG || typeof jwk.pub !== "string" || !jwk.pub) {
		throw new Error(`Unsupported Bouncer JWK type (expected AKP/${ML_DSA_65_ALG}).`);
	}

	const pubBytes = base64UrlDecode(jwk.pub);
	const sigBytes = base64UrlDecode(sigB64);
	if (
		pubBytes.length !== ML_DSA_65_PUBLIC_KEY_LEN ||
		sigBytes.length !== ML_DSA_65_SIGNATURE_LEN
	) {
		throw new Error("Invalid ML-DSA-65 public key or signature length.");
	}

	const valid = ml_dsa65.verify(
		sigBytes,
		encoder.encode(`${headerB64}.${payloadB64}`),
		pubBytes,
	);
	if (!valid) {
		throw new Error("Bouncer ID token ML-DSA-65 signature verification failed.");
	}

	const expectedIssuer = normalizeIssuer(options.issuer);
	if (payload.iss !== expectedIssuer) {
		throw new Error(`Bouncer ID token issuer mismatch: got "${payload.iss}".`);
	}

	const audMatch = Array.isArray(payload.aud)
		? payload.aud.includes(options.audience)
		: payload.aud === options.audience;
	if (!audMatch) {
		throw new Error(`Bouncer ID token audience mismatch: expected "${options.audience}".`);
	}

	if (options.expectedConfigId && payload.config_id !== options.expectedConfigId) {
		throw new Error("Bouncer ID token config_id mismatch.");
	}

	const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
	const skew = options.clockSkewSec ?? 60;
	if (typeof payload.exp !== "number" || payload.exp + skew < nowSec) {
		throw new Error("Bouncer ID token has expired.");
	}
	if (typeof payload.iat === "number" && payload.iat - skew > nowSec) {
		throw new Error("Bouncer ID token issued in the future.");
	}
	if (!payload.sub || typeof payload.sub !== "string") {
		throw new Error("Bouncer ID token missing subject.");
	}

	return payload;
}

export async function registerBouncerConfig(config: BouncerConfig): Promise<string> {
	const issuer = normalizeIssuer(config.issuer);
	const fetchImpl = getBoundFetch(config.fetchFn);

	const payload: Record<string, unknown> = {
		origin: config.origin,
		waitlist: config.waitlist,
	};
	if (config.admins.length > 0) {
		payload.admins = config.admins;
	}
	if (config.requestUsername) {
		payload.request_username = true;
	}

	const res = await fetchImpl(`${issuer}/oauth/config`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify(payload),
	});
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok || typeof data.config_id !== "string" || !data.config_id) {
		const msg =
			typeof data.error_description === "string"
				? data.error_description
				: typeof data.error === "string"
					? data.error
					: `Failed to register Bouncer config (${res.status}).`;
		throw new Error(msg);
	}
	return data.config_id;
}

export async function startBouncerDeviceFlow(
	config: BouncerConfig,
): Promise<BouncerDeviceStartResponse> {
	const issuer = normalizeIssuer(config.issuer);
	const fetchImpl = getBoundFetch(config.fetchFn);
	const configId = await registerBouncerConfig(config);

	const body = new URLSearchParams();
	body.set("client_id", config.origin);
	body.set("scope", "openid offline_access");
	body.set("config_id", configId);

	const res = await fetchImpl(`${issuer}/oauth/device_authorization`, {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Accept: "application/json",
		},
		body: body.toString(),
	});
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok || typeof data.device_code !== "string" || typeof data.user_code !== "string") {
		const msg =
			typeof data.error_description === "string"
				? data.error_description
				: typeof data.error === "string"
					? data.error
					: `Bouncer device authorization failed (${res.status}).`;
		throw new Error(msg);
	}

	const verificationUri =
		typeof data.verification_uri === "string" && data.verification_uri
			? data.verification_uri
			: `${issuer}/device`;
	const verificationUriComplete =
		typeof data.verification_uri_complete === "string" && data.verification_uri_complete
			? data.verification_uri_complete
			: `${verificationUri}?user_code=${encodeURIComponent(data.user_code)}`;

	return {
		deviceCode: data.device_code,
		userCode: data.user_code,
		verificationUri,
		verificationUriComplete,
		expiresIn: typeof data.expires_in === "number" ? data.expires_in : 600,
		interval: typeof data.interval === "number" ? data.interval : 3,
		configId,
	};
}

export async function pollBouncerDeviceFlow(params: {
	config: BouncerConfig;
	deviceCode: string;
	configId?: string;
	jwtSecret: string;
}): Promise<BouncerDevicePollResult> {
	const issuer = normalizeIssuer(params.config.issuer);
	const fetchImpl = getBoundFetch(params.config.fetchFn);

	const body = new URLSearchParams();
	body.set("grant_type", "urn:ietf:params:oauth:grant-type:device_code");
	body.set("device_code", params.deviceCode);
	body.set("client_id", params.config.origin);

	const res = await fetchImpl(`${issuer}/oauth/token`, {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Accept: "application/json",
		},
		body: body.toString(),
	});

	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		const errCode = typeof data.error === "string" ? data.error : "";
		if (errCode === "authorization_pending") {
			return { status: "pending", interval: 3 };
		}
		if (errCode === "slow_down") {
			return { status: "pending", interval: 5 };
		}
		const msg =
			typeof data.error_description === "string"
				? data.error_description
				: errCode || `Bouncer token exchange failed (${res.status}).`;
		throw new Error(msg);
	}

	const idToken = typeof data.id_token === "string" ? data.id_token : "";
	if (!idToken) {
		throw new Error("Bouncer token response did not include an id_token.");
	}

	const verifyWithJwks = async (forceRefresh: boolean): Promise<BouncerIdTokenClaims> => {
		const jwks = await fetchJwks(issuer, fetchImpl, forceRefresh);
		return verifyBouncerIdTokenWithJwks(idToken, jwks, {
			issuer,
			audience: params.config.origin,
			expectedConfigId: params.configId,
		});
	};

	let claims: BouncerIdTokenClaims;
	try {
		claims = await verifyWithJwks(false);
	} catch (err) {
		if ((err as Error & { code?: string })?.code === "unknown_kid") {
			claims = await verifyWithJwks(true);
		} else {
			throw err;
		}
	}

	const role: "admin" | "member" =
		claims.role === "admin" || (Array.isArray(claims.roles) && claims.roles.includes("admin"))
			? "admin"
			: "member";
	const displayHandle =
		claims.preferred_username?.trim() ||
		claims.username?.trim() ||
		claims.name?.trim() ||
		claims.given_name?.trim() ||
		claims.sub;

	const sessionJwt = await signJwt(
		{
			sub: claims.sub,
			email: displayHandle,
			role,
			provider: "bouncer",
		},
		params.jwtSecret,
	);

	return {
		status: "approved",
		token: sessionJwt,
		user: {
			id: claims.sub,
			email: displayHandle,
			role,
			provider: "bouncer",
		},
	};
}

export interface BouncerWebAuthStartResult {
	authorizeUrl: string;
	state: string;
	codeVerifier: string;
	configId: string;
}

/**
 * Starts a standard OIDC Authorization Code + PKCE S256 redirect flow for the
 * web/PWA client (`https://openspeak.semistrict.com/auth/bouncer/login`).
 */
export async function startBouncerWebAuth(params: {
	config: BouncerConfig;
	redirectUri: string;
}): Promise<BouncerWebAuthStartResult> {
	const issuer = normalizeIssuer(params.config.issuer);
	const configId = await registerBouncerConfig(params.config);
	const state = randomUrlToken(24);
	const codeVerifier = randomUrlToken(48);
	const challengeDigest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", encoder.encode(codeVerifier)),
	);
	const codeChallenge = base64UrlEncode(challengeDigest);

	const authUrl = new URL(`${issuer}/oauth/authorize`);
	authUrl.searchParams.set("response_type", "code");
	authUrl.searchParams.set("client_id", params.config.origin);
	authUrl.searchParams.set("redirect_uri", params.redirectUri);
	authUrl.searchParams.set("scope", "openid offline_access");
	authUrl.searchParams.set("state", state);
	authUrl.searchParams.set("code_challenge", codeChallenge);
	authUrl.searchParams.set("code_challenge_method", "S256");
	authUrl.searchParams.set("config_id", configId);

	return {
		authorizeUrl: authUrl.toString(),
		state,
		codeVerifier,
		configId,
	};
}

/**
 * Exchanges the authorization code returned by Bouncer's `/oauth/authorize`,
 * cryptographically verifies the `ML-DSA-65` `id_token` against JWKS + `config_id`,
 * and mints a signed OpenSpeak session JWT.
 */
export async function exchangeBouncerWebCode(params: {
	config: BouncerConfig;
	code: string;
	redirectUri: string;
	codeVerifier: string;
	configId?: string;
	jwtSecret: string;
}): Promise<{
	token: string;
	user: {
		id: string;
		email: string;
		role: "admin" | "member";
		provider: "bouncer";
	};
}> {
	const issuer = normalizeIssuer(params.config.issuer);
	const fetchImpl = getBoundFetch(params.config.fetchFn);

	const body = new URLSearchParams();
	body.set("grant_type", "authorization_code");
	body.set("code", params.code);
	body.set("redirect_uri", params.redirectUri);
	body.set("client_id", params.config.origin);
	body.set("code_verifier", params.codeVerifier);

	const res = await fetchImpl(`${issuer}/oauth/token`, {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Accept: "application/json",
		},
		body: body.toString(),
	});
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		const msg =
			typeof data.error_description === "string"
				? data.error_description
				: typeof data.error === "string"
					? data.error
					: `Bouncer code exchange failed (${res.status}).`;
		throw new Error(msg);
	}

	const idToken = typeof data.id_token === "string" ? data.id_token : "";
	if (!idToken) {
		throw new Error("Bouncer token response did not include an id_token.");
	}

	const verifyWithJwks = async (forceRefresh: boolean): Promise<BouncerIdTokenClaims> => {
		const jwks = await fetchJwks(issuer, fetchImpl, forceRefresh);
		return verifyBouncerIdTokenWithJwks(idToken, jwks, {
			issuer,
			audience: params.config.origin,
			expectedConfigId: params.configId,
		});
	};

	let claims: BouncerIdTokenClaims;
	try {
		claims = await verifyWithJwks(false);
	} catch (err) {
		if ((err as Error & { code?: string })?.code === "unknown_kid") {
			claims = await verifyWithJwks(true);
		} else {
			throw err;
		}
	}

	const role: "admin" | "member" =
		claims.role === "admin" || (Array.isArray(claims.roles) && claims.roles.includes("admin"))
			? "admin"
			: "member";
	const displayHandle =
		claims.preferred_username?.trim() ||
		claims.username?.trim() ||
		claims.name?.trim() ||
		claims.given_name?.trim() ||
		claims.sub;

	const sessionJwt = await signJwt(
		{
			sub: claims.sub,
			email: displayHandle,
			role,
			provider: "bouncer",
		},
		params.jwtSecret,
	);

	return {
		token: sessionJwt,
		user: {
			id: claims.sub,
			email: displayHandle,
			role,
			provider: "bouncer",
		},
	};
}

/**
 * Signs a short-lived HMAC-SHA256 cookie payload for stateless PKCE state tracking.
 */
export async function signPkceCookie(
	payload: { state: string; codeVerifier: string; configId: string; exp: number },
	secret: string,
): Promise<string> {
	const dataB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(dataB64)));
	return `${dataB64}.${base64UrlEncode(sig)}`;
}

export async function verifyPkceCookie(
	raw: string | undefined,
	secret: string,
): Promise<{ state: string; codeVerifier: string; configId: string; exp: number } | null> {
	if (!raw) {
		return null;
	}
	const parts = raw.split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		return null;
	}
	try {
		const key = await crypto.subtle.importKey(
			"raw",
			encoder.encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["verify"],
		);
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			base64UrlDecode(parts[1]),
			encoder.encode(parts[0]),
		);
		if (!valid) {
			return null;
		}
		const parsed = decodeBase64UrlJson<{
			state?: string;
			codeVerifier?: string;
			configId?: string;
			exp?: number;
		}>(parts[0]);
		if (
			!parsed.state ||
			!parsed.codeVerifier ||
			!parsed.configId ||
			typeof parsed.exp !== "number" ||
			parsed.exp < Math.floor(Date.now() / 1000)
		) {
			return null;
		}
		return {
			state: parsed.state,
			codeVerifier: parsed.codeVerifier,
			configId: parsed.configId,
			exp: parsed.exp,
		};
	} catch {
		return null;
	}
}
