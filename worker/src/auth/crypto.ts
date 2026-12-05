const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface AuthJwtClaims {
	sub: string;
	email: string;
	role: "admin" | "member";
	provider?: "bouncer" | "magic-link";
	iat: number;
	exp: number;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array {
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	const binary = atob(padded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export function randomUrlToken(byteLength = 32): string {
	const bytes = new Uint8Array(byteLength);
	crypto.getRandomValues(bytes);
	return toBase64Url(bytes);
}

export function randomSixDigitCode(): string {
	const bytes = new Uint32Array(1);
	crypto.getRandomValues(bytes);
	const value = (bytes[0] ?? 0) % 1_000_000;
	return String(value).padStart(6, "0");
}

export function constantTimeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < a.length; i += 1) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

export async function signJwt(
	payload: Omit<AuthJwtClaims, "iat" | "exp">,
	secret: string,
	ttlSeconds = 30 * 24 * 60 * 60,
): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const claims: AuthJwtClaims = {
		...payload,
		iat: now,
		exp: now + ttlSeconds,
	};
	const headerB64 = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
	const signingInput = `${headerB64}.${payloadB64}`;
	const key = await importHmacKey(secret);
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput)));
	return `${signingInput}.${toBase64Url(sig)}`;
}

export async function verifyJwt(token: string, secret: string): Promise<AuthJwtClaims | null> {
	const parts = token.split(".");
	if (parts.length !== 3) {
		return null;
	}
	const [headerB64, payloadB64, sigB64] = parts;
	if (!headerB64 || !payloadB64 || !sigB64) {
		return null;
	}
	try {
		const header = JSON.parse(decoder.decode(fromBase64Url(headerB64))) as {
			alg?: string;
			typ?: string;
		};
		if (header.alg !== "HS256") {
			return null;
		}
		const key = await importHmacKey(secret);
		const sigBytes = fromBase64Url(sigB64);
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			sigBytes,
			encoder.encode(`${headerB64}.${payloadB64}`),
		);
		if (!valid) {
			return null;
		}
		const claims = JSON.parse(decoder.decode(fromBase64Url(payloadB64))) as AuthJwtClaims;
		const now = Math.floor(Date.now() / 1000);
		if (!claims.sub || !claims.email || typeof claims.exp !== "number" || claims.exp <= now) {
			return null;
		}
		if (claims.role !== "admin" && claims.role !== "member") {
			return null;
		}
		return claims;
	} catch {
		return null;
	}
}

export function normalizeEmail(raw: string): string {
	return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
