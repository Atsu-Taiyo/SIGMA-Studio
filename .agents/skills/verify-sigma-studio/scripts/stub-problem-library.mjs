// sigma-verify run scripts/stub-problem-library.mjs
//
// The problem library is a remote service that needs a signed-in account. A disposable profile has
// none, so this replaces only the main-process `problems:*` handlers (the boundary to that service)
// with one jukenmath result and one library problem. The renderer, the import dialogs and the
// document store stay real. `restart` drops the stub; run this again after it.
const paragraph = (id, text) => ({ type: "paragraph", id, children: [{ type: "text", text }] });

const libraryDocument = {
  version: "2.0",
  docId: "verify_library_problem",
  metadata: { title: "検証用ライブラリ問題" },
  content: [{
    type: "problem", id: "verify_library_problem_1", tags: [], lead: [], hints: [],
    prompt: [paragraph("verify_library_prompt", "放物線 y=x^2 と直線 y=x+2 で囲まれた部分の面積を求めよ。")],
    solution: [paragraph("verify_library_solution", "交点は x=-1, 2。面積は 9/2。")],
  }],
  outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
};

export default async function stubProblemLibrary({ app, log }) {
  if (!app) throw new Error("The problem library stub needs the desktop surface.");
  await app.evaluate(({ ipcMain }, document) => {
    const replace = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    const summary = {
      id: "verify_library_problem", title: document.metadata.title, has_solution: true, tags: [],
      preview: document.content[0].prompt,
    };
    replace("problems:search", () => ({ ok: true, search: { ok: true, results: [
      { id: 12, title: "整数の確認問題", category: "整数", problem_tex: "$n^2$を$3$で割った余りを求めよ。", has_solution: false },
    ] } }));
    replace("problems:library-access", () => ({ available: true, label: "検証用ライブラリ" }));
    replace("problems:library-facets", () => ({ ok: true, facets: [] }));
    replace("problems:library-page", () => ({ ok: true, page: { hasMore: false, results: [summary] } }));
    replace("problems:library-search", () => ({ ok: true, search: { total: 1, results: [summary], facetCounts: {} } }));
    replace("problems:library-counts", () => ({ ok: true, counts: { total: 1, facetCounts: {} } }));
    replace("problems:library-get", () => ({ ok: true, document }));
  }, libraryDocument);
  log("problems:* now answer with 1 jukenmath result (整数の確認問題) and 1 library problem (検証用ライブラリ問題)");
  return { jukenmath: "整数の確認問題", library: libraryDocument.metadata.title };
}
