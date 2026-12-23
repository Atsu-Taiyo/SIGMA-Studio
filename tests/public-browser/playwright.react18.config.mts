import { defineConfig } from "@playwright/test";
import { testPort } from "../../apps/desktop/tests/helpers/test-port.js";
import config from "./playwright.config.mjs";

const port = testPort("react18");

export default defineConfig({
  ...config,
  projects: [{ name: "react18" }],
  outputDir: "../../test-results/public-browser-react18",
  use: { ...config.use, baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    ...(Array.isArray(config.webServer) ? config.webServer[0] : config.webServer),
    command: `pnpm --filter @sigma-studio/editor-react18-fixture exec vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
  },
});
