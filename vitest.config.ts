import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            DISCORD_WEBHOOK_URL_MATCH: "https://discord.com/api/webhooks/1/match",
            DISCORD_WEBHOOK_URL_TEAM: "https://discord.com/api/webhooks/1/team",
            DISCORD_WEBHOOK_URL_OTHER: "https://discord.com/api/webhooks/1/other",
            DISCORD_WEBHOOK_URL_X: "https://discord.com/api/webhooks/1/x",
            DISCORD_BOT_TOKEN: "bot-token",
            X_BEARER_TOKEN: "x-token",
            X_ACCOUNTS: [
              {
                username: "vfk_official",
                userId: "123",
                name: "ヴァンフォーレ甲府",
                iconUrl:
                  "https://cdn.www.ventforet.jp/system/images/club/95/original/27.png?1330092232",
                webhook: "DISCORD_WEBHOOK_URL_X",
              },
            ],
            DISCORD_MATCH_CHANNEL_ID: "456",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"], restoreMocks: true },
  };
});
