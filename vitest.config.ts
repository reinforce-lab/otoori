import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            VIEW_AUTH: "none",
            RATE_LIMIT_PER_HOUR: "600",
            // 案 C（OAuth）を開いた状態で試す
            PUBLIC_URL: "https://otoori.test",
            OAUTH_OWNER_EMAIL: "author@example.com",
          },
          kvNamespaces: ["OAUTH_KV"],
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
