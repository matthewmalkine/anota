import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:5187",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "../.venv/bin/python ../backend/tests/e2e_server.py",
      url: "http://127.0.0.1:8199/api/v1/health",
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command:
        "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5187 --strictPort",
      url: "http://127.0.0.1:5187",
      env: { API_PROXY_TARGET: "http://127.0.0.1:8199" },
      reuseExistingServer: false,
      timeout: 30000,
    },
  ],
});
