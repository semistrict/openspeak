import { DurableObject } from "cloudflare:workers";
import {
	constantTimeEqual,
	isValidEmail,
	normalizeEmail,
	randomSixDigitCode,
	randomUrlToken,
	sha256Hex,
	signJwt,
	type AuthJwtClaims,
} from "./crypto.ts";

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 5;
const MAX_CODE_ATTEMPTS = 5;

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function isSafeRedirectUri(uri: string | undefined): string | null {
	if (!uri) {
		return null;
	}
	const trimmed = uri.trim();
	if (
		trimmed.startsWith("openspeak://") ||
		trimmed.startsWith("exp://") ||
		trimmed.startsWith("exps://")
	) {
		return trimmed;
	}
	return null;
}

function renderMagicLinkEmailHtml(params: {
	verifyUrl: string;
	code: string;
	email: string;
}): string {
	const safeUrl = escapeHtml(params.verifyUrl);
	const safeCode = escapeHtml(params.code);
	return `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#FAF4E8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C1917;">
    <div style="max-width:460px;margin:0 auto;background:#FFFDF9;border:2px solid #1C1917;border-radius:20px;padding:28px;box-shadow:0 4px 0 #1C1917;">
      <div style="font-size:24px;font-weight:800;letter-spacing:-0.02em;margin-bottom:8px;">OpenSpeak</div>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#57534E;">
        Use this sign-in link or 6-digit code to sign in as <strong>${escapeHtml(params.email)}</strong>. Both expire in 15 minutes.
      </p>
      <div style="text-align:center;margin:22px 0;">
        <a href="${safeUrl}" style="display:inline-block;background:#FF5A36;color:#FFFDF9;text-decoration:none;font-weight:800;font-size:16px;padding:13px 26px;border-radius:999px;border:2px solid #1C1917;">
          Sign in to OpenSpeak
        </a>
      </div>
      <div style="margin:22px 0;padding:16px;background:#FAF4E8;border:2px dashed #1C1917;border-radius:14px;text-align:center;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#78716C;margin-bottom:6px;">
          Or enter this code in the app
        </div>
        <div style="font-size:32px;font-weight:800;letter-spacing:0.22em;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#1C1917;">
          ${safeCode}
        </div>
      </div>
      <p style="margin:18px 0 0;font-size:12px;color:#78716C;line-height:1.5;">
        If you didn't request this email, you can safely ignore it.
      </p>
    </div>
  </body>
</html>`;
}

function renderVerifiedHtml(params: {
	email: string;
	jwt: string;
	redirectUri: string | null;
}): string {
	const deepLink = params.redirectUri
		? `${params.redirectUri}${params.redirectUri.includes("?") ? "&" : "?"}auth_token=${encodeURIComponent(params.jwt)}`
		: null;
	const safeEmail = escapeHtml(params.email);
	const safeJwt = escapeHtml(params.jwt);
	const safeDeepLink = deepLink ? escapeHtml(deepLink) : null;

	return `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Signed in to OpenSpeak</title>
  </head>
  <body style="margin:0;padding:32px 16px;background:#FAF4E8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C1917;">
    <div style="max-width:460px;margin:0 auto;background:#FFFDF9;border:2px solid #1C1917;border-radius:20px;padding:28px;box-shadow:0 4px 0 #1C1917;">
      <div style="font-size:24px;font-weight:800;margin-bottom:8px;">You're signed in!</div>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#57534E;">
        Authenticated as <strong>${safeEmail}</strong>.
      </p>
      ${
				safeDeepLink
					? `<div style="margin:18px 0;text-align:center;">
          <a href="${safeDeepLink}" style="display:inline-block;background:#FF5A36;color:#FFFDF9;text-decoration:none;font-weight:800;font-size:16px;padding:13px 26px;border-radius:999px;border:2px solid #1C1917;">
            Return to OpenSpeak
          </a>
        </div>`
					: ""
			}
      <div style="margin-top:18px;padding:14px;background:#FAF4E8;border:2px solid #1C1917;border-radius:14px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#78716C;margin-bottom:8px;">
          Session Token (if returning manually)
        </div>
        <textarea id="tok" readonly rows="3" style="width:100%;box-sizing:border-box;font-family:ui-monospace,Menlo,monospace;font-size:12px;padding:8px;border:1px solid #D6D3D1;border-radius:8px;background:#FFFDF9;">${safeJwt}</textarea>
        <button onclick="navigator.clipboard.writeText(document.getElementById('tok').value);this.textContent='Copied!';" style="margin-top:10px;background:#1C1917;color:#FFFDF9;border:none;border-radius:999px;padding:8px 16px;font-weight:700;cursor:pointer;">
          Copy Token
        </button>
      </div>
    </div>
    ${
			safeDeepLink
				? `<script>setTimeout(function(){ window.location.href = ${JSON.stringify(deepLink)}; }, 350);</script>`
				: ""
		}
  </body>
</html>`;
}

export interface AuthUser {
	id: string;
	email: string;
	role: "admin" | "member";
}

export type InviteRow = {
	email: string;
	role: string;
	invited_by: string | null;
	created_at: number;
};

export type AuthRpcResult<T extends Record<string, unknown>> =
	| ({ ok: true } & T)
	| { ok: false; status: number; error: string };

export class AuthDO extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, doEnv: Env) {
		super(ctx, doEnv);
		void ctx.blockConcurrencyWhile(async () => {
			this.#initTables();
			this.#seedAllowedEmails();
		});
	}

	#initTables(): void {
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS invites (
				email TEXT PRIMARY KEY,
				role TEXT NOT NULL DEFAULT 'member',
				invited_by TEXT,
				created_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS users (
				id TEXT PRIMARY KEY,
				email TEXT UNIQUE NOT NULL,
				role TEXT NOT NULL DEFAULT 'member',
				created_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS magic_links (
				token_hash TEXT PRIMARY KEY,
				code_hash TEXT NOT NULL,
				email TEXT NOT NULL,
				redirect_uri TEXT,
				created_at INTEGER NOT NULL,
				expires_at INTEGER NOT NULL,
				consumed_at INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0
			);
			CREATE INDEX IF NOT EXISTS idx_magic_links_email_created
				ON magic_links (email, created_at DESC);
		`);
	}

	#seedAllowedEmails(): void {
		const raw = this.env.ALLOWED_EMAILS || "";
		const emails = raw
			.split(",")
			.map((s) => normalizeEmail(s))
			.filter((s) => isValidEmail(s));
		const now = Date.now();
		for (const email of emails) {
			this.ctx.storage.sql.exec(
				`INSERT OR IGNORE INTO invites (email, role, invited_by, created_at)
				 VALUES (?, 'admin', 'env', ?)`,
				email,
				now,
			);
		}
	}

	#getJwtSecret(): string {
		const secret = this.env.JWT_SECRET?.trim();
		if (!secret) {
			throw new Error("JWT_SECRET is not configured on the Worker.");
		}
		return secret;
	}

	#getInvite(email: string): { email: string; role: "admin" | "member" } | null {
		const rows = this.ctx.storage.sql
			.exec<{ email: string; role: string }>("SELECT email, role FROM invites WHERE email = ?", email)
			.toArray();
		const row = rows[0];
		if (!row) {
			return null;
		}
		return {
			email: row.email,
			role: row.role === "admin" ? "admin" : "member",
		};
	}

	async #ensureUser(email: string, role: "admin" | "member"): Promise<AuthUser> {
		const existing = this.ctx.storage.sql
			.exec<{ id: string; email: string; role: string }>(
				"SELECT id, email, role FROM users WHERE email = ?",
				email,
			)
			.toArray()[0];

		if (existing) {
			if (existing.role !== role) {
				this.ctx.storage.sql.exec("UPDATE users SET role = ? WHERE id = ?", role, existing.id);
			}
			return { id: existing.id, email: existing.email, role };
		}

		const id = `usr_${(await sha256Hex(email)).slice(0, 20)}`;
		this.ctx.storage.sql.exec(
			"INSERT INTO users (id, email, role, created_at) VALUES (?, ?, ?, ?)",
			id,
			email,
			role,
			Date.now(),
		);
		return { id, email, role };
	}

	async #issueSession(email: string): Promise<{ token: string; user: AuthUser } | null> {
		const invite = this.#getInvite(email);
		if (!invite) {
			return null;
		}
		const user = await this.#ensureUser(invite.email, invite.role);
		const token = await signJwt(
			{ sub: user.id, email: user.email, role: user.role },
			this.#getJwtSecret(),
		);
		return { token, user };
	}

	async isEmailAllowed(email: string): Promise<{ allowed: boolean; role?: "admin" | "member" }> {
		const invite = this.#getInvite(normalizeEmail(email));
		if (!invite) {
			return { allowed: false };
		}
		return { allowed: true, role: invite.role };
	}

	async requestMagicLink(params: {
		email: string;
		redirectUri?: string;
		origin: string;
	}): Promise<AuthRpcResult<{ email: string; expiresInSeconds: number }>> {
		const email = normalizeEmail(params.email ?? "");
		if (!isValidEmail(email)) {
			return { ok: false, status: 400, error: "Please enter a valid email address." };
		}

		const invite = this.#getInvite(email);
		if (!invite) {
			return { ok: false, status: 403, error: "This email is not on the OpenSpeak invite list." };
		}

		const now = Date.now();
		const windowStart = now - MAGIC_LINK_TTL_MS;
		// Clean up expired records opportunistically
		this.ctx.storage.sql.exec("DELETE FROM magic_links WHERE expires_at < ?", now - 60_000);

		const recentCountRow = this.ctx.storage.sql
			.exec<{ cnt: number }>(
				"SELECT COUNT(*) AS cnt FROM magic_links WHERE email = ? AND created_at >= ?",
				email,
				windowStart,
			)
			.toArray()[0];

		if ((recentCountRow?.cnt ?? 0) >= MAX_REQUESTS_PER_WINDOW) {
			return {
				ok: false,
				status: 429,
				error: "Too many sign-in emails requested. Please check your inbox or wait a few minutes.",
			};
		}

		const magicToken = randomUrlToken(32);
		const code = randomSixDigitCode();
		const tokenHash = await sha256Hex(magicToken);
		const codeHash = await sha256Hex(`${email}:${code}`);
		const safeRedirect = isSafeRedirectUri(params.redirectUri);

		this.ctx.storage.sql.exec(
			`INSERT INTO magic_links (token_hash, code_hash, email, redirect_uri, created_at, expires_at, attempts)
			 VALUES (?, ?, ?, ?, ?, ?, 0)`,
			tokenHash,
			codeHash,
			email,
			safeRedirect,
			now,
			now + MAGIC_LINK_TTL_MS,
		);

		const verifyUrl = `${params.origin}/auth/verify?token=${encodeURIComponent(magicToken)}`;
		const fromEmail = this.env.EMAIL_FROM || "login@mail.semistrict.com";

		await this.env.EMAIL.send({
			from: { email: fromEmail, name: "OpenSpeak" },
			to: email,
			subject: `OpenSpeak sign-in code: ${code}`,
			text: [
				`Your OpenSpeak sign-in code is: ${code}`,
				"",
				`Or tap this magic link to sign in:`,
				verifyUrl,
				"",
				"This link and code expire in 15 minutes.",
			].join("\n"),
			html: renderMagicLinkEmailHtml({ verifyUrl, code, email }),
		});

		return {
			ok: true,
			email,
			expiresInSeconds: Math.floor(MAGIC_LINK_TTL_MS / 1000),
		};
	}

	async verifyMagicLinkHtml(
		token: string,
	): Promise<{ status: number; contentType: string; body: string }> {
		const trimmed = token.trim();
		if (!trimmed) {
			return { status: 400, contentType: "text/plain; charset=utf-8", body: "Missing sign-in token." };
		}
		const tokenHash = await sha256Hex(trimmed);
		const now = Date.now();
		const row = this.ctx.storage.sql
			.exec<{
				token_hash: string;
				email: string;
				redirect_uri: string | null;
				expires_at: number;
				consumed_at: number | null;
			}>(
				"SELECT token_hash, email, redirect_uri, expires_at, consumed_at FROM magic_links WHERE token_hash = ?",
				tokenHash,
			)
			.toArray()[0];

		if (!row || row.consumed_at !== null || row.expires_at < now) {
			return {
				status: 400,
				contentType: "text/html; charset=utf-8",
				body: "<html><body style='font-family:sans-serif;padding:32px;background:#FAF4E8;'><h2>Link expired or already used</h2><p>Please request a fresh sign-in link in OpenSpeak.</p></body></html>",
			};
		}

		this.ctx.storage.sql.exec(
			"UPDATE magic_links SET consumed_at = ? WHERE token_hash = ?",
			now,
			row.token_hash,
		);

		const session = await this.#issueSession(row.email);
		if (!session) {
			return {
				status: 403,
				contentType: "text/plain; charset=utf-8",
				body: "This email is no longer on the invite list.",
			};
		}

		return {
			status: 200,
			contentType: "text/html; charset=utf-8",
			body: renderVerifiedHtml({
				email: session.user.email,
				jwt: session.token,
				redirectUri: row.redirect_uri,
			}),
		};
	}

	async verifyMagicCodeOrToken(params: {
		token?: string;
		email?: string;
		code?: string;
	}): Promise<AuthRpcResult<{ token: string; user: AuthUser }>> {
		const now = Date.now();

		if (params.token) {
			const tokenHash = await sha256Hex(params.token.trim());
			const row = this.ctx.storage.sql
				.exec<{
					token_hash: string;
					email: string;
					expires_at: number;
					consumed_at: number | null;
				}>(
					"SELECT token_hash, email, expires_at, consumed_at FROM magic_links WHERE token_hash = ?",
					tokenHash,
				)
				.toArray()[0];

			if (!row || row.consumed_at !== null || row.expires_at < now) {
				return { ok: false, status: 401, error: "Sign-in link is invalid or expired." };
			}
			this.ctx.storage.sql.exec(
				"UPDATE magic_links SET consumed_at = ? WHERE token_hash = ?",
				now,
				row.token_hash,
			);
			const session = await this.#issueSession(row.email);
			if (!session) {
				return { ok: false, status: 403, error: "This email is no longer on the invite list." };
			}
			return { ok: true, token: session.token, user: session.user };
		}

		const email = normalizeEmail(params.email ?? "");
		const code = (params.code ?? "").replace(/\s+/g, "");
		if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
			return { ok: false, status: 400, error: "Provide a valid email and 6-digit code." };
		}

		const rows = this.ctx.storage.sql
			.exec<{
				token_hash: string;
				code_hash: string;
				expires_at: number;
				consumed_at: number | null;
				attempts: number;
			}>(
				`SELECT token_hash, code_hash, expires_at, consumed_at, attempts
				 FROM magic_links
				 WHERE email = ? AND consumed_at IS NULL AND expires_at >= ?
				 ORDER BY created_at DESC
				 LIMIT 3`,
				email,
				now,
			)
			.toArray();

		if (rows.length === 0) {
			return {
				ok: false,
				status: 401,
				error: "Code expired or not found. Request a new sign-in email.",
			};
		}

		const candidateHash = await sha256Hex(`${email}:${code}`);
		for (const row of rows) {
			if (row.attempts >= MAX_CODE_ATTEMPTS) {
				continue;
			}
			this.ctx.storage.sql.exec(
				"UPDATE magic_links SET attempts = attempts + 1 WHERE token_hash = ?",
				row.token_hash,
			);
			if (constantTimeEqual(candidateHash, row.code_hash)) {
				this.ctx.storage.sql.exec(
					"UPDATE magic_links SET consumed_at = ? WHERE token_hash = ?",
					now,
					row.token_hash,
				);
				const session = await this.#issueSession(email);
				if (!session) {
					return { ok: false, status: 403, error: "This email is no longer on the invite list." };
				}
				return { ok: true, token: session.token, user: session.user };
			}
		}

		return {
			ok: false,
			status: 401,
			error: "Incorrect code. Please check your email and try again.",
		};
	}

	async listInvites(claims: AuthJwtClaims): Promise<AuthRpcResult<{ invites: InviteRow[] }>> {
		if (claims.role !== "admin") {
			return { ok: false, status: 403, error: "Admin access required." };
		}
		const invites = this.ctx.storage.sql
			.exec<InviteRow>(
				"SELECT email, role, invited_by, created_at FROM invites ORDER BY created_at ASC",
			)
			.toArray();
		return { ok: true, invites };
	}

	async addInvite(
		claims: AuthJwtClaims,
		params: { email: string; role?: string },
	): Promise<AuthRpcResult<{ email: string; role: "admin" | "member" }>> {
		if (claims.role !== "admin") {
			return { ok: false, status: 403, error: "Admin access required." };
		}
		const email = normalizeEmail(params.email ?? "");
		if (!isValidEmail(email)) {
			return { ok: false, status: 400, error: "Invalid email address." };
		}
		const role = params.role === "admin" ? "admin" : "member";
		this.ctx.storage.sql.exec(
			`INSERT INTO invites (email, role, invited_by, created_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(email) DO UPDATE SET role = excluded.role`,
			email,
			role,
			claims.email,
			Date.now(),
		);
		return { ok: true, email, role };
	}

	async removeInvite(
		claims: AuthJwtClaims,
		rawEmail: string,
	): Promise<AuthRpcResult<{ removed: string }>> {
		if (claims.role !== "admin") {
			return { ok: false, status: 403, error: "Admin access required." };
		}
		const email = normalizeEmail(rawEmail ?? "");
		if (!isValidEmail(email)) {
			return { ok: false, status: 400, error: "Invalid email address." };
		}
		const admins = this.ctx.storage.sql
			.exec<{ email: string }>("SELECT email FROM invites WHERE role = 'admin'")
			.toArray();
		if (admins.length <= 1 && admins[0]?.email === email) {
			return {
				ok: false,
				status: 400,
				error: "Cannot remove the last admin from the invite list.",
			};
		}
		this.ctx.storage.sql.exec("DELETE FROM invites WHERE email = ?", email);
		return { ok: true, removed: email };
	}
}
