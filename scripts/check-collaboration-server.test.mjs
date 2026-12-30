import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { fetchServerContract, findNameDrift, findServerDrift } from "./check-collaboration-server.mjs";

test("reports files the server runs in another version or that the release no longer has", () => {
  const commit = new Map([["apps/desktop/src/same.ts", "a"], ["apps/desktop/src/changed.ts", "new"], ["apps/desktop/src/unused-by-server.ts", "x"]]);
  assert.deepEqual(findServerDrift({ "src/same.ts": "a", "src/changed.ts": "old", "src/removed.ts": "b" }, commit), ["src/changed.ts", "src/removed.ts"]);
});

test("reports a name that a file outside the list hands on from elsewhere, though every listed file is the same", () => {
  const server = { "src/a.ts <- src/index.ts#limit": "src/old.ts#limit", "src/a.ts <- src/index.ts#same": "src/old.ts#same" };
  assert.deepEqual(findNameDrift(server, server), []);
  assert.deepEqual(findNameDrift(server, { ...server, "src/a.ts <- src/index.ts#limit": "src/new.ts#limit" }), ["src/a.ts <- src/index.ts#limit"]);
  assert.deepEqual(findNameDrift(server, { "src/a.ts <- src/index.ts#same": "src/old.ts#same" }), ["src/a.ts <- src/index.ts#limit"]);
});

test("does not pass when the server gives no list to compare", async () => {
  const replies = [[404, "{}"], [200, "{\"files\":{}}"], [200, "{\"publicCommit\":\"c\",\"files\":{\"src/a.ts\":\"a\"}}"]];
  const server = createServer((_request, response) => { const [status, body] = replies.shift(); response.writeHead(status).end(body); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    await assert.rejects(fetchServerContract(url));
    await assert.rejects(fetchServerContract(url));
    assert.deepEqual((await fetchServerContract(url)).files, { "src/a.ts": "a" });
  } finally { server.close(); }
});
