import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					JWT_SECRET: "test-jwt-secret-for-vitest-only-do-not-use-in-prod",
					ALLOWED_EMAILS: "ramon@echophase.com",
				},
			},
		}),
	],
});
