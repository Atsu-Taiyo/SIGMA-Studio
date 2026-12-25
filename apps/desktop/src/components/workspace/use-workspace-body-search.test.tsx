// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WorkspaceBodySearchUpdate } from "@/lib/workspace-body-search-contract";
import { useWorkspaceBodySearch, type OpenWorkspaceBodySearch, type WorkspaceBodySearchState } from "./use-workspace-body-search";

let root: Root;
let state: WorkspaceBodySearchState;

function Search(props: { query: string; warm?: boolean; open?: OpenWorkspaceBodySearch | null }) {
  const found = useWorkspaceBodySearch(props.query, { warm: props.warm, open: props.open });
  useEffect(() => { state = found; });
  return null;
}

/** 教材の置き場。聞かれた語と閉じた回数を数え、`answer` で答える。 */
function library() {
  const asked: string[] = [];
  const closed = vi.fn();
  let send: ((update: WorkspaceBodySearchUpdate) => void) | undefined;
  let queryId = 0;
  const open: OpenWorkspaceBodySearch = (onUpdate) => {
    send = onUpdate;
    return { setQuery: (id, query) => { queryId = id; asked.push(query); }, close: closed };
  };
  const answer = (pending: number, ...fileIds: string[]) => act(async () => send!({
    queryId, reset: true, removed: [], pending,
    hits: fileIds.map((fileId) => ({ fileId, excerpt: { before: "", match: fileId, after: "" } })),
  }));
  return { open, asked, closed, answer };
}

const show = (props: Parameters<typeof Search>[0]) => act(async () => root.render(<Search {...props}/>));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("asks the library it is given, and keeps what was found while that library is listed anew", async () => {
  const first = library();
  await show({ query: "三角", open: first.open });
  expect([first.asked, state.pending]).toEqual([["三角"], true]);
  await first.answer(0, "a");
  expect([[...state.hits.keys()], state.pending]).toEqual([["a"], false]);

  // 教材の一覧が替わった。新しい答えが届くまで、前の結果を出したままにする。
  const second = library();
  await show({ query: "三角", open: second.open });
  expect(first.closed).toHaveBeenCalledTimes(1);
  expect([second.asked, [...state.hits.keys()]]).toEqual([["三角"], ["a"]]);
  await second.answer(1, "b");
  expect([[...state.hits.keys()], state.pending]).toEqual([["b"], true]);
});

it("waits while the library is not listed yet, and is opened by the field alone", async () => {
  await show({ query: "三角", open: null });
  expect([[...state.hits.keys()], state.pending]).toEqual([[], false]);

  const { open, asked, closed } = library();
  await show({ query: "", warm: true, open });
  expect(asked).toEqual([""]);
  await show({ query: "", warm: false, open });
  expect(closed).toHaveBeenCalledTimes(1);
});
