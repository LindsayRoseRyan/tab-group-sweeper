import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  timeout: 45000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]]
});
