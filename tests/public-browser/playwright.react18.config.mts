import { defineConfig } from "@playwright/test";
import config, { publicBrowserPort } from "./playwright.config.mjs";

const port = Number(process.env.SIGMA_PUBLIC_BROWSER_REACT18_PORT ?? publicBrowserPort("public-browser-react18"));
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  ...config,
  projects: [{ name: "react18" }],
  outputDir: "../../test-results/public-browser-react18",
  use: { ...config.use, baseURL },
  webServer: {
    ...(Array.isArray(config.webServer) ? config.webServer[0] : config.webServer),
    command: `pnpm --filter @sigma-studio/editor-react18-fixture exec vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
  },
});
