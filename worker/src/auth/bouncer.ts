/**
 * OpenSpeak glue on top of `@bouncer/client` for Bouncer (`https://bouncer.semistrict.com`).
 *
 * The SDK owns the Bouncer app protocol: `/.well-known/bouncer.json` (OpenSpeak's ML-DSA-65
 * origin key plus its policy sealed to Bouncer), client assertions on token requests, PKCE
 * authorization URLs, code exchange, RFC 8628 device authorization and single-step polling, and
 * ML-DSA-65 `id_token` verification against Bouncer's JWKS. This module holds only what is
 * specific to OpenSpeak:
 *
 * - OpenSpeak's client config and policy;
 * - the device-login shape OpenSpeak's apps consume;
 * - minting an OpenSpeak session JWT from a verified Bouncer sign-in;
 * - the HMAC-signed cookie that carries PKCE state across the web redirect.
 */

import {
	BouncerClient,
	DEFAULT_BOUNCER_ISSUER,
	base64UrlDecode,
	base64UrlEncode,
	decodeBase64UrlJson,
	type BouncerAuthResult,
	type BouncerClientConfig,
	type DeviceAuthorizationResponse,
} from "@bouncer/client";
import { signJwt } from "./crypto.ts";

const encoder = new TextEncoder();

/** The Worker bindings OpenSpeak's Bouncer client is built from. */
export interface BouncerEnv {
	BOUNCER_ISSUER?: string;
	BOUNCER_WAITLIST?: string;
	/** The origin's ML-DSA-65 seed (`bqs_...`). */
	BOUNCER_ORIGIN_SEED: string;
	/** Admin emails, separated by commas, semicolons, or whitespace. */
	ALLOWED_EMAILS?: string;
}

export function bouncerIssuer(env: Pick<BouncerEnv, "BOUNCER_ISSUER">): string {
	return env.BOUNCER_ISSUER || DEFAULT_BOUNCER_ISSUER;
}

export function isBouncerWaitlistEnabled(env: Pick<BouncerEnv, "BOUNCER_WAITLIST">): boolean {
	return env.BOUNCER_WAITLIST === "true";
}

/**
 * OpenSpeak's Bouncer client for `origin`, which is also its OAuth `client_id`. It holds the
 * origin key, so it serves `bouncer.json` and signs a client assertion on code exchange.
 *
 * `nativeClients` is on because the Worker runs the device flow on behalf of OpenSpeak's native
 * apps; Bouncer only allows the device grant for an origin whose policy enables native clients.
 * `fetch`/`cache` are for tests.
 */
export function createBouncerClient(
	env: BouncerEnv,
	origin: string,
	overrides: Pick<BouncerClientConfig, "fetch" | "cache"> = {},
): BouncerClient {
	return new BouncerClient({
		issuer: bouncerIssuer(env),
		origin,
		originKey: { seed: env.BOUNCER_ORIGIN_SEED },
		redirectUri: `${origin}/auth/bouncer/callback`,
		name: "OpenSpeak",
		waitlist: isBouncerWaitlistEnabled(env),
		admins: (env.ALLOWED_EMAILS || "")
			.split(/[\s,;]+/)
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean),
		requestUsername: true,
		nativeClients: true,
		...overrides,
	});
}

/** The device-login start payload OpenSpeak's apps consume (`packages/core` `doClient.ts`). */
export interface DeviceLoginStart {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	verificationUriComplete: string;
	expiresIn: number;
	interval: number;
}

export function toDeviceLoginStart(res: DeviceAuthorizationResponse): DeviceLoginStart {
	return {
		deviceCode: res.device_code,
		userCode: res.user_code,
		verificationUri: res.verification_uri,
		verificationUriComplete: res.verification_uri_complete,
		expiresIn: res.expires_in,
		interval: res.interval,
	};
}

export interface BouncerSession {
	token: string;
	user: {
		id: string;
		email: string;
		role: "admin" | "member";
		provider: "bouncer";
	};
}

/** A claim value as a trimmed, non-empty string, or `undefined`. */
function stringClaim(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Mints an OpenSpeak session JWT for a verified Bouncer sign-in. Bouncer never shares the
 * user's email, so the per-app username (or name) stands in as the display handle.
 */
export async function mintBouncerSession(
	auth: Pick<BouncerAuthResult, "user" | "claims">,
	jwtSecret: string,
): Promise<BouncerSession> {
	const { user: bouncerUser, claims } = auth;
	const user: BouncerSession["user"] = {
		id: bouncerUser.sub,
		email:
			stringClaim(bouncerUser.username) ??
			// Legacy non-standard claim, kept as a fallback for older Bouncer tokens.
			stringClaim(claims.username) ??
			stringClaim(bouncerUser.name) ??
			stringClaim(bouncerUser.firstName) ??
			bouncerUser.sub,
		role: bouncerUser.isAdmin ? "admin" : "member",
		provider: "bouncer",
	};
	const token = await signJwt(
		{ sub: user.id, email: user.email, role: user.role, provider: user.provider },
		jwtSecret,
	);
	return { token, user };
}

export interface PkceCookiePayload {
	state: string;
	codeVerifier: string;
	exp: number;
}

async function importCookieKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

/**
 * Signs a short-lived HMAC-SHA256 cookie payload for stateless PKCE state tracking.
 */
export async function signPkceCookie(payload: PkceCookiePayload, secret: string): Promise<string> {
	const dataB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
	const key = await importCookieKey(secret, "sign");
	const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(dataB64));
	return `${dataB64}.${base64UrlEncode(sig)}`;
}

export async function verifyPkceCookie(
	raw: string | undefined,
	secret: string,
): Promise<PkceCookiePayload | null> {
	if (!raw) {
		return null;
	}
	const [dataB64, sigB64, ...rest] = raw.split(".");
	if (!dataB64 || !sigB64 || rest.length > 0) {
		return null;
	}
	try {
		const key = await importCookieKey(secret, "verify");
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			base64UrlDecode(sigB64),
			encoder.encode(dataB64),
		);
		if (!valid) {
			return null;
		}
		const parsed = decodeBase64UrlJson<Partial<PkceCookiePayload>>(dataB64);
		if (
			!parsed.state ||
			!parsed.codeVerifier ||
			typeof parsed.exp !== "number" ||
			parsed.exp < Math.floor(Date.now() / 1000)
		) {
			return null;
		}
		return { state: parsed.state, codeVerifier: parsed.codeVerifier, exp: parsed.exp };
	} catch {
		return null;
	}
}
