import { defineConfig, devices } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PADDOCK_ROOT = path.resolve(__dirname, "../..");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:5174",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      // Backend: uvicorn on port 8100
      command: `uvicorn src.main:app --port 8100 --app-dir ${PADDOCK_ROOT}/admin/backend`,
      cwd: PADDOCK_ROOT,
      url: "http://localhost:8100/health",
      reuseExistingServer: !process.env.CI,
      timeout: 15000,
      env: {
        PYTHONPATH: PADDOCK_ROOT,
      },
    },
    {
      // Frontend: vite dev on port 5174
      command: "npm run dev",
      cwd: path.resolve(__dirname),
      url: "http://localhost:5174",
      reuseExistingServer: !process.env.CI,
      timeout: 15000,
    },
  ],
});
