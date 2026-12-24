import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import base from "../vitest.config";
export default mergeConfig(base, {
  root: fileURLToPath(new URL("..", import.meta.url)),
  test: { setupFiles: [fileURLToPath(new URL("./trace-setup.ts", import.meta.url))] },
});
