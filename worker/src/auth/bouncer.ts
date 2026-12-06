/**
 * OpenSpeak glue on top of `@bouncer/client` for Bouncer (`https://bouncer.semistrict.com`).
 *
 * The SDK's web layer (`handleRequest` / `getSession`) owns every Bouncer route:
 * `/.well-known/bouncer.json` (OpenSpeak's ML-DSA-65 origin key plus its policy sealed to
 * Bouncer), web sign-in under `/auth/bouncer/*` (PKCE, client assertion, sealed session cookie),
 * and device login for the native apps (`/auth/bouncer/device/*`, token mode). This module holds
 * only what is specific to OpenSpeak:
 *
 * - OpenSpeak's client config and policy;
 * - trading a Bouncer session for an OpenSpeak session JWT, which every client (web, native,
 *   Cap'n Web RPC) sends as its bearer token, the same as a magic-link sign-in.
 */

import {
	BouncerClient,
	DEFAULT_BOUNCER_ISSUER,
	WELL_KNOWN_BOUNCER_PATH,
	type BouncerClientConfig,
	type BouncerUser,
} from "@bouncer/client";
import { signJwt } from "./crypto.ts";

/** Where the SDK serves sign-in, sign-out, and device login. */
const BOUNCER_BASE_PATH = "/auth/bouncer";

/**
 * Where a Bouncer session becomes an OpenSpeak session: browsers land here after signing in
 * (`GET`, session cookie) and native apps call it after device login (`POST`, bearer session).
 */
export const OPENSPEAK_SESSION_PATH = "/auth/bouncer-session";

/** The Worker bindings OpenSpeak's Bouncer integration is built from. */
export interface BouncerEnv {
	BOUNCER_ISSUER?: string;
	BOUNCER_WAITLIST?: string;
	/** The origin's ML-DSA-65 seed (`bqs_...`). */
	BOUNCER_ORIGIN_SEED: string;
	/** Admin emails, separated by commas, semicolons, or whitespace. */
	ALLOWED_EMAILS?: string;
	JWT_SECRET?: string;
}

export function bouncerIssuer(env: Pick<BouncerEnv, "BOUNCER_ISSUER">): string {
	return env.BOUNCER_ISSUER || DEFAULT_BOUNCER_ISSUER;
}

export function isBouncerWaitlistEnabled(env: Pick<BouncerEnv, "BOUNCER_WAITLIST">): boolean {
	return env.BOUNCER_WAITLIST === "true";
}

/**
 * OpenSpeak's Bouncer client for `origin`, which is also its OAuth `client_id`.
 *
 * `nativeClients` and `deviceLogin` are on because OpenSpeak's native apps sign in with the
 * device flow through the Worker. `offlineAccess` is off: a Bouncer session only lives long
 * enough to mint OpenSpeak's own session JWT, so no refresh token is ever issued.
 *
 * CORS is OpenSpeak's API-wide policy (`*`, bearer tokens only), applied by the caller rather
 * than `web.corsOrigins`: the packaged Electron renderer's origin is `null`.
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
		redirectUri: `${origin}${BOUNCER_BASE_PATH}/callback`,
		name: "OpenSpeak",
		waitlist: isBouncerWaitlistEnabled(env),
		admins: (env.ALLOWED_EMAILS || "")
			.split(/[\s,;]+/)
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean),
		requestUsername: true,
		nativeClients: true,
		web: {
			basePath: BOUNCER_BASE_PATH,
			deviceLogin: true,
			offlineAccess: false,
			afterLoginPath: OPENSPEAK_SESSION_PATH,
		},
		...overrides,
	});
}

/**
 * Serves every Bouncer route plus {@link OPENSPEAK_SESSION_PATH}; `null` for any other path.
 */
export async function handleBouncerRequest(
	request: Request,
	env: BouncerEnv,
	overrides: Pick<BouncerClientConfig, "fetch" | "cache"> = {},
): Promise<Response | null> {
	const url = new URL(request.url);
	if (url.pathname !== WELL_KNOWN_BOUNCER_PATH && !url.pathname.startsWith(BOUNCER_BASE_PATH)) {
		return null;
	}
	const bouncer = createBouncerClient(env, url.origin, overrides);
	if (url.pathname === OPENSPEAK_SESSION_PATH) {
		return openSpeakSessionResponse(request, bouncer, env.JWT_SECRET?.trim());
	}
	return bouncer.handleRequest(request);
}

function jsonNoStore(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** A redirect to the web app with `fragment`, which `consumeBouncerCallbackHash` reads. */
function landInWebApp(origin: string, fragment: string, setCookie: string[] = []): Response {
	const headers = new Headers({ Location: `${origin}/#${fragment}`, "Cache-Control": "no-store" });
	for (const cookie of setCookie) {
		headers.append("Set-Cookie", cookie);
	}
	return new Response(null, { status: 302, headers });
}

async function openSpeakSessionResponse(
	request: Request,
	bouncer: BouncerClient,
	jwtSecret: string | undefined,
): Promise<Response> {
	const { origin, searchParams } = new URL(request.url);
	const notConfigured = "Server auth is not configured (JWT_SECRET missing).";

	if (request.method === "GET") {
		const failure = searchParams.get("bouncer_error");
		if (failure) {
			return landInWebApp(
				origin,
				`auth_error=${encodeURIComponent(`Bouncer sign-in failed: ${failure}`)}`,
			);
		}
		if (!jwtSecret) {
			return landInWebApp(origin, `auth_error=${encodeURIComponent(notConfigured)}`);
		}
		const { user, setCookie } = await bouncer.getSession(request);
		if (!user) {
			return landInWebApp(
				origin,
				`auth_error=${encodeURIComponent("Bouncer sign-in did not complete. Please try again.")}`,
				setCookie,
			);
		}
		const session = await mintBouncerSession(user, jwtSecret);
		return landInWebApp(origin, `bouncer_token=${encodeURIComponent(session.token)}`, setCookie);
	}

	if (request.method === "POST") {
		if (!jwtSecret) {
			return jsonNoStore({ error: notConfigured }, 500);
		}
		const { user } = await bouncer.getSession(request);
		if (!user) {
			return jsonNoStore(
				{ error: "Bouncer session is missing or expired. Please sign in again." },
				401,
			);
		}
		return jsonNoStore({ ok: true, ...(await mintBouncerSession(user, jwtSecret)) });
	}

	return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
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

/** A trimmed, non-empty string, or `undefined`. */
function nonEmpty(value: string | undefined): string | undefined {
	return value?.trim() || undefined;
}

/**
 * Mints an OpenSpeak session JWT for a signed-in Bouncer user. Bouncer never shares the user's
 * email, so the per-app username (or name) stands in as the display handle.
 */
export async function mintBouncerSession(
	bouncerUser: BouncerUser,
	jwtSecret: string,
): Promise<BouncerSession> {
	const user: BouncerSession["user"] = {
		id: bouncerUser.sub,
		email:
			nonEmpty(bouncerUser.username) ??
			nonEmpty(bouncerUser.name) ??
			nonEmpty(bouncerUser.firstName) ??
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
