import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "openspeak-server",
		compatibilityDate: "2026-11-19",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		workersDev: true,
		domains: ["openspeak.semistrict.com"],
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: [
				"/health",
				"/auth/*",
				"/admin/*",
				"/session",
				"/state",
				"/state/*",
				"/subagent",
				"/translate-turn",
				"/tts",
				"/transcribe",
				"/briefings",
				"/briefings/*",
				"/proficiency/*",
				"/pedagogy/*",
				"/ambient/*",
			],
		},
		exports: {
			OpenSpeakDO: exports.durableObject({ storage: "sqlite" }),
			AuthDO: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			ASSETS: bindings.assets(),
			OPENSPEAK_DO: bindings.durableObject({
				worker: "openspeak-server",
				exportName: "OpenSpeakDO",
			}),
			AUTH_DO: bindings.durableObject({
				worker: "openspeak-server",
				exportName: "AuthDO",
			}),
			EMAIL: bindings.sendEmail(),
			OPENAI_API_KEY: bindings.secret(),
			JWT_SECRET: bindings.secret(),
			EMAIL_FROM: bindings.text("login@mail.semistrict.com"),
			ALLOWED_EMAILS: bindings.text("ramon@echophase.com"),
			BOUNCER_ISSUER: bindings.text("https://bouncer.semistrict.com"),
			BOUNCER_WAITLIST: bindings.text("true"),
			OPENAI_API_BASE_URL: bindings.text("https://api.openai.com/v1"),
			OPENAI_REALTIME_MODEL: bindings.text("gpt-realtime-2.1"),
			OPENAI_REALTIME_VOICE: bindings.text("marin"),
			OPENAI_SUBAGENT_MODEL: bindings.text("gpt-6.2-sol"),
			OPENAI_TRANSCRIPTION_MODEL: bindings.text("gpt-transcribe"),
			OPENAI_TTS_MODEL: bindings.text("gpt-realtime-2.1-mini"),
			OPENSPEAK_AMBIENT_RESET_MINUTES: bindings.text("60"),
			OPENSPEAK_ASSESS_EVERY_N_TURNS: bindings.text("6"),
		},
	},
});
