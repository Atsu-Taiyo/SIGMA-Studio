# 使い方ガイドの画面写真

使い方ガイド（choco-web リポジトリの `content/docs/`、画像は `public/docs/images/`）に載せる画面写真を、配布版と同じ静的ビルドの Electron から撮り直す。版が上がって画面が変わったら、これを流して写真を差し替える。

検査ではなく写真の生成なので、`pnpm test` や CI には入っていない。

## 撮り方

リポジトリ直下で:

```sh
pnpm --filter @sigma-studio/desktop run electron:prepare   # 配布版と同じ静的ビルド（済んでいれば不要）
pnpm --filter @sigma-studio/desktop run docs:shots          # 全部撮る（1グループずつ順に、数分）
pnpm --filter @sigma-studio/desktop run docs:shots --grep sharing   # グループを指定して撮り直す
```

- 写真はリポジトリ直下の `tmp/docs-shots/`（git の対象外）に、ガイドと同じファイル名で出る。出し先は `SIGMA_DOCS_SHOTS_DIR` で変えられる。
- 毎回 `report.json` を書く。写真ごとに「撮れた」「失敗した」「撮らない（理由つき）」が分かる。
- グループが途中で止まったら、そのときの画面と画面の構造が `tmp/docs-shots/_failures/<グループ>.png` と `.aria.yml` に残る。
- 1600×968 の窓で、表示倍率に関係なく CSS ピクセルで撮る。窓は画面に出さない（`SIGMA_STUDIO_LAUNCH_HIDDEN=1`）。

## 毎回同じ写真になるようにしていること

- グループごとに新しいアプリと使い捨てのプロファイルで始める。教材は `fixtures.ts` と `library.ts` で毎回同じものを作る。アプリが最初に入れる「サンプル教材」は消す。
- 日付は 2026年11月3日 20:28 から進む。画面側とメインプロセスの `Date` をずらしている（`harness.ts` の `shiftDate`）。Playwright の偽の時計（`page.clock`）は図形の層が読み込まれなくなるので使わない。
- 赤い枠と吹き出しは撮る直前に画面へ重ね、撮ったら外す（`annotate`）。番号の丸は `badge: true`。

## 外へ出ないようにしていること

- 共同編集のサーバーの設定は空にして起動する。ログイン状態・共有の詳細・招待・参加者・共有中の教材は、メインプロセスの IPC の答えを差し替えて見せる（`stubAccount`・`decorateOverview`、`scenes/sharing.ts`）。「Googleでログイン」は待ち続けるだけで、ブラウザは開かない。
- AI の CLI（ChatGPT・Claude・Antigravity）は、環境変数（`SIGMA_STUDIO_CODEX_BIN` など）で存在しないパスを指させる。この PC の CLI は動かず、「送信」を押しても AI には届かない。アプリがそのパスを使っていなければ、`launch` が始めに止まる。
- AI の状態とモデル一覧は差し替える（`stubAgents`）。この PC にあるアカウントは写らない。
- AI の提案は、AI を呼ばずにアプリのローカル MCP サーバー（`dist-electron/sigma-doc-mcp-server.cjs`）の道具を直接呼んで作る（`scenes/ai.ts`）。
- アプリ内ブラウザのおすすめのサイトなど、外のページは開かない。

## 写真を足す・直す

1. `manifest.ts` に、ファイル名・章・グループ・何を写すかを足す。
2. `scenes/` のそのグループで `session.shot("<ファイル名>", { marks })` を呼ぶ。新しいグループは `scenes/index.ts` に登録する。
3. そのグループだけ流して確かめる（`--grep <グループ>`）。
4. `pnpm --filter @sigma-studio/desktop exec vitest run tests/docs-shots-manifest.test.ts` で、一覧と撮影が食い違っていないかを確かめる。

画面そのものが無くなった写真や、実際の AI との会話の写真は撮らない。`manifest.ts` で `gone` に理由と代わりにどうするかを書く。

## README の操作動画

README の「動画で見る」に載せる GIF（`docs/images/videos/`）も、同じ仕組みで撮る。撮る動画と手順は `videos.ts` にある。

```sh
pnpm --filter @sigma-studio/desktop run electron:prepare      # 済んでいれば不要
pnpm --filter @sigma-studio/desktop run docs:videos           # 全部撮る（1本ずつ順に、2分ほど）
pnpm --filter @sigma-studio/desktop run docs:videos --grep shape-menu   # 1本だけ撮り直す
pnpm --filter @sigma-studio/desktop run docs:videos:encode    # GIF にして docs/images/videos/ に置く
```

- 写真と同じく、1本ごとに新しいアプリと使い捨てのプロファイルで始め、教材は `fixtures.ts` で作り、時刻をずらす。共有とログインは IPC の答えを差し替え、外へは出ない。
- 撮るのは操作の部分だけ（`page.screencast.start` から `stop` まで）。準備の画面は映らない。動画は `tmp/docs-videos/<名前>.webm` に出る。
- 動画にはマウスの矢印が映らないので、`drawPointer` が画面に矢印とクリックの輪を描く。矢印は `glide` で手の速さで動かす。
- OS の保存ダイアログやクリップボードには触れない。PDF は「出力する」のボタンの上で止め、招待リンクはコピーボタンの上で止める。
- GIF にするには PATH 上の ffmpeg が要る（Playwright 同梱の ffmpeg は webm しか書けない）。幅 1200px・10 コマ/秒・128 色にし、1本 2 MB を超えたら止まる。

GitHub は、リポジトリに置いた mp4 を README の中で再生しない（再生されるのは Web 画面からアップロードした動画だけ）。リリースの資産は版ごとに置き場所が変わるので、README から指し続けられない。そのため、README と一緒に版で管理できる GIF をリポジトリに置いている。
