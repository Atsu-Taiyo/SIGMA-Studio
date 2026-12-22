import { build } from "esbuild";
import { electronBuildOptions } from "../../scripts/build-electron.mjs";

// Exercise the first-share UI path in CI while the shipped app still blocks new shares.
const options = electronBuildOptions();
await build({
  ...options,
  entryPoints: { "notebook-test-main": options.entryPoints.main },
  plugins: [{
    name: "notebook-start-test",
    setup(builder) {
      builder.onLoad({ filter: /[/\\]collaboration[/\\]notebook-start\.ts$/ }, () => ({
        contents: "export function notebookSharingEnabled() { return true; }", loader: "ts",
      }));
    },
  }],
});
