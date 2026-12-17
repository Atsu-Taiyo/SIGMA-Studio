# Sigma Studio app for ChatGPT: plugin package source

The files OpenAI reads from the submitted ZIP: `plugin.json`, `mcp.json` and `skills/`. The logo is added from
`apps/desktop/build/icon.png` when the ZIP is built.

```sh
pnpm chatgpt-plugin:build            # draft ZIP in tmp/chatgpt-plugin/
pnpm chatgpt-plugin:build --release  # refuses while placeholders (__OWNER_…__, example.com) remain
```

Values still to fill in, the test cases, the listing text, the answers to the open questions and the demo
video script: [docs/chatgpt-app-submission.md](../../docs/chatgpt-app-submission.md).
