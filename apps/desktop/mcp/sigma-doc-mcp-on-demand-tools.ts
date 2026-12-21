import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, type ListToolsResult } from "@modelcontextprotocol/sdk/types.js";

import { SIGMA_STUDIO_MCP_ON_DEMAND_ENV, SIGMA_STUDIO_MCP_PRELOADED_TOOLS_ENV } from "../electron/sigma-studio-mcp-launch";

// ツールの定義を、必要になったときだけモデルへ渡す仕組み。
//
// Claude Code・Codex・Antigravity は、多い MCP ツールを自分で後から読む。SIGMA AI の実行環境 (dsh) には
// その仕組みが無く、公開した定義をモデルの 1 ステップごとに全部送る。そこで、起動元が求めたときだけ
// (SIGMA_STUDIO_MCP_ON_DEMAND_ENV)、よく使うツールと load_tools だけを公開し、残りは load_tools が呼ばれたら
// MCP の標準の知らせ (notifications/tools/list_changed) で足す。ツールの名前・引数・動きは変わらない。
// 求めない起動元 (外部の MCP クライアント・CLI・ほかの AI) には、これまでどおり全部を公開する。

/**
 * 後から読むツール。1 行のツールは一緒に使うので、1 つ求められたら行ごと読み込む。
 * ここに無いツールは最初から公開する (足したツールが、誰にも気づかれずに隠れることは無い)。
 */
export const ON_DEMAND_TOOL_ROWS: ReadonlyArray<{ use: string; tools: readonly string[] }> = [
  { use: "関数グラフ・座標平面・数直線を入れる・直す", tools: ["insert_graph", "update_graph"] },
  { use: "表・増減表を入れる・直す", tools: ["insert_table", "update_table"] },
  { use: "図に重ねる文字注記・強調・吹き出しなどの図形を入れる・直す・整列する", tools: ["insert_shape", "update_shape", "align_shapes"] },
  { use: "立体・空間図形を入れる", tools: ["insert_graph3d"] },
  { use: "今ある立体・空間図形を直す", tools: ["update_graph3d"] },
  {
    use: "複数の図形を描画結果で確かめながら組み立てる (visual edit session)",
    tools: [
      "begin_visual_edit_session", "visual_insert_shape", "visual_replace_shape", "visual_remove_shape",
      "render_visual_edit_session", "inspect_visual_edit_session", "review_visual_edit_session",
      "propose_visual_edit_session", "discard_visual_edit_session",
    ],
  },
  { use: "用紙・余白・ページの段組み・段の幅を変える", tools: ["update_page_layout", "update_column_layout"] },
  {
    use: "化学の構造式を探す・入れる・直す",
    tools: ["search_chemical_structures", "get_chemical_structure", "insert_chemical_structure", "update_chemical_structure"],
  },
  { use: "実験器具の図を探す・入れる", tools: ["search_apparatus", "insert_apparatus"] },
  { use: "保存済みの素材を探す・入れる", tools: ["list_materials", "get_material", "insert_material"] },
  {
    use: "教材ファイルとフォルダを作る・名前や場所を変える・削除する",
    tools: [
      "create_local_document", "update_local_document", "delete_local_document",
      "create_local_folder", "update_local_folder", "delete_local_folder",
    ],
  },
  {
    use: "AIのスキル・指示・設定を保存する、アプリの保存先を調べる",
    tools: ["save_ai_resource", "delete_ai_resource", "update_ai_settings", "get_local_app_status"],
  },
];

export const ON_DEMAND_TOOL_NAMES: readonly string[] = ON_DEMAND_TOOL_ROWS.flatMap(row => row.tools);

export const LOAD_TOOLS_DESCRIPTION = [
  "まだ読み込まれていないツールを読み込みます。次の一覧のツールは、読み込むまで呼び出せません。",
  "依頼に要るものが一覧にあれば、ほかのツールで代用せず、使うと分かった時点で必要な分を1回にまとめて読み込みます。読み込んだツールは次のステップから、その名前のまま通常どおり呼び出せます。ツール一覧にすでにあるものは読み込まずに呼び出します。",
  "同じ行のツールは一緒に読み込まれます:",
  ...ON_DEMAND_TOOL_ROWS.map(row => `- ${row.use}: ${row.tools.join(", ")}`),
].join("\n");

// 読み込みの知らせを受けたクライアントが一覧を取り直すまで待つ上限。知らせに応じないクライアントで
// ツールの呼び出しが終わらなくなるのを防ぐ (dsh は知らせを受けるとすぐ取り直す)。
const RELIST_TIMEOUT_MS = 5_000;

export interface OnDemandToolsConfig {
  preloaded: readonly string[];
}

export function readOnDemandToolsConfig(env: Readonly<Record<string, string | undefined>>): OnDemandToolsConfig | null {
  if (env[SIGMA_STUDIO_MCP_ON_DEMAND_ENV] !== "1") return null;
  return { preloaded: (env[SIGMA_STUDIO_MCP_PRELOADED_TOOLS_ENV] ?? "").split(",").map(name => name.trim()).filter(Boolean) };
}

/** 求められたツールと、同じ行のツール。一覧に無い名前は落とす。 */
export function expandOnDemandTools(names: readonly string[]): string[] {
  return [...new Set(names.flatMap(name => ON_DEMAND_TOOL_ROWS.find(row => row.tools.includes(name))?.tools ?? []))];
}

export interface OnDemandTools {
  /** 登録したツールを預かる。後から読むツールなら、読み込まれるまで公開しない。 */
  adopt(name: string, tool: RegisteredTool): void;
  load(names: readonly string[]): Promise<{ loaded: string[]; alreadyLoaded: string[]; unavailable: string[]; listed: boolean }>;
}

/** ツールを登録する前に呼ぶ (tools/list の応答を、登録の時点で包むため)。 */
export function createOnDemandTools(server: McpServer, config: OnDemandToolsConfig): OnDemandTools {
  const deferred = new Map<string, RegisteredTool>();
  // 読み込んだ順。公開する一覧の最後に足し、前の部分を変えない (上流の入力キャッシュがその手前まで効く)。
  const loadedOrder = expandOnDemandTools(config.preloaded);
  const relisted = new Set<() => void>();
  // 最後に返した一覧に載っていた名前。サーバーで公開済みでも、クライアントが一覧を取り直していなければ呼び出せない。
  let lastListed = new Set<string>();

  const setRequestHandler = server.server.setRequestHandler.bind(server.server) as (schema: unknown, handler: unknown) => void;
  server.server.setRequestHandler = ((schema: unknown, handler: (...args: unknown[]) => unknown) => {
    if (schema !== ListToolsRequestSchema) return setRequestHandler(schema, handler);
    return setRequestHandler(schema, async (...args: unknown[]) => {
      const result = await handler(...args) as ListToolsResult;
      const rank = (name: string) => loadedOrder.indexOf(name);
      const tools = [...result.tools].sort((a, b) => rank(a.name) - rank(b.name));
      lastListed = new Set(tools.map(tool => tool.name));
      for (const notify of [...relisted]) notify();
      return { ...result, tools };
    });
  }) as typeof server.server.setRequestHandler;

  return {
    adopt(name, tool) {
      if (!ON_DEMAND_TOOL_NAMES.includes(name)) return;
      deferred.set(name, tool);
      if (!loadedOrder.includes(name)) tool.enabled = false;
    },
    async load(names) {
      const wanted = expandOnDemandTools(names);
      const available = wanted.filter(name => deferred.has(name));
      const fresh = available.filter(name => !deferred.get(name)!.enabled);
      const summary = {
        loaded: fresh,
        alreadyLoaded: available.filter(name => !fresh.includes(name)),
        unavailable: names.filter(name => !deferred.has(name)),
      };
      // 求められた道具がすべて、クライアントの持つ最後の一覧にあるときだけ、知らせずに返す。
      if (available.every(name => lastListed.has(name))) return { ...summary, listed: true };
      // まとめて公開してから 1 回だけ知らせる (enable() は 1 つごとに知らせ、そのたびに一覧が取り直される)。
      for (const name of fresh) {
        deferred.get(name)!.enabled = true;
        loadedOrder.push(name);
      }
      // 結果を返した直後に次のステップが始まる。クライアントが新しい一覧を受け取る前に返すと、
      // そのステップではまだ呼び出せないので、取り直しに答えてから返す。
      const listed = new Promise<boolean>((resolve) => {
        const finish = (value: boolean) => {
          clearTimeout(timer);
          relisted.delete(onListed);
          resolve(value);
        };
        const onListed = () => finish(true);
        const timer = setTimeout(() => finish(false), RELIST_TIMEOUT_MS);
        relisted.add(onListed);
      });
      server.sendToolListChanged();
      return { ...summary, listed: await listed };
    },
  };
}
