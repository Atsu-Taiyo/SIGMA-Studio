---
name: verify-sigma-studio
description: SIGMA Studio のデスクトップ版 (Electron) とブラウザ版を、利用者と同じ操作 (クリック・入力・メニュー・保存・再起動) で動かし、保存されたファイルや出力した PDF まで確かめて証拠を残す手順と道具。PR の変更が実際のアプリで動くことを示すとき、不具合を実アプリで再現するとき、「実際に動かして確かめて」「アプリで確認して」と言われたときに使う。単体テストや e2e spec を書くだけの作業には使わない。
---

# SIGMA Studio を利用者と同じ操作で確かめる

このスキルは、手元のチェックアウトのアプリを使い捨てのデータで起動し、ボタンの名前や役割で操作し、画面・保存データ・PDF を証拠として残す。道具は `scripts/sigma-verify.mjs` (ファイルへの書き込みはすべて `scripts/own-files.mjs` を通す) で、中身は既存の e2e と同じ Playwright (`@playwright/test` の Electron / Chromium 起動) を使う。新しい依存は足していない。

対象の画面ごとの手順は [機能マップ](features/README.md) にある。確かめる前に、該当する機能のファイルを読む。変更パスから手順・関連テストを探すときは [検査索引](feature-map/README.md) を使える。索引は計画用で、操作や合格の証拠にはならない。

## 前提

- コマンドはリポジトリ直下で実行する。Node は `.mise.toml` の 24 系を使うので、`mise exec -- node ...` で呼ぶ。以下では次の関数を前提にする。

  ```sh
  sv() { mise exec -- node .agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs "$@"; }
  ```

- 1回の確認を「run」と呼ぶ。`--run <名前>` (または環境変数 `SIGMA_VERIFY_RUN`) で区別し、省略すると `default`。名前は英数字で始め、英数字・`.`・`-`・`_` だけを使う (`..` やパスは受け付けない)。run ごとにデータ・ポート・証拠のフォルダが分かれるので、複数の run を同時に動かせる。
- `sv help` で全コマンドと引数が出る。

## pstack を使った保存の検証

このリポジトリでは [pstack 0.15.51 の検証手順](https://github.com/cursor/plugins/blob/21fd23b108e61ccfbc99f48a07a3168dbec8e052/pstack/docs/guide/06-verify-and-ship.md) に沿い、次の3スキルを同じコミットから無改変で取り込む。[MIT ライセンス](../pstack-LICENSE)と一緒に管理し、`node --test scripts/verify-pstack-save.test.mjs` が Git blob ID をオフラインで照合する。これは開発用の選択導入で、利用者のアプリへの組み込み、Cursor 全体の導入、自動マージではない。

- [実物で確かめる](../principle-prove-it-works/SKILL.md): 編集後の表示、保存先、開き直した表示を別々に観測する。
- [利用者から見える振る舞いを検査する](../principle-test-behavior-not-implementation/SKILL.md): 期待値は入力から決める。両方の画面が同じ編集を落としたら、互いに一致していても不合格。題名にだけある文字を本文に期待する対照実験も行う。
- [計測チェックリスト](../benchmark-checklist/SKILL.md): 大量教材の検索・保存などを比較するときは、処理した件数・結果・エラー・負荷を残し、同条件で各5回以上交互に計測する。中央値と範囲、律速、実操作への影響が不明なら高速化とは言わない。

```sh
# Node 24、pnpm install 済み、Playwright Chromium が使えるチェックアウトで
pnpm --filter @sigma-studio/desktop run electron:prepare
pnpm run verify:pstack
```

対象は [新規作成・保存・ブラウザ再読み込み](features/create-save-reopen.md) のみ。既存の静的ビルドをループバックで配り、使い捨ての Chromium で実行する。新規教材に題名と本文を入力し、保存表示を待つ。再読み込み前後に選択中のタブ・表示中の本文・IndexedDB の台帳と本文を確かめる。最後に意図した文字不一致でのみ失敗すること、正しい本文なら通ること、`doctor` と後片付けを確かめる。出力先は毎回異なる `tmp/verify/<run>/evidence/`。終了コードと `proof.json` の判定、保存版、対象外の範囲、操作ログ・画像・ARIA のハッシュを確認する。ビルド自体の出自までは証明しないため、別の変更を試すときは必ず作り直す。

**この結果で未検証の項目を通さない。** Electron の再起動は下記の `restart` と `saved`、[共同編集](features/shared-editing.md) は全員の意図と各端末・保存先の照合、[PDF](features/pdf-export.md) は同じ版の出力で確認する。ページずれ・ちらつきには操作中の連続した記録が必要で、前後の画像だけでは不足する。

## Launch (起動)

デスクトップ版は配布版と同じ静的ビルドで確かめる (開発サーバー経由だと、起動時に渡した教材が二重に開かれて編集の検証が崩れることがある)。

```sh
pnpm --filter @sigma-studio/desktop run electron:prepare   # 初回と、ソースを変えたあと (2〜3分)
sv launch --run proof                                       # 起動して、使える状態まで待つ (10〜20秒)
```

- 準備完了の判定: `window.desktopAPI.storage` が使え、起動スプラッシュが消え、本文エディタ・開けなかった教材の案内・クラッシュ画面のどれかが表示されたとき。空のデータから始めると「無題の教材」が1つ開いた編集画面になる。
- データは `tmp/verify/<run>/profile` (アプリの `SIGMA_STUDIO_USER_DATA_DIR`)。`launch` は profile を作ったときに、この run が作ったという印 `profile/.sigma-verify-owner.json` (run 名と合言葉) を置き、同じ合言葉を run の記録にも書く。すでに profile があるときは、印の run 名と合言葉の両方が run の記録と一致するときだけ使う。印が無い・別の run の印・合言葉が記録と違う・記録が無い、のどれでも、`launch` は (`--fresh` でも) 起動せず、何も書かない。使い続ける profile の中に、別の場所へのリンク (Chromium のロック用の `SingletonLock` など、アプリの AI エージェント Codex が `data/codex-agent-home/tmp/arg0*/codex-arg0*/` に置く自分自身へのリンク `apply_patch`・`applypatch`・`codex-linux-sandbox` は除く。どちらもリンクを通して書くことはない) や、profile の外にも名前があるファイル (ハードリンク) があれば、アプリがそこを通して外へ書くので起動しない (`--fresh` で作り直すか、自分でどける)。アプリや開発サーバーを起動する経路 (`launch`・`restart`・ブラウザ版の `next dev`) は、どれも起動の直前に同じ検査 (`checkBeforeStart`) を通る。profile の持ち主と中身、アプリがダウンロードを置く `evidence/downloads`、ブラウザ版なら `next dev` がこのチェックアウトに書く唯一のファイル `apps/desktop/next-env.d.ts` (リンク・ハードリンクでないこと、中身が Next.js の書く形のままであること。手で足した行があると `next dev` がファイルごと書き直して消すので起動しない。足した型は別の `.d.ts` に移す) を確かめ、どれかが外へ通じていれば起動しない。ブラウザ版の `next dev` は、ビルドの出力と読む tsconfig を profile の中の `next-dev/` に置く (`apps/desktop/.next` と `tsconfig.json` には書かない。`next.config.ts` が環境変数 `SIGMA_VERIFY_NEXT_DIR` で出力先を切り替える)。そのため profile の中身として起動のたびに確かめられ、`stop` で profile と一緒に消える。`restart` はアプリを閉じる前にも確かめるので、断ったときはアプリが動いたまま残る。初回だけ `data/settings.json` に `uiLocale` を書き、表示言語を日本語に固定する (`--locale en` で英語)。機能マップの名前は日本語表示が前提。
- アプリが「ダウンロード」フォルダに書くもの (画像・動画の出力、アプリ内ブラウザのダウンロード) は、利用者のダウンロードフォルダではなく `evidence/downloads/` に入る。
- 共有サーバー・ログインの接続先は空にして起動する。実際の共有教材には触れない。共有の検証は [共有教材の編集](features/shared-editing.md) を見る。
- macOS を含む自動検証では、ウィンドウを表示せずバックグラウンドで起動する (`SIGMA_BACKGROUND_TEST=1`・`show: false`・macOS accessory policy + Dock 非表示・CDP フォーカスエミュレーション)。作業中のウィンドウからフォーカスを奪わない。配布版 `Sigma Studio.app` を直接検証する場合も、`open -a` で前面起動せず、バイナリへ `--headless`（または `SIGMA_HEADLESS=1`）と `--remote-debugging-port=<port>` を渡してバックグラウンド起動する（例: `SIGMA_HEADLESS=1 SIGMA_STUDIO_USER_DATA_DIR=<tmp> "Sigma Studio.app/Contents/MacOS/Sigma Studio" --headless --remote-debugging-port=<port>`）。見ながら確かめたいときだけ `--show`（または `SIGMA_SHOW_WINDOW=1`）を使う。
- そのほかの起動方法:
  - `--open <file.sigma>` (複数可): Finder でファイルを開いたのと同じく、起動時に教材を渡す。
  - `--fresh`: この run が作った古い profile (印と記録が一致するもの) を消してから起動する。合わなければ消さずに止まる。
  - `--dev-url http://127.0.0.1:<port>`: 自分で起動した開発サーバーを読む (ホットリロードの確認用)。
  - `--surface web`: ブラウザ版。このチェックアウトで `next dev` を空きポートに起動し、Chromium で開く (初回のコンパイルで30〜60秒)。教材はブラウザの保存領域に入る。ビルドの出力は run ごとなので、同じチェックアウトでふつうの `next dev` が動いていても起動できる (初回のコンパイルは毎回の run で一からになる)。

## Doctor (動かしてよいかの点検)

何かおかしいと思ったら、まずこれを実行する。読み取りだけで、何も変えない。

```sh
sv doctor --run proof
```

確かめる項目: run の記録がある / 操作役のプロセスが生きていて、この run の合言葉で応答する / アプリのプロセスがこの run で起動したもの / 画面がこのチェックアウトの `apps/desktop/out` を表示している / アプリの版が `apps/desktop/package.json` と一致 / アプリのデータがこの run の使い捨てフォルダ / 静的ビルドがどのソースより新しい / スプラッシュが消えている / クラッシュ画面が出ていない / 画面側で捕まえていないエラーが起きていない。最後の行が `HEALTHY` なら操作してよい。`UNHEALTHY` なら NG の行を直す (ビルドが古いなら `electron:prepare` してから `sv restart`、プロセスが無いなら `sv stop` してから `sv launch`)。

## Drive (操作)

`sv assert --selector ".page-flow .ProseMirror" --nth 0 --text "本文"` は指定した要素内の文字列を検査する。ほかの要素指定がない `--text` は検索条件 (`/正規表現/` も可)。この場合、検査の指定がなければ表示を確かめる。非表示は `--hidden`、不在は `--count 0`。セレクタだけでは検査にならないためエラーにする。

画面の要素は、座標ではなく役割と名前で指す。まず `snapshot` で今の画面の役割と名前を見て、それを引数に使う。

```sh
sv snapshot                                         # 画面全体の ARIA ツリー
sv snapshot --within 'role=dialog[name="出力する"]'
sv click --role button --name 新規教材 --exact
sv fill --role textbox --name 教材タイトル --value "検証 二次関数の演習"
sv click --selector ".page-flow .ProseMirror" --nth 0
sv type --text "放物線 y=x^2 の頂点を求めよ。"      # 本物のキー入力
sv press --key ControlOrMeta+c                      # macOS では ⌘、それ以外では Ctrl
sv hover --role menuitem --name 表示 --exact
sv drag --selector ".overlay-canvas-editor.inserting" --from 200,300 --to 360,400
sv wait --role dialog --name PDFを保存しました --timeout 60000
sv assert --role tab --name "検証 二次関数の演習" --visible
sv read --selector ".page-flow .ProseMirror" --nth 0
```

- 要素の指し方 (1つ選ぶ): `--role R --name N` / `--testid T` / `--label L` / `--placeholder P` / `--text T` / `--selector <Playwright のセレクタ>`。`--name` と `--text` は `/正規表現/` も書ける。補助: `--exact` (完全一致)、`--nth i` (複数あるときの i 番目)、`--within <セレクタ>` (その中だけを探す)。
- 同じ名前の要素が2つ以上あると、操作は止まって候補を表示する。`--nth` か `--within` で絞る。
- `read` と `snapshot` は今の状態をすぐ読む (待たない)。「こうなったはず」の確認には、条件が満たされるまで待つ `assert` (既定 15 秒、`--timeout`) か `wait` を使う。再起動や画面の切り替えの直後に `read` すると、描画の前の状態を読むことがある。
- クリック系: `click` `dblclick` `rightclick` `hover` `focus` `check`。`--modifiers Shift,ControlOrMeta`、要素内の位置は `--position x,y`。
- 起動直後や操作中に出るお知らせ (GitHub の Star のお願い・使い方の案内) は、`apps/desktop/tests/electron/session-prompts.ts` と同じ規則で自動的に閉じる。
- アプリの終了と再起動: `sv restart` は利用者が終了したのと同じ流れでアプリを閉じ、同じデータで起動し直す。保存の検証は必ずこれを通す。
- OS のファイル選択ダイアログだけは Playwright で操作できないので差し替える。

  ```sh
  sv dialog --save evidence:pdf/export.pdf          # 次の「保存」ダイアログはこのパスを返す
  sv dialog --open /path/a.sigma,/path/b.png        # 「開く」ダイアログはこれらを返す
  sv dialog --cancel                                # キャンセルを返す
  sv dialog --save evidence:pdf/export.pdf --focus-return   # 閉じたときに Windows と同じくウィンドウへフォーカスを戻す (#549)
  sv dialog --calls                                 # アプリがダイアログに渡したタイトル・既定の名前・拡張子
  sv dialog --reset                                 # 本物のダイアログに戻す
  ```

  差し替えは main プロセスの `dialog.showSaveDialog` / `showOpenDialog` だけで、アプリ内のダイアログは本物のまま。`restart` で元に戻るので、再起動のあとはもう一度設定する。
- 外部サービスの代わり: 問題ライブラリはログインした共有アカウントが要るので、`sv run .agents/skills/verify-sigma-studio/scripts/stub-problem-library.mjs` で main プロセスの `problems:*` の受け口だけを差し替える ([問題ライブラリ](features/problem-library.md))。
- まとまった手順は ESM のスクリプトにして `sv run <script.mjs> [--arg k=v]` で流せる。`export default async ({ app, browser, page, expect, locate, evidence, log, args }) => { ... }` の形で、`app` は Playwright の ElectronApplication、`page` は教材のウィンドウ、`evidence(name)` は証拠フォルダ内のパス。
- `sv eval --js <式>` (画面側) と `sv main --js <式>` (main プロセス、`electron` を受け取る) は、状態を読むためだけに使う。利用者の操作の代わりに内部の関数を呼んで「動いた」とは言わない。

## Evidence (証拠)

証拠はすべて `tmp/verify/<run>/evidence/` に残り、`sv stop` のあとも消えない (`tmp/` は git の対象外)。

- `commands.log`: 実行したコマンドと結果の要約が時刻つきで自動で残る。操作の順番の証拠になる。
- `logs/`: `driver.log` (操作役)、`main-process.log` (アプリの main プロセスの標準出力)、`renderer-console.log` (画面側のコンソールと捕まえていないエラー)。ブラウザ版は `web-dev-server.log` も。
- 自分で残すもの: `sv screenshot --out <名前>.png [--within <セレクタ>] [--full]`、`sv snapshot --out <名前>.aria.yml`。名前は証拠フォルダからの相対パスで、`..` や絶対パスで外へ出る名前は断る (`pdf --render`・`dialog --save evidence:`・`run` の `evidence()` も同じ)。`sv dialog --save <パス>` は、答えるパスそのものではなく、アプリが実際に書く名前をすべて確かめる (PDF の出力は末尾が `.pdf` でなければ `.pdf` を、TeX の出力は `.zip` でなければ `.zip` を付けて書くので、`report` と答えると `report`・`report.pdf`・`report.zip` のすべて。`scripts/app-save-names.mjs`)。証拠フォルダの中を指すなら書き方 (`evidence:<名前>` かふつうのパス) にかかわらず同じ確認を通し、外を指すならまだ無い名前だけ受け付ける (差し替えたダイアログは上書きの確認をしないため)。設定したときだけでなく、アプリがダイアログを開いて答える時点でも同じ確認をやり直す。そのあいだに外の名前にファイルができていたら、答えずにキャンセルを返す (アプリは何も書かない)。理由は `sv dialog --calls` の `refused` に出る。ログ (`commands.log`・`logs/`) も含め、リンクを通しては書かず、外にも名前があるファイル (ハードリンク) にも書かない。
- 保存の第二の見方: `sv saved` はディスク上の `profile/data/library.json` と `documents/*.sigmadoc.json` を直接読み (この run の印がある profile だけ)、教材ごとの題名・ワークスペース・版・ブロックの種類と数・図形の数・本文の文字を出す。アプリを通さないので、画面の表示と独立した証拠になる。`--file <fileId> --json` で文書全体も出る。
- PDF: `sv pdf --file <path> [--render <名前>]` はページ数・用紙の大きさ・各ページの文字・フォント (名前・種類・埋め込みの有無) を出し、`--render` で各ページを PNG にする。

証拠の基準:

- 利用者がたどる経路を実際に操作する。内部の関数・テスト専用の入口・保存データの直接書き換えで「できた」ことにしない。前提のデータを作るために API を使った場合は、そう書く。
- 操作とその結果の状態の両方を残す。最後の画面だけでは足りない (`commands.log` と、操作の前後のスクリーンショットや snapshot)。
- 見た目だけでなく副作用を確かめる: 保存は `sv saved` と `sv restart` のあとの画面、PDF は `sv pdf` とページ画像、ファイル選択は `sv dialog --calls`。
- 差し替えてよいのは、本番でも外部と切り分けられている境目だけ (OS のファイル選択、問題ライブラリや共有サーバーとの通信)。どこを差し替えたかを報告に書く。
- 確かめられなかったことは、試したコマンドと満たせなかった前提を書いて「未確認」と報告する。別の経路で確かめたものを、その経路で確かめたとは書かない。
- PR に載せるときは、証拠のパスではなく、何を操作して何を見たかを文で書き、必要なスクリーンショットだけを添える。

## Cleanup (後片付け)

```sh
sv stop --run proof          # アプリを利用者と同じ流れで終了し、操作役を止め、profile を消す
sv stop --run proof --keep-profile   # データを残して調べたいとき
sv runs                      # run の一覧と状態
```

- `launch` が起動するプロセス (操作役・アプリ・ブラウザ版の開発サーバー) は、環境変数 `SIGMA_VERIFY_OWNER=<run>:<合言葉>` を持つ。記録には番号と起動時刻を残す。`stop` はまず操作役に終了を頼み、操作役が自分で起動したものを閉じる。それでも生きているプロセスは、起動時刻が記録と同じ (番号が別のプロセスに使い回されていない) で、この起動の `SIGMA_VERIFY_OWNER` を持つときだけ止める。確かめられないもの (Windows、前の版の記録を含む) は止めず、結果の `leftRunning` に番号を出す。プロセス名で止めない。別の SIGMA Studio は利用者のもの。一度 `stop` した run では何も止めない。
- run の記録 (`state.json`) に書かれた run 名が、指定した run 名と違う (別の run のフォルダから写した、名前を変えたなど) か書かれていないときは、`stop`・`launch`・`doctor` などどのコマンドもその記録を使わず、何も止めず、何も消さずに止まる。`runs` では `refused` と出る。
- 消すのは `tmp/verify/<run>/profile` だけで、それも本物のフォルダで、中の印の run 名がこの run、合言葉が run の記録と一致するときだけ。それ以外 (印が無い、別の run の印、合言葉が違う、前の版で作った profile、リンク) は消さず、結果の `profile` に `kept: not made by this run` と出る。前の版で作った profile は要らなければ自分で消す。記録の無い run では何も消さない。`tmp`・`tmp/verify`・`tmp/verify/<run>`・その下の `evidence` のどれかが別の場所へのリンクなら、その run のコマンドは動かない。
- 証拠フォルダは消さない。要らなくなったら `tmp/verify/<run>` ごと手で消す。
- ブラウザ版の `next dev` は追跡対象の `apps/desktop/next-env.d.ts` を起動時に書き換える（`./.next/types/` が、この run の `profile/next-dev/dist/dev/types/` を指す行になる。`stop` で profile を消すと、戻さないかぎり存在しない場所を指したままになる）。`stop` はこのファイルを書き戻さない。開発サーバーの書き換えと人の編集を見分けられないため。起動前と違えば、結果の `nextEnv` に `changed since launch and left as is` と出るので、`git diff -- apps/desktop/next-env.d.ts` を見て、開発サーバーの行だけなら自分で戻す。人の編集が混じっていたら触らない。
- 途中で失敗したときも、毎回 `sv stop` を実行してから次を試す。起動に失敗した run でも、自分で作った印つきの profile だけを消す。

## 気をつけること

- コピー&ペーストは OS の本物のクリップボードを使うので、確認中に手元のクリップボードは上書きされる。
- `sigma-verify.mjs` を書き換えたら、動いている操作役は古いままなので `sv stop` → `sv launch` で読み直す (`restart` はアプリだけを起動し直す)。
- 保存は自動保存。状態表示が「このPCに自動保存済み」になってから `sv saved` を見る。何も書いていない新規教材は、終了時に片付けられて残らない。
- 1つの run の操作は順番に1つずつ送る。同じ run に並行して操作を送らない。

## 道具

| ファイル | 役割 |
| --- | --- |
| `scripts/sigma-verify.mjs` | 起動・点検・操作・証拠・後片付けのすべて。`sv help` で使い方。 |
| `scripts/own-files.mjs` | ファイルを書く・追記する・フォルダを作る・消す処理のすべて。書く先が `tmp/verify` の中で、途中のフォルダがどれも本物のフォルダ (リンクでない) であることを確かめ、リンクを通さずに開き、開いたあとで外にも名前があるファイル (ハードリンク) なら書かずに閉じる。ほかのスクリプトは node:fs の書き込み系を使わない (検査が import と require を構文として読んで確かめる)。 |
| `scripts/app-save-names.mjs` | 保存ダイアログの答えに対して、アプリが実際に書くファイル名の一覧 (PDF は `.pdf`、TeX は `.zip` を付ける)。検査がアプリ側の `apps/desktop/electron/pdf-file-path.ts`・`tex-file-path.ts` と同じ答えで突き合わせる。 |
| `scripts/stub-problem-library.mjs` | `sv run` で使う。問題ライブラリの受け口だけを、検証用の問題2件を返すものに差し替える。 |
| `fixtures/missing-application-font.sigma` | この PC に無いアプリ内フォントを使う教材 (別の PC で作られた教材の代わり)。`sv launch --open` で渡す。 |

機能マップを直したり増やしたりしたら、[features/README.md](features/README.md) の索引も更新する。マップは「このアプリで確かめるべき利用者の経路」の正本で、1つの入口だけを確かめた証明は、マップが挙げるほかの入口については何も言っていない。
