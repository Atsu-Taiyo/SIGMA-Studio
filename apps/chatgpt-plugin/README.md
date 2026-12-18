# Sigma Studio app for ChatGPT: plugin package source

The files OpenAI reads from the submitted ZIP: `plugin.json`, `mcp.json` and `skills/`. The logo is added from
`apps/desktop/build/icon.png` when the ZIP is built. The demo video URL is not in the ZIP; enter it in Review details.

```sh
pnpm chatgpt-plugin:build            # draft ZIP in tmp/chatgpt-plugin/
pnpm chatgpt-plugin:build --release  # refuses while placeholders (__OWNER_…__, example.com) remain
```

The values used and where they come from, the test cases, the listing text, the owner's submission steps and the
demo video script: [docs/chatgpt-app-submission.md](../../docs/chatgpt-app-submission.md).
