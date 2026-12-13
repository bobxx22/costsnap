import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Tests never reach a real project: a test that needs Supabase sets it itself (the live tests read
    // SUPABASE_TEST_URL and SUPABASE_TEST_KEY instead).
    env: { SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", TELEGRAM_BOT_TOKEN: "", DIDIT_API_KEY: "" },
  },
});
