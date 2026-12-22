# 画面を Figma に取り込む

アプリの画面と公式テンプレートの紙面を、Figma の層（文字・箱・線画）として取り込むための道具。画面が変わったら記録し直して、もう一度送る。検査ではないので、`pnpm test` や CI には入っていない（形の検査だけが `tests/figma-capture.test.ts` にある）。

写真の場面は使い方ガイドの `tests/docs-shots/` と同じものを使う。ガイドに無い画面だけ `scenes.ts` に足している。

## 1. 記録する

リポジトリ直下で:

```sh
pnpm --filter @sigma-studio/desktop run electron:prepare                  # 配布版と同じ静的ビルド（済んでいれば不要）
pnpm --filter @sigma-studio/desktop run figma:record                      # 全部（約15分）
pnpm --filter @sigma-studio/desktop run figma:record --grep 'settings$'   # グループを指定
```

`tmp/figma-capture/`（git の対象外。`SIGMA_FIGMA_CAPTURE_DIR` で変えられる）に、画面ごとに次が出る。

| ファイル | 中身 |
| --- | --- |
| `<名前>.png` | 実物の写真。Figma の見た目と見比べる |
| `<名前>.json` | Figma に送る層 |
| `<名前>.lines.json` | 折り返した文字の、行ごとの位置 |
| `<名前>.meta.json` | 題とグループ。`hash` が同じものは同じ画面 |

途中で止まったグループは、そのときの画面が `_failures/` に残る。

記録だけでは何も送らない。初回だけ、Figma が配る取り込み用のスクリプトを `mcp.figma.com` から読む。

## 2. 送る

1. Figma の MCP の `generate_figma_design` に、ファイルの `fileKey` と置くページの `nodeId` を渡し、取り込み用の ID を1つもらう。ID は1回しか使えず、断られても使い切りになる。
2. ID と、1枚にまとめる画面の名前を渡す。画面の題とソースの場所は `inventory.mjs` から上に書き込まれる。

   ```sh
   cd apps/desktop
   node tests/figma-capture/submit.mjs <ID> "設定" ed-app-settings ed-shortcuts ed-ai-settings
   ```

3. 同じ ID で `generate_figma_design` をもう一度呼び、終わったことを確かめる。

無料プラン（Starter）では、1ファイルのページは3枚まで、読み取り系の道具は月に数えるほどしか使えない。`generate_figma_design` はその回数に入らない（[公式の説明](https://developers.figma.com/docs/figma-mcp-server/plans-access-and-permissions/)）。1枚に多くの画面をまとめると、IDも呼び出しも少なくて済む。

## Figma に合わせて変えていること

アプリは変えず、送る前の層だけを `layers.mjs` で直している。

- 数式は、字形を1つの線画にする（KaTeX の書体は Figma に無い）。
- 囲み文字や数式が混ざる行は、部品を1つずつ実物の位置に置く。
- 番号つきのリストは、番号を文字にする。
- 矢印の先とホワイトボードの点は、ふつうの線画に描き直す（`marker` と繰り返しのグラデーションは受け付けられない）。
- 後ろをぼかす効果は外す。

画面の文字は Inter で出る（アプリは OS の書体を使う）ので、字の幅が実物と少し違う。写真を正とする。

## 外に出さないもの

送るのは、見本の教材と見本の名前だけ。使い捨てのプロファイルで起動し、共有とAIの答えは差し替えている（`tests/docs-shots/README.md` の「外へ出ないようにしていること」）。場面を足すときも、実際の教材、名前、メールアドレス、この PC のパスを写さない。

## 画面を足す

1. `scenes.ts` に場面を足し、`take("<名前>", "<題>")` を呼ぶ。
2. `inventory.mjs` に、領域・題・描いているファイルを足す。撮れない画面は `NOT_RECORDED` に理由を書く。
3. `pnpm --filter @sigma-studio/desktop exec vitest run tests/figma-capture.test.ts` で、一覧と場面が食い違っていないかを確かめる。

`foundations.ts` は基礎の見本帳（色・文字・余白・角丸・影・アイコン）。`:root` の値、`DESIGN.md` の文字の表、CSS に書かれた値、使っているアイコンを読んで描くので、値が変わったら記録し直すだけでよい。

## 変数と部品

Figma の「1 基礎」「2 部品」のページに、コードの値とつないだ変数、文字スタイル、影のスタイル、部品がある。値の正はいつもコードで、Figma を先に変えない。

- 「CSS の変数」: 名前の最後の部分が CSS の変数名と同じ（`面/surface-muted` は `var(--surface-muted)`）。ほかの変数を指すだけの変数（`--accent` など）は、Figma でも別名にしてある。
- 「部品に書かれた値」: CSS の変数が無く、部品の CSS や `DESIGN.md` に直に書かれた値。触れたときの色、高さ、アイコンの大きさ。
- 「文字」: `DESIGN.md` の文字の大きさと太さ。

アプリの UI は OS の書体で出るので、Figma では Inter で代えている。

### ずれを確かめる

`controls.css`、`palette.css`、`DESIGN.md`、`components/ui/` のどれかで値を変えたら、次の順に確かめる。

1. Figma の値を書き出す。次の命令が出すスクリプトを Figma の MCP の `use_figma` で実行し（読むだけで何も変えない）、返った JSON をファイルに置く。

   ```sh
   cd apps/desktop
   node tests/figma-capture/tokens.mjs read-script
   ```

2. コードと比べる。違いを1行ずつ出し、違いがあれば終了コードが 1 になる。

   ```sh
   node tests/figma-capture/tokens.mjs compare <書き出した JSON>
   ```

3. 「値が違う」は、Figma の変数をコードの値に直す。部品は変数につないであるので、一緒に変わる。変数を足したり名前を変えたりしたときは、先に `tokens.mjs` の `CSS` か `WRITTEN` に書く。`WRITTEN` の文がコードから消えると、比べる前に止まって場所を知らせる。

見るのは、変数の値・別名・CSS の名前・使える場面、文字スタイル、影。部品の形や余白の割り当ては見ないので、部品の CSS を変えたときは Figma の部品と見比べる。
