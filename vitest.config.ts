import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify("0.1.0-test"),
  },
  test: {
    environment: "jsdom",
    include: ["tests/unit/**/*.test.ts"],
    restoreMocks: true,
    clearMocks: true,
  },
});
