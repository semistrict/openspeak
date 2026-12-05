import {
	base64UrlDecode,
	base64UrlEncode,
	type BouncerPolicy,
	type BouncerWellKnownDocument,
} from "@bouncer/client";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const encoder = new TextEncoder();

export function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

export function requestUrl(input: RequestInfo | URL): string {
	return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

/** Decodes the JSON payload of a compact JWS without verifying it. */
export function decodeJwtPart(jwt: string, index: 0 | 1): Record<string, unknown> {
	const part = jwt.split(".")[index];
	return JSON.parse(new TextDecoder().decode(base64UrlDecode(part ?? "")));
}

/**
 * A fake Bouncer issuer: signs ID tokens with a fresh ML-DSA-65 key and publishes a fresh
 * ML-KEM-768 policy encryption key, both in its JWKS.
 */
export function fakeBouncer(kid: string) {
	const signing = ml_dsa65.keygen();
	const encryption = ml_kem768.keygen();
	const jwks = {
		keys: [
			{ kty: "AKP", alg: "ML-DSA-65", kid, pub: base64UrlEncode(signing.publicKey), use: "sig" },
			{
				kty: "AKP",
				alg: "ML-KEM-768",
				kid: `kem_${kid}`,
				pub: base64UrlEncode(encryption.publicKey),
				use: "enc",
			},
		],
	};

	return {
		sign(payload: Record<string, unknown>): string {
			const headerB64 = base64UrlEncode(
				encoder.encode(JSON.stringify({ alg: "ML-DSA-65", typ: "JWT", kid })),
			);
			const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
			const sig = ml_dsa65.sign(encoder.encode(`${headerB64}.${payloadB64}`), signing.secretKey);
			return `${headerB64}.${payloadB64}.${base64UrlEncode(sig)}`;
		},
		jwksResponse: () => json(jwks),
		encryptionKid: `kem_${kid}`,

		/**
		 * Opens a `bouncer.json` policy the way Bouncer does (docs/app-protocol.md, "Policy
		 * encryption"): ML-KEM-768 decapsulation, HKDF-SHA256 bound to the origin, AES-256-GCM with
		 * the origin as AAD.
		 */
		async openPolicy(doc: BouncerWellKnownDocument): Promise<BouncerPolicy> {
			const sealed = doc.policy;
			if (sealed.alg !== "ML-KEM-768+A256GCM" || sealed.kid !== `kem_${kid}`) {
				throw new Error(`policy sealed with ${sealed.alg} to ${sealed.kid}`);
			}
			const sharedSecret = ml_kem768.decapsulate(base64UrlDecode(sealed.ek), encryption.secretKey);
			const ikm = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
			const key = await crypto.subtle.deriveKey(
				{
					name: "HKDF",
					hash: "SHA-256",
					salt: new Uint8Array(0),
					info: encoder.encode(`bouncer-policy-v1:${doc.origin}`),
				},
				ikm,
				{ name: "AES-GCM", length: 256 },
				false,
				["decrypt"],
			);
			const plaintext = await crypto.subtle.decrypt(
				{
					name: "AES-GCM",
					iv: base64UrlDecode(sealed.iv),
					additionalData: encoder.encode(doc.origin),
				},
				key,
				base64UrlDecode(sealed.ct),
			);
			return JSON.parse(new TextDecoder().decode(plaintext)) as BouncerPolicy;
		},
	};
}

export type FakeBouncer = ReturnType<typeof fakeBouncer>;
