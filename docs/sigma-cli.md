# 手元の教材と共有教材を CLI（macOS / Linux）から操作する

利用者向けの手順（`sigma.cjs` の入手、手元の教材の作成と検査、PDF の書き出し、共有教材の検索、コマンド一覧）は、Web の使い方ガイドの [「CLI の使い方とコマンド一覧」](https://sigma.chocoschools.com/docs/cli/) にあります。AI エージェントへ URL 1 本で自動導入させたい場合はリポジトリ直下の **[`CLI.md`](../CLI.md)** を渡してください。この文書はエージェントと開発者向けに、各コマンドの細かな使い方と、配布・互換の決まりをまとめます。

## 配布版を導入・更新する

CLI を**実行する環境**（Mac、Linux、エージェントの VM など）では、[`apps/desktop/cli/install-sigma.sh`](../apps/desktop/cli/install-sigma.sh) に `--latest`（または `--tag <tag>`）を渡すだけで、GitHub Releases（`v*` と CLI 単独リリース `cli-v*` のうち最大バージョン）から `sigma.cjs` と SHA-256 を取得・照合して原子的に配置し、必要なヘッドレス Chromium まで整えられます。

```sh
curl -fsSL https://raw.githubusercontent.com/Atsu-Taiyo/SIGMA-Studio/main/apps/desktop/cli/install-sigma.sh | sh -s -- --latest ./sigma.cjs
# 特定の版を指定する場合
curl -fsSL https://raw.githubusercontent.com/Atsu-Taiyo/SIGMA-Studio/main/apps/desktop/cli/install-sigma.sh | sh -s -- --tag cli-v0.2026.941 ./sigma.cjs
```

手動で URL と SHA-256 を明示して導入する場合は、ガイドの [CLI の章](https://sigma.chocoschools.com/docs/cli/) または [公式 Releases](https://github.com/Atsu-Taiyo/SIGMA-Studio/releases) の **Assets** にある `sigma.cjs` と SHA-256 を使います（「Source code」は CLI の配布ファイルではありません）。`install-sigma.sh` はダウンロードした一時ファイルの SHA-256 が一致してから、既存の通常ファイル `sigma.cjs` を同じディレクトリ内で原子的に置き換えます。不一致や配置失敗なら旧版を残します。リンクやディレクトリは置き換えません。

照合が済んだら、エージェントが使う前に次を確かめます。

```sh
node sigma.cjs --version
node sigma.cjs doctor --verify-chromium
node sigma.cjs skill print
node sigma.cjs skill list
```

Chromium の起動確認で止まったときは[環境の準備](#環境の準備)を参照し、起動を確認してからスキルを読みます。版と設定を確認してから、この検証済みファイルを利用する場所に切り替えます（別 VM や別パスも `node /実際のパス/sigma.cjs --version` で確認）。配布済み CLI の同梱スキルと `help <command>` を、その版で実行できる機能の目安にします。このページには開発中の main の機能も含みます。

共有教材を使う場合は、まずトークン不要の `node sigma.cjs check-server` で接続先との互換を確認し、次に安全にトークンを設定して `node sigma.cjs status` でそのトークンの範囲を確認してください。互換と編集権限は別です。手元の `.sigma` だけならこの2コマンドとトークンは不要です。

## iPad のノートを選んで共有し、変更を比較する

iCloud Drive の `.sigma` はそのまま `local` コマンドで扱えます。手書きのある SigmaDoc 2.1 には、この変更を含むアプリと CLI を使います。dots に渡す場合だけ、共有する時点の控えを別名で保管し、その控えから共有教材を作ります。`create` は本文、画像、手書き、テープの下の内容を含む文書全体を送ります。

```sh
node sigma.cjs local check current.sigma
cp -n current.sigma base.sigma
node sigma.cjs create "積分のノート" --from base.sigma
```

控えは毎回新しい名前を使い、既にある場合はそこで止めます。編集後は共有先の fileId を使って次のように取り込みます。ローカルに返却ファイルがある場合は fileId の代わりに `returned.sigma` を渡せます。

```sh
node sigma.cjs notebook-review base.sigma current.sigma "$FILE_ID" review.sigma
node sigma.cjs local check review.sigma
```

`notebook-review` は共有時点の控え、今のノート、返却版を比較して別ファイルに書き出します。原本と共有先は変更しません。同じ文書 ID のファイルだけを対象にし、既存の出力ファイルは上書きしません。`reviewRequired` が真の場合は `report` にある競合箇所を確認します。詳しくは [iPad 版](../apps/ipad/README.md) を参照してください。

## 手元の .sigma を作る

`local` は指定したファイルやディレクトリだけを扱います。ログイン、トークン、接続先の設定、アプリの起動は不要です。紙面を出すときは表示部品を同梱した CLI とインストール済みの Chromium を使います。

この版が知らない種類の図がある場合、`local read`、`local check`、`local preview`、`local pdf` の結果からはその図が抜けます。`data.warnings` を確認してください。書き込みは `--allow-loss` を付けても `UNSUPPORTED_FIGURES` で止まります。原本を編集するには、その図に対応した版に更新してください。

アプリでも[読み取り専用で開きます](images/unsupported-figures/read-only.png)。表示できない図を除いた写しでよければ、[確認画面](images/unsupported-figures/confirm-copy.png)で「図を除いてコピー」を選ぶと編集できます。

| 作業 | 利用する機能 | 手元での操作 |
| --- | --- | --- |
| 段落、数式、リスト、段組、帯、枠を組む | アプリの新規作成と SigmaDoc、公開編集ツール | `local create`、`local call` |
| 図や増減表を置く | MCP のグラフ、立体、図形、表、SVG | `local tools insert_table` などで入力を確認 |
| 本文の一覧と部分の読み書き | 共有教材と同じ MCP と下書き検証 | `local read`、`get_document_outline`、`get_blocks`、`edit_text`、`organize_blocks` |
| 手元の `.sigma` を探す・整理する | ディレクトリ内の `.sigma` の一覧・検索・整理 | `local list`、`local search`、`local organize` |
| 紙面を撮り、ファイルに残す | 確定した PageCanvas と PDF 出力セッション | `local pdf`、`local preview` |
| 形式や数式を調べる | アプリのスキーマ、ID、数式の検査 | `local check` で問題があれば終了コード 1 |

```sh
node sigma.cjs local create lesson.sigma --title 二次関数
node sigma.cjs local read lesson.sigma --full
node sigma.cjs local tools insert_content
# 123 の部分を直前の data.file.revision に置き換えます。
node sigma.cjs local call lesson.sigma insert_content --input '{"expectedRevision":123,"targetId":"END_OF_DOCUMENT","content":{"format":"markdown","markdown":"関数 $y=x^2$ を考える。"}}'
node sigma.cjs local check lesson.sigma
node sigma.cjs local preview lesson.sigma --png-dir pages --pdf lesson.pdf
node sigma.cjs local pdf lesson.sigma student.pdf --output-profile student
```

既存の SigmaDoc JSON から始める場合は `local create lesson.sigma --input-file source.json` を使います。新規作成は同名ファイルがあれば止まります。教材に使う画像はファイル内に埋め込みます。外部の保管先からは取得しません。

### 手元の .sigma を一覧・検索する

`local list <directory> [--recursive]` は指定したディレクトリの `.sigma` ファイルを列挙し、`local search <directory> <query> [--recursive] [--scope all|problems]` はその中の教材を検索します。どちらもログイン・トークン・通信は使わず、ファイルを書き換えません。リンクはたどらず、`.sigma` 以外のファイルは対象にしません。`--recursive` を付けたときだけサブディレクトリを調べます。

```sh
node sigma.cjs local list lessons --recursive
node sigma.cjs local search lessons "二次関数" --recursive
node sigma.cjs local search lessons "頂点" --scope problems
```

結果の `data.files`（`list`）または `data.documents`（`search`）には、指定ディレクトリからの相対パス `relativePath`、`local read` にそのまま渡せる絶対パス `readPath`、題名 `title`、`fileId`、`revision`、`updatedAt` などが入ります。`search` は題名と本文を検索し、`--scope problems` では問題ブロックだけを対象にします（既定は `all`）。各文書の `matches` には、一致した場所 `blockId`・`blockType`・`areaPath`・`field` と抜粋 `excerpt` が入ります。`count` は返した件数、`totalMatchingDocuments` は一致した文書数、`truncated` は上限で一部を省略したかどうかです。

#### 手元の .sigma を整理する

`local organize <root> mkdir|rename|move|copy|delete <source> [destination] [--dry-run] [--yes]` は指定したルートの下でディレクトリと `.sigma` を整理します。`source` と `destination` は `<root>` からの相対パスで、`destination` は移動先・複製先の完全なパスです。扱えるのはディレクトリと `.sigma` ファイルだけで、リンクや `.sigma` 以外のファイルが混ざったディレクトリは拒否します。移動・複製でも題名と元のバイト列はそのまま保ちます。

`--dry-run` を付けると変更せず、`data.entries` に変更前後のパスを返し、`data.counts` と `data.collisions` は `data` の別項目として返します。`data.applied` は `false` になります。`--yes` を付けても `--dry-run` は上書きされません。`delete` を実行するときは、`--dry-run` で対象を確認して利用者の許可を得てから `--yes` を付けます。`mkdir` と `delete` は `destination` を取りません。

```sh
node sigma.cjs local organize lessons mkdir units --dry-run
node sigma.cjs local organize lessons rename units/01.sigma units/関数.sigma
node sigma.cjs local organize lessons move units/関数.sigma archive/関数.sigma
node sigma.cjs local organize lessons copy archive/関数.sigma units/関数-控え.sigma
node sigma.cjs local organize lessons delete units --dry-run
```

読めなかった項目は `data.skipped` に `{ relativePath, reason, message? }` として入り、`data.counts` に `files`・`matched`（`search` のみ）・`skipped` と理由別の `outsideLinks`・`links`・`unreadable`・`unsupported` が入ります。`outside-link` は指定ディレクトリの外を指すリンク、`link` はその他のリンク、`unreadable` は読み取り・JSON・SigmaDoc 形式の失敗、`unsupported` はこの版が扱えない図を含む教材です。リンクはディレクトリでもたどらず、外側のファイルを一覧や検索に含めません。

`local call <file.sigma> <tool> --input-file input.json` は共有教材の公開ツールと同じ入力を受け取ります。fileId を省くとパスから補います。編集は検証した下書きをその場で保存します。`--dry-run` なら下書きを返すだけです。削除には利用者の許可と `--yes` が必要です。revision はパスと内容で決まり、連番ではありません。競合したら `local read` で読み直してください。

### 作成日時と更新日時

`local read` などの `data.file` では、教材そのものの作成日時と最後に保存した日時を分けます。

- `createdAtSource: "local-id"`：この版から `local create` で白紙の教材を作ると、`docId`（`doc_local_` と [UUIDv7](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.7)）に作成時刻がミリ秒単位で入ります。`createdAt` はその UTC 時刻です。ID を共有すると作成日時も伝わります。端末の時計に基づく値で、証明書ではありません。
- `createdAtSource: "unknown"`：従来の教材や他の形式の ID からは作成日時を推定しません。従来の ISO 文字列型を保つため `createdAt` は `1970-01-01T00:00:00.000Z` になります。台帳では不明として扱い、作成順の集計から外してください。旧 CLI の出力に `createdAtSource` がない場合も、作成日時は確認できません。
- `updatedAt` は教材内の更新日時です。CLI で編集を保存すると変わります。値のない教材は従来どおり上記の不明値になります。

ファイル名の変更、ファイルの複製、`local create --input-file` では元の `docId` と日時を引き継ぎます。別のパスでは `fileId` と `revision` が変わるため、編集前に読み直してください。インポート日時やコピー日時を作成日時にはしません。旧版でも同じ SigmaDoc 2.0 として読み書きでき、既存教材の ID は変えません。

### ファイルの保存と競合

既存のファイルは同じディレクトリに書き終えてから入れ替えます。リンクは編集できません。元の所有者、グループ、アクセス権、拡張属性を引き継げない場合や、排他ロックが使えない場所では、CLI は編集を保存しません。アプリはロック非対応の場所でも、元のファイルの内容と実体を照合し、属性を引き継いでから置き換えます。

`local call` で編集している間に SIGHUP・SIGINT・SIGTERM を受けると、置き換え前なら元の教材を残して中断します。ハードリンクを作れない USB メモリなどでも新規作成はできます。中断すると指定した名前で空のファイルや作成途中の教材が残ることがあります。保存先のファイルは自動で削除しません。開いて内容を確かめ、不要な場合だけ削除してください。

この版のアプリは取り込み後すぐに元ファイルを閉じ、取り込んだウィンドウを閉じるまで一時フォルダに使用中の印を残します。CLI は同じ一時フォルダに印があれば保存を止めます。アプリの「SigmaDocファイルを保存」と CLI は同じ排他ロックを使います。印やロックを使えない環境、旧版や他のエディタとは同時に編集しないでください。アプリの「過去の版」は手元のファイルには適用されません。

配布版で `insert_graph3d` と `update_graph3d` を保存するときは、紙面用の静止画を作るために Chromium が必要です。`--dry-run` では静止画を作りません。薄い部分に穴があく、何も写らない部分があるなど、教材のとおりの静止画にならない図は、静止画を付けずに保存し、理由をすべて `warnings` で知らせます。更新のときは前の静止画も外します。

### 表紙を除いて柱とページ番号を入れる

`local tools update_page_layout` の入力に `header`・`footer` がある版で使えます。`local read lesson.sigma --full` で直前の `data.file.revision` と `pageLayout` を確認し、次の例の 123 をその版に替えて `layout.json` に保存します。

```json
{
  "expectedRevision": 123,
  "pageNumberStart": 0,
  "header": { "enabled": true, "text": "数学III　{title}", "align": "right", "showOnFirstPage": false, "heightMm": 9, "offsetMm": 5 },
  "footer": { "enabled": true, "text": "{page}/{total}", "align": "center", "showOnFirstPage": false }
}
```

```sh
node sigma.cjs local call lesson.sigma update_page_layout --input-file layout.json --dry-run
# 変更先と差分を確認してから同じ入力で保存
node sigma.cjs local call lesson.sigma update_page_layout --input-file layout.json
node sigma.cjs local read lesson.sigma --full
node sigma.cjs local preview lesson.sigma --png-dir pages-with-numbers --pdf numbered.pdf
```

3枚なら表紙に柱と番号は出ず、次の2枚に教材名と「1/2」「2/2」が出ます。`pageNumberStart` は0〜9999の整数、既定の1に戻すと表紙も数えます。`{total}` は最後の表示番号です。初頁の判定は常に紙面の1枚目です。紙端からの距離＋高さが余白を超えるときは、同じ入力で `marginsMm.top` または `marginsMm.bottom` を広げます。長い柱の折り返しは実際の紙面で確認してください。

`enabled:false` は文字と図を残して非表示にし、`text:""` は指定した文字だけを消します。共通の `blocks` が複数なら変更対象の段落・見出しの `blockId`、`children` が複数なら文字の `runIndex`（数式も含めた配列の0始まり）を帯の中に指定します。数式、図、ページ専用の文は置換しません。共有教材でも同じ入力に `fileId` を加え、`check-server` で互換を確認してから `call update_page_layout` を使います。

### 最初に用紙と授業プリントの型を選ぶ

```sh
node sigma.cjs local create memo.sigma --paper-size A5
node sigma.cjs local create exercise.sigma --title 二次関数 --paper-size B5 --template classroom-thirds
node sigma.cjs local create answer.sigma --paper-size B4 --template classroom-columns
node sigma.cjs local create custom.sigma --paper-size 170.5x241.7
```

`--paper-size` だけなら白紙です。指定がなければ従来どおり A4 縦の白紙です。授業プリントを選ぶと、「見通し」「解答」「検算」の記入用紙から始めます。

| 型 | 規格名を指定したときの向き・既定の紙 | 本文の並び方 |
| --- | --- | --- |
| `classroom-thirds` | 縦・A4 | 一段の本文幅いっぱいに、上・中・下の順で同じ高さの問題枠を3つ。枠の間は4 mm、各見出しは10 mm、端数調整用に下に約1 mmを残します。 |
| `classroom-columns` | 横・B4 | 細い縦罫で区切った左右3段組。左から読み、2問目と3問目の前で改段します。独立した固定枠ではありません。 |

規格名は A3・A4・A5・B4・B5（B 系列は JIS、B5 は 182 × 257 mm）。A5 は既存のアプリでも開けるよう、148 × 210 mm（横なら 210 × 148 mm）の `custom` として保存します。別寸法は幅と高さを mm 単位で、`x` または `×` で区切ります。各辺 70～1000 mm。型を選ぶ場合は短辺 100 mm 以上・長辺 148 mm 以上で、その型と同じ向きにします。寸法を自動で入れ替えません。規格名と寸法の重複、向きの違い、`--input-file` との併用は保存前に止まります。

`classroom-thirds` と `classroom-columns` は `--paper-size` に合わせて枠高さや段組みを動的生成します。これに加えて、`template list` に並ぶ**公式テンプレート9種**（ID `official_template_*` または短縮キー `guided_examples`・`stepped_examples`・`keypoint_examples`・`kyotsu_test`・`todai`・`kyodai`・`english_reading`・`english_grammar`・`english_writing`）と、**ユーザー登録テンプレート**（ID または一意な名前）も `--template` に指定できます。公式・ユーザーテンプレートは自身の用紙設計を使うため、`--paper-size` とは併用できません。共有する場合は、手元で検品してから `create 教材名 --from exercise.sigma` を使います。

```sh
node sigma.cjs local create exam.sigma --template todai --title 数学演習
```

### デザインテンプレートを一覧・参照・登録する（`template`）

ログイン不要・オフラインで、公式テンプレート9種・ユーザー登録テンプレート・CLI 組込2種（`classroom-thirds` / `classroom-columns`）を横断参照し、手元の `.sigma` 教材をテンプレートとして登録・更新・改名・削除できます。

```sh
node sigma.cjs template list
node sigma.cjs template list --source official
node sigma.cjs template show guided_examples
node sigma.cjs template show todai --png-dir ./tpl-preview
node sigma.cjs template show kyotsu_test --full
node sigma.cjs template save lesson.sigma --name 週テストB5 --dry-run
node sigma.cjs template save lesson.sigma --name 週テストB5
node sigma.cjs template save revised.sigma --update <templateId>
node sigma.cjs template rename <templateId> --name 週テストB5改訂版
node sigma.cjs template delete <templateId> --yes
```

- **参照出力（`template show`）**: 既定で AI がスタイルをそのまま参考にできる `data.design`（用紙・余白・段組・柱とノンブルの揃えと文字サイズ・使用フォントと文字サイズ分布・色パレット・問題枠・囲み枠の `styleId` と `frame`・リスト番号形式・余白リズム）、`data.outline`（トップレベル骨格）、`data.sampleBlocks`（代表ブロック JSON、`--sample-blocks <n>` で件数調整）、`data.usage.pageLayoutPatch`（`update_page_layout` 用パッチ。`preset:"custom"` 時は `customSizeMm` を使用）、公式部品一覧 `data.materialParts` を返します。`--full` で完全な `SigmaDocument` JSON、`--png-dir <dir>` で SIGMA の実レンダラーによる紙面プレビュー画像を書き出せます（`--output-profile` 省略時の既定は公式テンプレが `teacher`、ユーザー・CLI 組込テンプレが `student` で、デスクトップのテンプレートギャラリーと一致します）。
- **保存先とデスクトップ版との共有**: `--templates-dir <dir>` ＞ 環境変数 `SIGMA_STUDIO_USER_DATA_DIR` ＞ デスクトップ版 `<userData>`（`data/library.json` または `data/templates.json` があるとき自動共有）＞ CLI 単体環境（Linux VM 等では `${XDG_CONFIG_HOME:-~/.config}/sigma`）の順に解決し、`<dir>/data/templates.json` を排他ロックつきで読み書きします。空の `--templates-dir`・シンボリックリンク・不正形式のテンプレート ID は拒否されます。デスクトップ版と共有している場合、`--workspace` を省くと `library.json` のアクティブなワークスペース ID を自動で選び、`library.json` に無い `--workspace` や `--update` と `--workspace` の併用は拒否します。サムネイルは `templates.json` には保存せず、アプリ側で自動描画されます。
- **保護ルール**: 公式テンプレート（`official_template_*`）と CLI 組込2種は更新・改名・削除できません。`template delete` は `--yes` を付けるまで削除せず確認結果だけを返します。`template save` はスキーマ・未知図形・欠落・`getDocumentIssues` を検証します。未変更行や改名時の未知フィールドはそのまま保持され、重複 ID がある場合は何も書き換えずに拒否します。

**編集と検品**：`local read exercise.sigma --full` で `data.document.content` の各問題の ID を調べます。`edit_problem` の `action:"update"` で見出しは `lead`、本文は `prompt` を別々に差し替えられます。省略した側は残ります。図表は本文を決めてから段落の ID に固定します。解答欄の記入指示と模範解答は別です。後者は生徒版に出ないよう `solution` に入れます。

縦3分割は作成時の用紙に合わせた**最小高**です。後で用紙や内容を変えても文字や枠を自動で縮めません。長文や解説は後続の枠を押し下げ、次の段やページに続くことがあります。1枚で配る場合は、終了コードだけでなく `data.pageCount` が 1 であること、数式の右端や図表が切れていないことを配布する版で確かめます。

```sh
node sigma.cjs local check exercise.sigma --paper --output-profile student
node sigma.cjs local preview exercise.sigma --output-profile student --pdf exercise.pdf --png-dir exercise-pages
```

### 数学プリントの書体を役割別に揃える

教材を組み終えたら、手元の `.sigma` にだけ `local typography` を明示して使えます。新規作成時の既定値やほかの教材は変わりません。書体の指定先は次のとおりです。

新しく作る教材は `textbook` を使います。手引きの「よい紙面」の書体（本文・図・表が TeX の明朝、見出しと番号がゴシック）に加えて、大きさの指定がない文字と数式に、題 18pt・節の見出し 12pt・本文と表 10.5pt・ヘッダーとフッター 9pt を付けます。付けた数は `data.typography.sizedRuns` です。ほかの2つは書体だけを変えます。

| 役割 | 対象 | `juku-print` | `tex-print` |
| --- | --- | --- | --- |
| `body` | 問題・解答を含む段落、リストの本文 | Noto Serif JP | 欧文・数字は KaTeX_Main、和文は Noto Serif JP |
| `heading` | 見出し、囲みの題と副題 | M PLUS 1p | 同左 |
| `number` | 表示する問題番号 | M PLUS 1p | 同左 |
| `figure` | 図の文字・吹き出し（グラフに付く編集可能なテキストも含む） | M PLUS 1p | 同左 |
| `table` | 表のセルの文字・増減の矢印につく文字 | M PLUS 1p | 同左 |

すべて同梱の書体です。数式の TeX と書式、表の計算式、コード、セクションの帯、画像・立体の中の文字は変えません。ヘッダー・フッターは `textbook` だけが変えます。非表示またはロックされた図形とその配下も対象外です。指定済みの文字の大きさ、太さ、色、参照はそのままです。講師用と生徒用は同じ原本から出すため、書体の変更は解答・ヒントにも及びます。

```sh
node sigma.cjs local typography lesson.sigma juku-print --dry-run --paper
# 123 を上の data.file.revision に置き換えます。
node sigma.cjs local typography lesson.sigma juku-print --revision 123
node sigma.cjs local preview lesson.sigma --png-dir pages-after --pdf lesson-after.pdf
```

`--dry-run` は保存せず、`data.wouldChange` と、変更するブロック・図形の ID（`data.typography.changedIds`）を返します。`data.typography.targets` は役割ごとの指定候補、変更件数（`changed`）、既に一致（`matching`）、別の指定を保持（`preserved`）、最初に保持した箇所（`firstPreserved`）です。件数の単位は文字列の区間または問題番号です。数式は `math.runs`、対象外の図形と表の計算式は `skippedShapes` と `formulaCells` に数えます。

`--dry-run --paper` では変更案を実際に組み、`local check --paper` と同じく、残った文字欠けを `data.missingGlyphs` に、同梱書体で補った箇所を `data.fontFallbacks` に返します。これらは発生したときだけ付きます。保存時は `--paper` を外します。紙面の検査だけでは行末や添字の読みやすさまでは分からないので、最後に PDF も原寸で確かめます。

既定の `replace:"keep"` は文字や親の問題・囲み・セルにある個別指定を残します。以前のプリセットなど、SIGMA の標準スタックだけを切り替えたいときは `replace:"bundled"` を選びます。独自の書体はどちらでも残ります。本文だけを切り替える例です。保存時も同じ `--input` を指定します。

```sh
node sigma.cjs local typography lesson.sigma tex-print --input '{"roles":["body"],"replace":"bundled"}' --dry-run
```

### 小問や手順を編集できるリストにする

問題は `edit_problem` の作成時に `edit.frame.enabled` を true にします。小問は `prompt` に `listType:"ordered"`、`markerStyle:"paren"` のリストを置き、解答は `solution` の先頭に見出しを入れます。編集画面の区分名は印刷されません。`node sigma.cjs skill print` の冒頭に入力例があります。

鉄則や手順を丸数字で並べるなら、丸数字を段落に書き込まず、`insert_content` の `content` を `{"format":"blocks","blocks":[…]}` にして、次のブロックを `blocks` 配列に入れます。問題の中なら `edit_problem` の `edit.prompt` / `edit.solution` 配列に入れます。項目の文に番号を重ねず、途中番号から始めるときだけ `start` を指定します。

```json
{"type":"list","listType":"ordered","markerStyle":"circled","start":3,"items":[
  {"runs":["係数 ",{"type":"math","tex":"a"}," の符号を確かめる。"]},
  {"runs":["頂点と対称軸を記録する。"]}
]}
```

これで紙面の③④と、編集できる2つのリスト項目ができます。式番号や文中の参照「……①」「① より」はリストではありません。行頭の参照は `{"type":"paragraph","runs":["① より、…"]}` とし、番号付きリストに変換しません。v0.555.0 の Markdown では `① `（半角空白）はリストとして解釈されますが、`①　`（全角空白）や空白なしは段落のままです。飛び番号を1つのリストにまとめると連番になります。①と③を維持するにはリストを分け、後者を `start:3` で始めます。

保存後は `local read lesson.sigma --full`（共有なら `read "$file_id" --full`）で `type:"list"`・`listType`・`markerStyle`・`start`・`items` を確認し、別に SIGMA の PDF で番号と本文を目視します。

### 図を置き、紙面を確かめる

式を含む段落の例は `{"type":"paragraph","runs":["方程式 ",{"type":"math","tex":"x+2=5"}," を解け。"]}` です。`local check` は通常の文字で書かれた式の候補を `data.warnings` に返します。警告だけなら終了コードは 0 です。`id` は本文ブロック、`offset` はブロック内の UTF-16 単位の位置（先頭は 0、数式は 1 文字分）、`text` は該当箇所です。`--paper` では判明したページ番号も付きます。記号を含む識別子や単位も候補になることがあります。文脈を見て判断してください。

文字から別の教材へのリンク（アプリの `@` と同じ参照）は、`edit_text` の `format_inline` で、付けたい文字だけに付けます。文字とほかの書式は変わりません。外すときは `"reference":null` です。

```json
{"edit":{"action":"patch","operations":[{"op":"format_inline",
  "target":{"type":"text","blockId":"段落ID","text":"鉄則1"},
  "style":{"reference":{"kind":"document","id":"リンク先の教材の fileId"}}}]}}
```

共有教材どうしなら、`id` には `list` が返すリンク先の `fileId` を書きます。共有ライブラリの番号（`catalog_…`）に直して保存するので、どの端末の誰が開いても同じ教材を指します。文を書き換えるとき、前の文と先頭から同じ文字、末尾から同じ文字の参照と書式は、書かなくても残ります。その間の文字にあった参照は、新しい文字に `reference` を書かなければ、その文字を示して止まり、教材は変わりません。外してよいときだけ、`discardFormatting:true` を付けて送り直します。間の文字の太字などの書式では止まらず、返事の `message` に「消えた書式: 太字の「…」。」と出ます。同じ教材への参照を別の文字に付け替えたときは、「リンクを付け替えました: 「鉄則」→「ヒント」。」と出ます。段落や図形を丸ごと消したときも、一緒に消えた参照と書式が `message` に出ます。くわしい決まりは [mcp-local-app.md](mcp-local-app.md) にあります。

図表の余白は見出しや段落に `spaceAfterPx` で指定できます（最大 400 px）。図表の `targetId` にその段落 ID を指定し、座標は省略します。余白は `edit_text` で `edit:{"action":"update","blockId":"段落ID","spaceAfterPx":220}` のように調整できます。手元の段組みは `local tools update_column_layout` で入力を確認し、`scope:"blocks"` で解説の連続した段落を指定します。

図の置き場にする段落の ID は `local read lesson.sigma --full` で調べます。`local tools` で `insert_graph`、`insert_graph3d`、`insert_table`、`insert_svg_image` の入力を確認し、本文に固定してから位置を測ります。画像ファイルには PNG、JPEG、WebP を使えます。`local fit` は下余白のある見出しや段落に既定の位置で置いた図表を、文字や軸ラベルと重ならないように移動します。手動で位置を調整した図表は固定先からの距離を保ちます。

```sh
node sigma.cjs local image lesson.sigma figure.png --revision 123 --input '{"targetId":"p1","w":160}'
# 直前の操作が返した版に置き換えます。
node sigma.cjs local fit lesson.sigma --revision 456
node sigma.cjs local check lesson.sigma --paper
node sigma.cjs local preview lesson.sigma --png-dir before
# 本文を直した後、変化したページだけを別のフォルダに保存します。
node sigma.cjs local preview lesson.sigma --png-dir changed --compare-dir before
node sigma.cjs local preview lesson.sigma --flow-width 1280 --png-dir wide
node sigma.cjs local preview lesson.sigma --flow-width 360 --png-dir narrow
node sigma.cjs local preview lesson.sigma --flow-width 360 --output-profile student --png-dir narrow-student
```

`fit` は教員用の確定紙面から本文に固定した図の座標を読み、連動する図の位置と一緒に保存します。本文に固定していない図の配置や、必要な余白は自動で決まりません。

`check --paper` は確定紙面を測り、問題があれば終了コード 1 と `data.issues` を返します。`code` は形式・数式・空欄・切れ・はみ出し・重なり・画像・参照切れの種類、`page` は 1 から始まるページ番号、`id` は対象の ID、`otherId` は相手の ID です。描画前の形式エラーなど場所が分からない場合があります。図表の下に続く行が重なるとき、`additionalSpacePx` は固定先の段落の `spaceAfterPx` に足す量の目安です。次の段やページへ続く段落・囲みは、それぞれの段・ページに見えている行だけを検査します。検査は文字列や図の矩形に基づくため、意図した重なりや空行も指摘することがあります。図の内部の線や文字がすべて読めるかは PNG で確認してください。


`local lint` は `.sigma`（またはディレクトリ内の `.sigma`）を読み取り専用で検査します。ログインも書き込みも行わず、各ファイルの `revisionBefore` と `revisionAfter` は同じ値、`unchanged` は true です（単一ファイルでは `data.revisionBefore`・`data.revisionAfter`・`data.unchanged` も同じ値を返します）。既定では用語6組・記号2組、見出し枠、問題枠の余白（2〜16px）、数式書体、方針の位置、空白参照、鉄則リンク、解答末尾の「■」を検査します。`--input-file rules.json` で `consistencyRules` 形式のルールを上書きでき、`exceptions` に `{"rule":"terms","problemId":"問題ID"}` や `{"rule":"solutionEndMarker","blockId":"ブロックID"}`（`rule` は `"*"` も可）を並べた除外を指定できます。結果は `data.rules`・`data.ruleSummary`（ルール設定）・`data.exceptions`・`data.issuesByRule`（ルールごとの違反件数）・各ファイルの `relativePath`/`readPath`/`revisionBefore`/`revisionAfter`/`unchanged`/`issueCount`/`issues`（`rule`・`expected`・`actual`）/`issuesByRule`、`data.counts`（`files`・`issues`・`filesWithIssues` と `skipped` の内訳）、`data.skipped` を返します。

```sh
node sigma.cjs local lint lesson.sigma
node sigma.cjs local lint lessons --recursive --input-file rules.json
```

```json
{
  "exceptions": [
    {"rule": "terms", "problemId": "問題ID"},
    {"rule": "solutionEndMarker", "blockId": "ブロックID"}
  ],
  "endMarker": {"enabled": true, "marker": "■"},
  "problemFramePadding": {"minPx": 2, "maxPx": 16}
}
```

`--compare-dir` は同じ出力条件で撮った全ページのフォルダを指定します。全ページを描画して PNG の内容を照合し、変わったページだけ元の番号で保存します。`data.elapsedMs` に処理時間が入ります。`--flow-width` は viewer の流し表示を 240〜4096 px 幅で撮ります。紙面と同じく教材の出力設定（既定は teacher、指定は student / teacher / answerBook）で、対象の本文とその段落に固定した図を絞り込んでから撮ります。生徒用で解答を出さないときは、教材の student 設定も確認してください。結果の `data.flowWidth`、`data.outputProfile`、`data.file.revision` で同じ版の画像かを照合できます。流し表示は PNG のみで、紙面用の `--pdf` や `--compare-dir` とは別に実行します。サイトのヘッダーや独自の CSS は含みません。出力先には空か新しいフォルダを指定します。

紙面の `local preview` と `local pdf` は `data.timingsMs` に準備（setup）、Chromium 起動と初期設定（launch）、最初の表示部品の読み込み（load）、紙面の確定（layout）、PDF と画像の出力（output）の時間を返します。Chromium の起動と各表示画面の読み込み期限はそれぞれ既定で 180 秒です。低速な環境では `SIGMA_PDF_LOAD_TIMEOUT_MS` に 60000〜900000 の整数をミリ秒で設定できます。全処理の合計時間や、組版が確定しない場合の期限は別です。

### 見ながら直す（`--review`）

```sh
node sigma.cjs local preview lesson.sigma --review review   # 1回目: 全ページ
# 教材を直す
node sigma.cjs local preview lesson.sigma --review review   # 2回目: 前の回から変わった所だけ
# 共有教材。今の版なら fileId、反映前の下書きならそのファイル。共有教材は変えません。
node sigma.cjs preview <fileId> --review review
node sigma.cjs preview draft.json --review review
```

同じコマンドを繰り返すと、`review/round-1`・`round-2` … に次を保存します。

| ファイル | 中身 |
| --- | --- |
| `sheet.png` | 全ページの縮小を1枚に並べた一覧（毎回） |
| `page-N.png` | 原寸のページ。余白の赤い番号は `data.review.marks` の `mark` で、`id` がブロックか図の ID。2回目からは変わったページだけ |
| `diff-N.png` | 前の回（左）と今（右）。変わった所を囲む |
| `material.json` | その回の教材。次の回の比較に使う。教材の内容なので、フォルダごと共有先に置かない |

`data.design` は紙面で数えた書体・大きさ・色・空きの種類、ページごとの囲みの数と下の空き（`emptyBottomPercent`）です。`notes` には手引きの「よい紙面」の目安を外れたものが `code`（`fonts`・`sizes`・`colors`・`boxes`・`nested-box`・`spacing`・`tight-formula`・`empty-page`・`orphan-heading`）と場所つきで入り、`previousNotes` は前の回の件数です。目安なので、指摘があっても終了コードは 0 です。図や文字が切れているときだけ 1 になります。

途中で失敗した回は比較の相手にしません。同じ題名で作り直した教材は、ページの順で比べます。題名の違う教材のフォルダや、ほかのファイルがあるフォルダは断ります。2回目からは前の版も組み直すので、1回目よりおよそ2倍かかります。`--pdf`・`--png-dir`・`--compare-with`・`--compare-dir`・`--flow-width`・`--inspect` とは併用できません。

### 変更前と変更後の紙面を左右で比べる

例えば、1ページ目の枠の余白を直した後に、2ページ目のグラフまで動いていないかを調べます。入力は PDF ファイルではなく、手元の教材2版、または共有教材と反映前の下書きです。

```sh
# 手元の2版。変更後を先に指定します。
node sigma.cjs local preview after.sigma --compare-with before.sigma --png-dir diff --pdf after.pdf
# 共有教材。call --dry-run --draft-out draft.json の後に、書き込まずに比較します。
node sigma.cjs preview draft.json --compare-with base --png-dir review --output-profile student
```

両方を同じ Chromium・同梱フォント・出力プロファイルで、PDF と同じ確定紙面まで描画します。`--png-dir` は空または新規のフォルダが必要で、`--flow-width`・`--compare-dir` とは併用できません。左が変更前、右が変更後です。両側の差分を囲んだ `diff-<比較順>.png` を、変化のある組にだけ保存します。変更なしなら `pngFiles` は空です。`--pdf` は任意で、**変更後だけ**を通常の PDF で保存します。比較画像は校正用です。配布する PDF の全ページも別途確認してください。

結果は手元なら `data.comparison`、共有なら `comparison` です。

- `before` と `after` はページ数・寸法・版です。共有下書きには未発行の版番号を付けず `after.draftBaseRevision` を返します。版が異なると従来どおり停止します。`--allow-stale` を明示した場合は現在の共有版と、そこに下書きを重ねた結果を比べ、過去の版との比較ではないことを警告します。
- `changedPages` は変更後の修正ページ、`addedPages` は変更後の追加ページ、`removedPages` は変更前の削除ページです（1始まり）。`pages` の `beforePage`・`afterPage` で対応を読みます。存在しない側は `null` です。問題・本文・図の ID を使い、ページをまたいで繰り返す ID は対応付けに使いません。共通の ID がなければ順番で比べます。途中に1ページを差し込んだとき、後続のページ番号の変化も差分になります。
- 各組の `kind` は `unchanged`・`modified`・`added`・`removed` です。`image` は比較画像のパス、`regions` は近接した画素差をまとめた矩形です。`left`・`top`・`width`・`height` は各紙面の左上基準の CSS px で、比較画像の座標ではありません。`targetIds` はその矩形に重なる両版の問題・本文・図の ID です。編集原因を断定するものではありません。
- 比較条件の違い（用紙寸法・フォントの指定・解答などの表示設定）や別教材の比較は `warnings` に出ます。用紙が異なる場合でも、拡大縮小せずに左上を揃えます。

### 図のラベルだけを数式書体にそろえる

`local math-labels` は手元の教材の本文に置いた図を調べます。まず **保存せずに** 候補を確認します。

```sh
node sigma.cjs local math-labels lesson.sigma --dry-run
node sigma.cjs local math-labels lesson.sigma --input '{"styles":{"vertex":"roman","axis":"italic","variable":"italic"}}' --dry-run --paper
```

- `data.mathLabels.entries` は図中の文字・吹き出し、2D グラフの所有ラベル、立体の注釈・寸法の一覧です。`before`・`after` が同じでも `convertedToMath:true` なら通常の文字から編集可能な数式に変わります。`--dry-run` 中の `data.changed` は常に false、保存時に変わるかは `data.wouldChange` で分かります。
- `styles` を省略すると頂点だけを立体（ローマン体）にします。指定した場合は、記載のない役割は変更しません。各役割に `roman`（例: `\mathrm{A}_1`）、`italic`（例: `x`）、`keep` が使えます。英字1文字と簡単な添字・プライムだけを扱い、添字には書体をかけません。
- 2D の点・原点の大文字は `vertex`、軸名は `axis`、変数指定の数式と小文字の寸法は `variable` と判断します。平面図の単独の文字や立体の自由な注釈など、役割が分からないものは `status:"review"`、`reason:"ambiguous"` として残します。
- `targets` があればその一覧**だけ**が対象です。2D はグラフ本体の `ownerId` ではなく文字の `shapeId`、立体は本体の `shapeId` と `annotationId` を使います。役割を確認したものには `role` を足せます。重複・不明な ID、空の一覧では保存しません。別途 `update_graph` でグラフを編集すると所有ラベルの ID が変わる場合があるため、一覧を取り直してください。

例えば次を `labels.json` に保存し、ID を実際の一覧から置き換えます。

```json
{
  "styles": {"vertex":"roman","axis":"italic","variable":"italic"},
  "targets": [
    {"shapeId":"triangle-a","role":"vertex"},
    {"shapeId":"x-axis-label"},
    {"shapeId":"solid","annotationId":"top","role":"vertex"},
    {"shapeId":"solid","annotationId":"height","role":"variable"}
  ]
}
```

```sh
node sigma.cjs local math-labels lesson.sigma --input-file labels.json --dry-run --paper
# 123 は上の data.file.revision。設定を変えずに適用します。
node sigma.cjs local math-labels lesson.sigma --input-file labels.json --revision 123
node sigma.cjs local read lesson.sigma --full
node sigma.cjs local preview lesson.sigma --output-profile student --pdf student.pdf --png-dir student
node sigma.cjs local preview lesson.sigma --output-profile teacher --pdf teacher.pdf --png-dir teacher
```

`review` は変更しなかった箇所です。ギリシャ文字・特殊記号（`unsupported-symbol`）、和文・座標・式、リンクや複雑な装飾、ロック・非表示の箇所、数式を表示できない図形の文字（`plain-only`）には書体を強制しません。画像の中身は編集しません。`generatedAxes` はアプリが自動表示する x・y・z 軸名を持つ立体の ID です。軸名自体は編集できません。

`--paper` は変更案を SIGMA の印刷面で検査します。図の中の重なりや書体の違いまでは保証しません。保存後は両方の PDF とページ画像で、特に添字・ギリシャ文字の欠け、点や線との重なり、位置ずれを確認してください。

### 実験器具とひな形

「挿入」→「実験装置」と同じ一覧から器具やひな形を名前で挿入します。中和滴定、水の電気分解、ダニエル電池、蒸留、気体の発生と水上置換の5つのひな形があります。単体の器具も `name` に「ビーカー」などを指定して挿入できます。

```sh
node sigma.cjs local call lesson.sigma search_apparatus --input '{"query":"滴定"}'
node sigma.cjs local read lesson.sigma
# 123 は直前の data.file.revision に置き換えます。
node sigma.cjs local call lesson.sigma insert_apparatus --input '{"targetId":"END_OF_DOCUMENT","expectedRevision":123,"name":"中和滴定","scale":0.8}'
```

共有教材では `call` で同じツールを使い、`fileId` も渡します。挿入には編集権限が必要です。挿入したグループは通常の図形編集で移動・拡大縮小・色変更・グループ解除ができます。

### 構造式を探して入れる

手元の教材と共有教材で同じ4つのツールを使えます。共有教材では、編集権限と書き込み可能なトークンが必要です。0.553.0 以前のアプリでは構造式を読めず、手元の教材を保存し直すと図が失われるおそれがあります。受け取る人も 0.554.0 以降に更新してください。

```sh
node sigma.cjs local tools insert_chemical_structure
node sigma.cjs local call lesson.sigma search_chemical_structures --input '{"query":"石炭酸"}'
node sigma.cjs local read lesson.sigma
# 123 は直前の data.file.revision に置き換えます。
node sigma.cjs local call lesson.sigma insert_chemical_structure --input '{"targetId":"END_OF_DOCUMENT","expectedRevision":123,"templateId":"phenol"}'
node sigma.cjs local call lesson.sigma get_document_outline
# shapeId は overlayShapes の ID、456 は挿入後の revision に置き換えます。
node sigma.cjs local call lesson.sigma get_chemical_structure --input '{"shapeId":"ai_shape_…"}'
node sigma.cjs local call lesson.sigma update_chemical_structure --input '{"shapeId":"ai_shape_…","expectedRevision":456,"query":"サリチル酸"}'
```

`query` は物質名・別名・分子式で検索します。検索では部分一致も返します。挿入・更新は完全一致が1件の場合だけ実行します。例えば `C2H6O` はエタノールとジメチルエーテルを区別できません。`error.details.candidates` から表記も確かめて `templateId` を指定し直してください。

辞書にない分子は `spec` と照合用の `formula` を渡します。次は臭素の例です。下の内容を `bromine.json` に保存し、版を合わせて `node sigma.cjs local call lesson.sigma insert_chemical_structure --input-file bromine.json --dry-run` で確認します。保存するときは `--dry-run` を外します。

```json
{
  "expectedRevision": 123, "targetId": "END_OF_DOCUMENT", "formula": "Br2",
  "spec": {
    "version": 1, "width": 150, "height": 60,
    "nodes": [{"key":"a","label":"Br","x":30,"y":30},{"key":"b","label":"Br","x":120,"y":30}],
    "bonds": [{"key":"ab","from":"a","to":"b","order":1}]
  }
}
```

- 座標は図の左上から右、下へ数えた px です。各部品の `key` は図の中で重複しないようにします。結合の `order` は 1～3、骨格の炭素は空の `label` です。表示寸法の `w`・`h` は図全体に効きます。
- 分子式の電荷は別の `charge` に書きます（省略時 0）。例えばアンモニウムイオンは `"formula":"NH4","charge":1` です。図には対応する電荷を原子かイオンのかっこに1回だけ付けます。高分子は繰り返し単位1つの組成で照合します。
- 電子の点は原子の `electrons` の `top`・`right`・`bottom`・`left` に 0～2 を指定します。同じ行か列の 44 px 以内の相手と共有する電子対は片側にだけ2個置き、結合線を重ねません。不対電子が1個ある中性の原子だけ、`"radicals":["a"]` のようにキーを指定できます。
- 更新は `shapeId` を指定し、読み取った `spec` 全体を修正して `formula` とともに渡します。1つの分子・イオン・繰り返し単位が対象です。未対応の元素・原子団や反応図は保存しません。検査は組成・電荷・原子価・つながりを対象とし、異性体や立体配置の正しさは判定しません。

## 共有教材を扱う

`sigma.cjs` は Sigma Studio で共有した教材を共同編集サーバー経由で扱います。Mac や Linux VM から、教材の読み書き・適用前プレビュー・PDF 出力を行えます。編集はサーバーに反映され、利用者のアプリに同期されます。変更を戻すときはアプリの「過去の版」を使います。

### 共有教材とフォルダの一覧を読む

`list` はトークンで見える共有カタログの一覧です。本文も、手元の `.sigma` も読みません。`data.overview.overview` に `workspaces[]`・`folders[]`・`files[]` が入ります。`--workspace <id>` は教材とフォルダをワークスペースに絞ります。フォルダの ID には `folders[].id`、ワークスペースには `workspaces[].id`、教材を読むときは `files[].fileId` を使います。`nodeId` はカタログ上のノードの ID で、`read` 用の `fileId` とは別です。

```sh
node sigma.cjs list
node sigma.cjs list --workspace "$workspace_id"
node sigma.cjs read "$file_id" --full
```

`workspace_id` と `file_id` は一覧で調べた値です。`files[].folderId` と `folders[].parentFolderId` でツリーをたどれます。v0.557.0 以降は `list --folder <id>`（`--recursive` で子孫も）で、本文を取得せずにフォルダ内の題名と ID を一覧できます。v0.556.0 以前の `list` に `--folder` はなく、本文検索をフォルダで絞る `search --folder` を使います。共有一覧の `revision:0` は本文未読を示す値で、編集の `expectedRevision` には使わず、直前の `read` の `data.file.revision` を使います。

### 共有教材を検索する

`search <query> [--workspace <id>] [--folder <id>] [--recursive] [--scope all|problems] [--limit <1-20>] [--cursor <nextCursor>] [--exclude-file-id <fileId>] [--progress]` は、トークンの範囲にある共有教材の題名・本文を横断検索します。`--scope problems` では問題だけを対象にします。`--folder` はそのフォルダ直下、`--recursive` を足すとサブフォルダも対象にします（`--recursive` は `--folder` と一緒にだけ使えます）。`--workspace` と `--folder` は同時に指定でき、フォルダがそのワークスペースに無ければ `NOT_FOUND` です。`--exclude-file-id` で指定した教材を結果から除きます。`--limit` は 1〜20（既定 8）です。

```sh
node sigma.cjs search "二次関数"
node sigma.cjs search "頂点" --scope problems --folder <folderId> --recursive --limit 20
node sigma.cjs search "二次関数" --limit 20 --cursor <nextCursor> --progress
```

結果は `data` に `query`・`scope`・`limit`・`documents`・`totalMatchingDocuments`・`truncated`・`hasMore`・`scanned`・`total`・`unread`・`errors` を返します。各文書（`data.documents[]`）には `workspaceId`・`folderId`・`fileId`・`title`・`updatedAt`・`score` と、一致箇所の `matches[]`（`blockId`・`blockType`・`areaPath`・`field`・`excerpt`）が入ります。`fileId` はそのまま `read` に渡せます。続きがあるときは `data.nextCursor` が返るので、同じ検索条件のまま `--cursor <nextCursor>` に渡して次のページを取得します。検索条件や対象の教材が変わるとカーソルは無効になります。読めなかった教材は検索全体を止めず、`data.errors[]` に `fileId`・`title`・`code`・`message` で入り、`data.unread` がその件数になります。`--progress` を付けると進捗を stderr にだけ書き出し、stdout の JSON は変わりません。search で使わないオプションは無視せず `INVALID_INPUT` で失敗します。

### 共有先に新しく作る

対応サーバーに接続し、アプリで「読み取りと編集」と「新しい教材とフォルダの作成を許可する」を選んで発行したトークンを使います。既存の編集トークンは作成権限を持ちません。`status` で `canCreate` を確認します。未対応のサーバーでは `AGENT_CREATION_UNSUPPORTED` が返ります。

```sh
node sigma.cjs create 二次関数 --parent <共有フォルダまたはワークスペースのノードID>
node sigma.cjs create 解説 --from lesson.sigma --parent <共有先のノードID>
node sigma.cjs create-folder 数学 --parent <共有先のノードID>
node sigma.cjs read <返されたfileId>
```

範囲を限定していないトークンでは、教材の `--parent` を省いて本人の直下に作れます。フォルダには共有先が必要です。題名は前後の空白を除いて 1〜240 字です。画像を埋め込んだ教材は画像を先に送り、題名を合わせてから本文を確定します。画像は 1 件 20 MiB、本文は JSON と Yjs それぞれ 16 MiB までです。`mcp` では `create_shared_document` と `create_shared_folder` を使います。入力は `title`、`parentId`、任意の `operationId` で、教材の内容は `document` に SigmaDoc JSON で渡せます。

途中で切れた場合は同じトークン、状態ディレクトリ、入力で再実行してください。最初の送信前に操作 ID を保存し、確定済みなら同じ教材の ID を返します。予約の有効期間は 1 時間です。期限切れをサーバーが明示した場合だけ、新しい ID で一度やり直します。同じ内容の別教材が必要なときだけ、新しい UUID を `--operation-id` に指定します。別の端末でも同じ操作を再開するには、初回から同じ状態ディレクトリを保持してください。

作成上限は本人の合計で UTC の各分 10 件、各日 100 件です。再送は件数に含みません。作成上限や予約中の無料枠で待つ必要がある場合は `error.details.retryAt` が再開時刻です。確定済みの教材で無料枠が埋まった場合は `retryable` が false になるため、`nextAction` を確認してください。

### 紙面を組んで検品する（B5・全幅＋局所2段）

公式スキル `sigma-page-layout`・`sigma-problem-authoring`・`sigma-body-authoring`・`sigma-table-editing`・`sigma-graph-editing` に従い、B5 の全幅の問題とタイトルの下に、局所2段の本文ブロックを置けます。`update_page_layout` は `{"preset":"B5","orientation":"portrait"}`、`edit_problem` は `edit` に `action:"create"`、`frame:{"enabled":true}`、`lead`（タイトル）・`prompt` を渡し、`solution` は入れません。問題の中の解答・解説は全幅のままになり局所2段にできないため、解法は `insert_content` で問題の後ろに「解法」の見出しと解説の段落を連続したトップレベルの本文ブロックとして追加し、その連続する解法ブロックだけを `update_column_layout` の `{"scope":"blocks","columnCount":2,"blockIds":["<解法見出しID>","<解説段落ID>"]}` で局所2段にします。問題は `blockIds` に含めません。続けて答と出典をトップレベルの本文ブロックとして置き（KEY は `insert_content` の `boxBlock`（`styleId:"itembox"`、`title:"KEY"`）、出典は段落。`boxBlock` は問題の中に置けず、これらも2段に含めるなら連続するトップレベルブロックの `blockIds` に追加します）、数式の答えは、問題内なら `answerTex`、本文の段落なら `runs` の `{"type":"math","tex":"..."}` で書き、`answerText` に ASCII で書かないでください。いずれの編集ツールにも `fileId` と直前の `expectedRevision` を付けます。

増減表は `insert_table` の `kind:"variation"` を増減の段落の直下に置き、領域図は `insert_graph` を答や解説の段落（図の直前になる段落）の直下に置きます。図表の `targetId` はその直前の段落の ID にし、その段落の `spaceAfterPx`（例: `edit_text` の `edit:{"action":"update","blockId":"<段落ID>","spaceAfterPx":220}`、最大400px）で、その段落の下に図表のための余白を確保します。図表の後ろの段落ではありません。領域図は B5 の2段の段幅に収まる `w`（例: 220）にします。教材本文には生徒が読む問題・答案・解説・出典だけを入れ、作業者名・操作テストの追記・確認報告は残しません。操作テストの手順や確認結果は下書き・`--inspect` の出力・作業メモに分け、本文ブロックにしません。

紙面は `call <編集ツール> --input-file input.json --dry-run --draft-out draft.json` の下書きに対して `node sigma.cjs preview draft.json --pdf preview.pdf --png-dir ./pages` で確認します。位置・重なりは `node sigma.cjs preview draft.json --inspect` で実測でき、現在の共有教材は `node sigma.cjs call get_document_outline --input '{"fileId":"<fileId>"}' --inspect` または `node sigma.cjs call get_edit_context --input '{"fileId":"<fileId>","runId":"<runId>"}' --inspect` で実測できます。`--inspect` は `preview` と共有教材の `get_document_outline` / `get_edit_context` でだけ使え、`call` では `--dry-run`・`--draft-out` と併用できません。`--ignore-overlap <id1>,<id2>` は `--inspect` と一緒に指定し、異なる2つの ID の1組だけを対象に、その2つの `overlap` 指摘だけを除いて `ignoredOverlaps` に記録します。意図した重なり以外を隠すためには使いません。

`--inspect` の `inspection` は `coordinateSystem:"page-relative-css-px"`、`revision`、`pageCount`、`blocks`（`id`・`page`・`rect`・`column`）、`shapes`（`id`・`page`・`rect`・`column`・`anchor`）、`issues` を返します。`blocks`・`shapes` は実測値ですが、紙面の見た目・数式・表セル・軸とラベル・塗り・読み順は未確認です。全ページの縮小画像で読み順・密度・孤立見出しを、原寸で数式・表セル・図の軸とラベル・塗りを確認します。`warning` にあるとおり、重なり・見切れ・余白の最終確認は PDF またはページ PNG の目視で行います。

`preview` は下書きの `baseRevision` と現在の共有教材 revision を照合し、`baseRevision`・`currentRevision`・`revisionMatches` を返します。一致しない下書きは `REVISION_MISMATCH` で止まります（`--allow-stale` は確認用で、古い下書きを反映するためには使いません）。修正は同じ revision の下書きで直して同じ手順で再レンダーし、`revisionMatches: true` を確かめてから、現在の revision と `expectedRevision` を一致させて反映します。古い revision の下書きのまま書き込まないでください。反映後は `node sigma.cjs read <fileId>` で新しい revision を確認し、`node sigma.cjs pdf <fileId> final.pdf` の最終 PDF を承認済みの preview と全ページ見比べます。

図の位置だけを直すときは、図を消して作り直さず、`update_shape` に `shapeId` と `x`・`y`（ページ左上基準の絶対座標）だけを渡します。グラフと増減表も、ID・軸ラベル・固定先の段落を保ったまま動きます。内容を変えるときは `update_graph`・`update_table` を使います。

### 共有ライブラリを整理する・ワークスペースを作る（対応サーバーが必要）

`organize` と `create-workspace` は、共有ライブラリのフォルダや教材を整理し、新しいワークスペースを作ります。**対応するサーバーが必要で、サーバーでこの機能が有効になる前は使えません。** 未対応のサーバーでは `CATALOG_ACTIONS_UNSUPPORTED` が返ります。書き込み権限を持つトークンが必要で、読み取り専用トークンでは `CATALOG_ACTION_FORBIDDEN` で止まります。

```sh
node sigma.cjs organize rename <nodeId> --name 新しい名前 --dry-run
node sigma.cjs organize move <nodeId> --parent <parentId> --dry-run
node sigma.cjs organize copy <nodeId> --parent <parentId> --name 控え --dry-run
node sigma.cjs organize delete <nodeId> --dry-run
node sigma.cjs create-workspace 数学 --organization <organizationId> --dry-run
```

`organize <rename|move|copy|delete> <nodeId>` は、`rename` に `--name <name>`、`move` に `--parent <nodeId>`、`copy` に `--parent <nodeId>` または `--name <name>` を指定します。`delete` には `--parent` と `--name` を指定できません。`create-workspace <name>` はワークスペース名を位置引数で指定し、必要なら `--organization <id>` を付けます。`--name` は `organize`、`--organization` は `create-workspace`、`--plan` はこの2つの確認実行だけに使い、ほかのコマンドには付けられません（`INVALID_INPUT`）。

既定は変更しない計画のプレビューです。`data.planId` と `data.operationId` を確認し、必要なら利用者の許可を得てから、同じコマンドに `--yes --plan <planId> --operation-id <uuid>` を付けて反映します。`--dry-run` を付けると `--yes` があっても反映しません。`--yes` で実行するときは、プレビューで返った `planId` と `operationId` をそのまま使います。応答が失われた場合は同じ `--plan` と `--operation-id` で再実行し、サーバーの状態を確認してください。計画や結果が指定した操作と一致しない場合は `CATALOG_PLAN_MISMATCH` または `CATALOG_RECEIPT_MISMATCH` で止まります。サーバーが計画を `allowed: false` と `reason` で拒否した場合（現在は複製に `COPY_UNSUPPORTED`、組織へのワークスペース作成に `ORGANIZATION_UNSUPPORTED`）、CLI は何も変更せずに `CATALOG_ACTION_NOT_ALLOWED`（`error.details.reason`）で止まります。

### 共有教材を一括で変更する（対応サーバーが必要）

`batch plan <input.json> <dir>` は、複数の共有教材への変更をまとめて計画します。共有教材は変更せず、指定したディレクトリに計画ファイル（`plan-<planId>.json`）と教材ごとの下書き（`draft-<operationId>.json`）を作り、`data.planId`・`data.manifestFile`・`data.targets[].draftFile`・`data.diff`・`data.excluded`・`data.status` を返します。入力 JSON は次の形式です。

```json
{
  "documents": [
    {
      "fileId": "<fileId>",
      "expectedRevision": 12,
      "operations": [
        {
          "tool": "edit_text",
          "input": { "edit": { "action": "update", "targetId": "<blockId>", "text": "新しい本文" } }
        }
      ]
    }
  ]
}
```

`documents[].expectedRevision` は省略できます。指定して現在の revision と違えば、その教材は `STALE_REVISION` として `data.excluded` に入り、計画から外れます。同じ `fileId` を複数回指定できません。反映する前に、`data.targets`・`data.diff`・`data.excluded` の内容を利用者に示し、各 `draftFile` を `node sigma.cjs preview <draftFile> --pdf preview.pdf --png-dir ./pages` で確認して承認を得てから `--yes` を付けます。計画ディレクトリと下書き・計画ファイルには教材の内容が入るため、共有先や公開リポジトリに置かず、権限を絞った場所で扱ってください。

図表の固定先だけを直すときは、`operations` に `{"tool":"place_figure_after","input":{"shapeId":"<shapeId>","targetId":"<段落ID>","spaceAfterPx":320,"overlay":false}}` を入れます（`spaceAfterPx` と `overlay` は省略可）。増減表と2Dグラフだけが対象で、`shapeId` と段落 ID は保たれます。`overlay` が false（既定）なら必要な余白を自動で確保し、`overlay:true` は自動確保をしません。

`batch status <manifest.json>` は読み取り専用で、計画した操作の状態を教材ごとに返します。`batch apply <manifest.json> --yes`・`batch resume <manifest.json> --yes`・`batch undo <manifest.json> --yes` は共有教材を変更します。**変更操作と status は対応サーバーが必要で、未対応のサーバーでは `BATCH_UNSUPPORTED` で止まり、書き込みません。** `--yes` を付けたときだけ書き込み、`--dry-run` は受け付けません（計画の確認は `batch plan`、状態確認は `batch status` を使います）。`--document <fileId>`（または `operationId`）で計画内の1教材だけを対象にできます。使えるオプションは、`batch plan` では `--profile`・`--state-dir` などの共通オプションだけ、`batch apply|resume|undo|status` では `--document` と `--yes` だけです。

結果は `data.results[]` に教材ごとの `operationId`・`fileId`・`ok`・`state`・`error` を返します。一部でも失敗したときは終了コード 1 で `data.results` を返します。`state` が `unknown` のときや `BATCH_OUTCOME_UNKNOWN` のときは応答を失った可能性があるため、同じ操作を再送せず、まず `batch status <manifest.json>` で反映有無を確認してください。未反映と確定したものだけ `batch resume <manifest.json> --yes` で再開します。

```sh
node sigma.cjs batch plan batch-input.json ./batch-plan
node sigma.cjs preview ./batch-plan/draft-<operationId>.json --pdf preview.pdf --png-dir ./pages
node sigma.cjs batch status ./batch-plan/plan-<planId>.json
node sigma.cjs batch apply ./batch-plan/plan-<planId>.json --yes
node sigma.cjs batch apply ./batch-plan/plan-<planId>.json --document <fileId> --yes
node sigma.cjs batch undo ./batch-plan/plan-<planId>.json --yes
```

## 環境の準備

macOS（arm64 / x64）または Linux（x64 / arm64）と Node.js 24 が必要です。配布元が用意した `sigma.cjs` を配置するか、`install-sigma.sh` で配置します（`install-sigma.sh` は SHA-256 を検証して `sigma.cjs` を配置し、Chromium が無ければヘッドレスシェルも自動で導入します）。ソースから作る場合は、デスクトップと同じ `SIGMA_COLLABORATION_URL` を設定して、リポジトリルートで `pnpm run sigma:build` を実行します。成果物は `apps/desktop/dist-cli/sigma.cjs` です。サーバーの revision は要りません。作ったときのファイルの内容が自動で入り、それで互換を確かめます（[サーバーとの互換](#サーバーとの互換)）。

導入直後に `node sigma.cjs doctor` で Node.js 24・Chromium・PDF 表示部品・同梱フォント・同梱スキルを、`node sigma.cjs check-server` で接続先のサーバーとの互換を、どちらもトークンなしで確認できます。`doctor --verify-chromium` は実際にブラウザを起動して確認します。起動できる Chromium が見つからない場合は、既存の実行ファイルを `SIGMA_CHROMIUM` で指定するか、`node sigma.cjs setup-chromium` で導入します。

VM の secret に、アプリで発行したエージェント用トークンを `SIGMA_AGENT_TOKEN` として設定します。端末で設定する場合は `node sigma.cjs login` の標準入力へトークンを渡す方法もあります。接続を確認してから `$XDG_CONFIG_HOME/sigma/agent-token`（未設定なら `~/.config/sigma/agent-token`）に所有者専用の権限で保存します。環境変数がある場合は環境変数が優先されます。

```sh
node sigma.cjs doctor
node sigma.cjs check-server
node sigma.cjs status
node sigma.cjs skill print
node sigma.cjs skill list
node sigma.cjs list
node sigma.cjs tools read_local_document
```

ビルド時の接続先は、同名の環境変数で上書きできます。エージェント用トークンに対応する前のサーバーにつなぐと、サーバーと通信するコマンドは `AGENT_TOKENS_UNSUPPORTED`（接続先がまだ対応していない）で終了し、教材やトークンの保存には進みません。接続先には HTTPS のオリジンを指定します。HTTP はローカルテスト用のループバックで使えます。

## サーバーとの互換

共有サーバーは、アプリの文書モデルの写しで編集を検査し、教材に当てます。この写しが CLI より古いと、CLI が書いた新しい項目を知らず、保存は成功したのにその項目だけが消えることがあります。これを防ぐため、CLI は接続したときと、教材やフォルダを作る直前、書き換える直前に、サーバーの公開の応答 `GET /contract` と `GET /health` を読んで互換を確かめます。ほかの作成が終わるのを待った後、画像を送り終えた後、作成の予約をやり直す前にも確かめ直します。互換が無ければそこで止まり、教材の本文や編集は送りません（接続したときに分かれば、教材の一覧も本文も読みません）。作成の途中で止まったときは、互換が戻ってから同じ引数で実行すると続きから作ります。トークンはこの2つの要求には付けません。

比べるのはファイルの内容で、サーバーの revision（コミット）ではありません。サーバーを別のコミットで配備し直しても、内容の互換があれば配布済みの CLI はそのままつながります。revision は `status` に表示するだけです。

```json
{
  "publicCommit": "f7047c03064b62a76232a6138d74bf0c7e1eed87",
  "protocol": 1,
  "files": { "src/lib/sigma-doc-schema.ts": "<今の内容のハッシュ>", "src/lib/added.ts": "<今の内容のハッシュ>" },
  "accepts": { "src/lib/sigma-doc-schema.ts": ["<前の内容のハッシュ>"], "src/lib/added.ts": [null] }
}
```

| 項目 | 意味 |
| --- | --- |
| `files` | サーバーが実行しているアプリのファイルと、今の内容のハッシュ（git の blob ハッシュ、40桁の小文字の16進数）。パスは `apps/desktop` から。1件以上が必須で、アプリの Release も同じ一覧を配布するコミットと比べる |
| `accepts` | 任意。サーバーが今も編集を受け付ける過去の内容のハッシュを、ファイルごとに並べる。`null` は「そのファイルがまだ無かった CLI」も受け付けること。見るのは `files` にあるファイルの分だけで、無いファイルは今の内容だけを受け付ける |
| `protocol` | 任意。共同編集のプロトコルの版。`/health` の `protocol` は必ず、ここにもあれば両方が、CLI の版（1）と一致することを確かめる |
| `publicCommit` | 任意。写しの元の公開コミット。表示だけに使う |

CLI は作られたときのアプリのファイルの内容ハッシュを持っています。`files` のすべてのファイルについて、CLI の内容が今の内容と同じか、`accepts` に入っていれば互換です。`accepts` を返さないサーバーには、すべてのファイルの一致を求めます。`accepts` や `protocol` があるのに形が違うときは、返していないものとして扱わず、止まります。

サーバー側で `accepts` に入れてよいのは、その内容で作られた CLI の編集を、今のサーバーが欠けなく受け付けるものだけです。ファイルが前の内容に戻ったときは、間にあった新しい内容を外します。互換を切るときは、その内容を外します。

| `error.code` | 意味 |
| --- | --- |
| `SERVER_CONTRACT_MISMATCH` | 互換が無い。どちらが古いか分かるときは `error.details.olderSide` が `cli` か `server`、分からないときは `unknown`。違っていたファイルは `error.details.differingFiles`（最大10件）。`error.nextAction` に従い、新しい `sigma.cjs` に替える |
| `SERVER_CONTRACT_UNAVAILABLE` | 通信の失敗や 5xx などで、まだ確かめられていない。互換が無いという意味ではなく、同じ引数で再試行できる（`retryable` は true） |
| `SERVER_CONTRACT_UNREADABLE` | `/contract` か `/health` が無い、または応答の形が違う。再試行しても通らない |
| `CLI_CONTRACT_MISSING` | `sigma:build` を通さずに動かした CLI なので、比べる記録が無い |
| `UNSUPPORTED_FIGURES` | 手元の教材に、この版が知らない種類の図がある。書き込みや共有を始める前に、その図に対応した版に更新する。`--allow-loss` でも書き込めない |
| `DOCUMENT_UNSUPPORTED` | 互換はあるが、教材に、この CLI が読めない新しい種類の内容や、書き込むと失われる項目がある。場所は `error.details.problems`。失われる項目は全件、読めない種類の内容は最大10件が並ぶ。新しい `sigma.cjs` に替える。手元の `.sigma` なら、下の `--allow-loss` でも進められる |

サーバーが CLI より新しいとき、CLI が知らない項目は読み取り結果に出ません。その項目を含む段落などを書き換えようとすると、サーバーが `PROPOSAL_CONFLICT` で断り、教材は変わりません。

手元の `.sigma` や SigmaDoc JSON に CLI が知らない項目や値があるときは、`create --from` と `create_shared_document` は共有先に予約する前に、`local` の作成と編集はファイルを書く前に、`DOCUMENT_UNSUPPORTED` で止まります。`--dry-run` でも同じです。読むだけの `local read`、`local check`、`local preview`、`local pdf` は止まりません。既定値の補い、px から pt への変換、丸めなど、内容が変わらない書き直しでは止まりません。以前の版が書き、今は読み込むときに捨てたり名前を変えたりする項目（`keepTogether`、`pageBreak`、図の代わりの `previewSvg` など）でも、その項目があった場所なら止まりません。同じ名前でも別の場所にあれば、知らない項目として止まります。

`DOCUMENT_UNSUPPORTED` で止まったら、まず新しい版の CLI に替えます。項目を残したまま書き込めることがあります。最新でも同じエラーが出る教材は、`error.details.problems` に全件が並ぶので、すべて無くなってよいか利用者に確かめてから、`--allow-loss` を付けて進められます。

```sh
node sigma.cjs local call lesson.sigma edit_text --input-file input.json --dry-run --allow-loss
```

使えるのは、手元のファイルに書く `local create`、`local call`、`local image`、`local fit` だけです。書き込むと、その項目はファイルから無くなります。無くなる場所は `data.lostFields` にすべて並び、`data.warnings` にも知らせが入ります。共有教材の作成と編集には使えず、付けると `INVALID_INPUT` で止まります。

教材の項目を廃止する、名前を変える、まとめるときは、その場所を `apps/desktop/cli/document-loss.ts` の `REWRITES` に足し、以前の形の見本を `cli/document-loss.test.ts` の `FORMER` に足します。足し忘れると、スキーマの項目の一覧と、移行の検査の入力をそのまま流す `cli/document-loss.former-formats.test.ts` が失敗します。

開発と検査では、`SIGMA_COLLABORATION_REVISION` に確かめたサーバーの revision を指定できます。指定すると `/contract` と `/health` を読まず、revision の一致だけで判断し、違えば `SERVER_REVISION_MISMATCH` で止まります。サーバーを配備するたびに変わる値なので、配布先では指定しません。

## コマンド

| `node sigma.cjs` に続ける引数 | 動作 |
| --- | --- |
| `help [command]` | コマンド一覧、または指定コマンドの詳細・オプション・実行例を返す |
| `doctor [--chromium-only] [--verify-chromium]` | Node.js 24・Chromium・PDF 表示部品・同梱フォント・同梱スキル・認証設定の有無をローカル確認する |
| `setup-chromium [--with-deps \| --without-deps] [--force] [--dry-run] [--verify]` | Playwright の Chromium ヘッドレスシェルを導入・確認する（Linux の非 root 既定では `sudo` を使わず `--only-shell` のみ導入し、OS ライブラリが必要なら `--with-deps` を明示する） |
| `preflight [--profile <name> \| --task-profile <name>] [--document <fileId>] [--json] [--non-interactive]` | 必須スキル・権限（`--document` 指定時は対象教材の編集可否まで、未指定時はトークン権限のみ）・PDF レンダラー・同梱日本語フォントを非対話で事前確認する。必須条件が欠けると終了コード 1 で理由と対処を返す |
| `skill list` / `skill show <id> [--json]` | リリースと同版の同梱公式スキル一覧と本文をオフラインで参照する |
| `skill print` / `skill export <directory> [--skill <id> \| --all]` | CLI 用 `SKILL.md` または公式スキルを表示・書き出す |
| `template list [--source all\|official\|user\|cli] [--workspace <id>] [--query <text>] [--templates-dir <dir>]` | 公式9種・ユーザー登録・CLI組込2種のデザインテンプレートを一覧する（オフライン） |
| `template show <id\|key\|name> [--full] [--sample-blocks <n>] [--png-dir <dir>] [--output-profile teacher\|student\|answerBook] [--templates-dir <dir>]` | テンプレートの用紙・書体・枠・見本ブロック JSON と任意の紙面 PNG を取得する（オフライン） |
| `template save <file.sigma> --name <テンプレ名> [--workspace <id>] [--update <templateId>] [--dry-run] [--allow-loss] [--templates-dir <dir>]` | `.sigma` 教材を検証してユーザーテンプレートとして登録・更新する（オフライン） |
| `template rename <id> --name <新名称> [--templates-dir <dir>]` / `template delete <id> [--dry-run] [--yes] [--templates-dir <dir>]` | ユーザーテンプレートの名前変更・削除（`delete` は `--yes` 必須、公式は変更不可） |
| `login` | 標準入力からトークンを受け取り、接続を確認して保存する |
| `account delete [--yes] [--delete-shared-materials] [--cancel-subscription]` | アカウントを削除する（[アカウントを削除する](#アカウントを削除する)）。エージェント用トークンでは使えず、毎回ブラウザで Google にサインインする |
| `check-server` | 接続先のサーバーとこの CLI に互換があるかを、公開の `/health` と `/contract` を読むだけで確かめる（トークン不要） |
| `status` | 接続先、ラベル、権限、共有範囲、期限、サーバー revision を返す |
| `list [--workspace <id>] [--folder <id> [--recursive]]` | 共有範囲を一覧する。フォルダ ID 指定時は `data.overview.overview` にそのフォルダと直下のフォルダ・教材を返す。`--recursive` で子孫も含む。本文は取得しない。対象が見えない場合やワークスペース不一致は `NOT_FOUND` |
| `search <query> [--workspace <id>] [--folder <id>] [--recursive] [--scope all\|problems] [--limit <1-20>] [--cursor <nextCursor>] [--exclude-file-id <fileId>] [--progress]` | 共有教材の題名・本文を横断検索する。フォルダ・問題・ページング・除外・進捗に対応し、`data.documents[]` に `workspaceId`・`folderId`・`fileId`・`matches[].areaPath` を返す |
| `organize <rename\|move\|copy\|delete> <nodeId> [--name <name>] [--parent <nodeId>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]` | 共有ライブラリのフォルダや教材を整理する（対応サーバーが必要で、機能が有効になる前は使えない）。既定は計画のプレビューで、`--yes` と `--plan`・`--operation-id` を指定したときだけ反映する |
| `create-workspace <name> [--organization <id>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]` | 共有ライブラリにワークスペースを作る（対応サーバーが必要で、機能が有効になる前は使えない）。既定は計画のプレビューで、`--yes` と `--plan`・`--operation-id` を指定したときだけ反映する |
| `batch plan <input.json> <dir>` | 共有教材の一括変更を計画する（共有教材は変更しない）。計画ファイルと下書きを `dir` に保存し、`data.planId`・`data.manifestFile`・`data.targets[].draftFile`・`data.diff`・`data.excluded`・`data.status` を返す |
| `batch apply\|resume\|undo\|status <manifest.json> [--document <fileId>] [--yes]` | 計画した一括変更を反映・再開・取り消し・状態確認する。`status` は読み取り専用。変更操作は対応サーバーが必要で、`--yes` を付けたときだけ書き込む（`--dry-run` は不可）。一部失敗時は終了コード 1 で `data.results` を返す |
| `read <fileId> [--full]` | 最新の文書 revision と教材の概要を読む。`--full` で SigmaDoc JSON を読む |
| `tools [name]` | 利用できるツールの一覧、または指定ツールの説明と `inputSchema` を返す |
| `call <tool> [--input <json> \| --input-file <path>] [--dry-run] [--draft-out <file>] [--yes] [--inspect] [--ignore-overlap <id1,id2>]` | 公開ツールを呼ぶ。`--dry-run --draft-out <file>` で適用前プレビュー用の下書き JSON を保存する。`--inspect` は `get_document_outline` / `get_edit_context` だけで使え、共有教材の現在版を実測する（`--dry-run`・`--draft-out` とは併用不可）。`--ignore-overlap` は `--inspect` と一緒に意図した1組だけを指定する |
| `operations [id]` | 保存された編集操作の状態と再開手順を一覧、または操作IDで表示する（リクエスト本文は含まない） |
| `resume <id> --yes` | 未反映と確定した操作を、書き込み権限・元の教材の範囲・同じ epoch と revision のときだけ明示的に再開する。反映有無が不明・競合の操作は再送しない |
| `preview <draft.json\|fileId> [--review <dir>] [--pdf <output.pdf>] [--png-dir <dir>] [--output-profile teacher\|student\|answerBook] [--allow-stale] [--inspect] [--ignore-overlap <id1,id2>] [--confirm-revision <confirmation>]` | `--dry-run --draft-out` の下書きを共有教材へ書き込まず SIGMA の実レンダラーで PDF / ページ PNG として出力する。`--review` は共有教材の fileId も受け取り、回ごとに前との違いを出す（[見ながら直す](#見ながら直す--review)）。`--inspect` は出力先なしで単独実行でき、ページ基準 CSS px の実測矩形・段組・図形のアンカー・検査結果を返す（目視確認は別途必要）。`--ignore-overlap` は `--inspect` と一緒に意図した1組だけを指定する。下書きの `baseRevision` が現在と違えば `REVISION_MISMATCH` で止まり、`--allow-stale` は確認用で反映には使わない。（`--png-dir` は空または新規フォルダのみ許可。ページ画像はそのフォルダの中の一時フォルダに作ってから置くので、同じフォルダへ同時に書き出しても片方だけが成功し、ページは混ざらない。`--pdf` もその実行だけの一時フォルダに書いてからページ画像の後に名前を変え、PDF を保存できなかったときや途中で止めたときはその回に置いたページ画像を片付けるので、同じコマンドで再試行できる（[書き出しの途中で止まったとき](#書き出しの途中で止まったとき)）。空でないフォルダを断ったときは `error.nextAction` に、消すファイルか別のフォルダを示す。欠けた画像は PDF と同じく `PDF_IMAGE_UNAVAILABLE` で失敗） |
| `pdf <fileId> <output.pdf> [--output-profile teacher\|student\|answerBook] [--confirm-revision <confirmation>]` | 教材を PDF に書き出す。既定はアプリの「出力する」の PDF（解答つき）と同じ紙面になる（[PDF に書き出す](#pdf-に書き出す)） |
| `mcp [--yes]` | 同じ共有教材ツールを stdio MCP で提供する（stdout は JSON-RPC のみ） |

編集に指定する `expectedRevision` は `read` の値を使います。`list` に含まれる `revision: 0` は文書のスナップショットをまだ読んでいないことを表します。`--dry-run` は既存の編集ツールで下書きを検証し、下書きと差分を返します。`--dry-run --draft-out draft.json` で保存した下書きを `preview draft.json --pdf preview.pdf --png-dir ./pages` に渡すと、共有教材の revision を変えずに実レンダラーの紙面を検品できます。削除ツールを実行する場合は、利用者の指示に基づいて `--yes` を付けます。`preview` は下書きの `baseRevision` と現在の revision を照合して `revisionMatches` を返し、一致しなければ `REVISION_MISMATCH` で止まります。修正後は同じ revision の下書きで再レンダーし、反映後は `pdf` の最終 PDF を承認済みの preview と見比べます。

### 事前確認（`preflight`）と公式スキル（`skill list` / `skill show`）

- `skill list` は CLI 本体のスキル（`sigma`）とデスクトップ版と同版の公式スキル（`sigma-hs-math-answers`、`sigma-table-editing`、`sigma-graph-editing`、`sigma-svg-figure`、`sigma-page-layout` など）を JSON で返します。`skill show <id>` で本文を読み、ツールの使い分けを確認できます。
- `preflight` は夜間バッチや無人運用向けに、対話なしで必須条件を検証して JSON を返します。プロファイルは `default` / `juku-math` / `math` / `print-layout` / `read-only` を選べます（状態ディレクトリを同時に指定するときは `--state-dir <dir>` または `--task-profile <name>` を使います）。対象教材の編集可否（閲覧者権限など）まで確認するには `--document <fileId>` を指定します（未指定時は `checks.auth.writeCheckScope: "token_only"` となり、トークン自体の権限のみを確認したことを明示します）。
- スキルの状態は ① CLI が同梱または `--skill-dir` で発見した（`discovered`）、② プロファイルで選んだ（`selected`）、③ 実行側から `--skills-read` で読込報告があった（`readStatus: "reported_read"`。報告がない外部エージェントは `"unverified"`）を区別します。ファイルが存在するだけでは読込済みにしません。必須スキル不足（または `--strict-skills-read` で未報告）の場合は書き込み前に `SKILL_REQUIRED` と終了コード 1 で止まります。任意スキル不足は `warnings` に留まります。

エージェントには、実行する環境で `skill print` と `skill show <name>` を呼び、**返った本文を作業指示として読ませます**。直接読み込めない場合は `node sigma.cjs skill export ./skills --all` を同じ版で実行し、エージェントが読むスキルとして配置するか、対象の `SKILL.md` を渡します。配置先や自動読込はエージェントごとに異なります。塾独自のスキルを発見させる場合は `preflight --skill-dir ./skills` を使い、別途本文を読ませます。

```sh
# 初回の診断（読込報告のない状態では SKILL_REQUIRED、終了コード 1）
node sigma.cjs preflight --task-profile juku-math --offline --strict-skills-read --json --non-interactive
```

`checks.skills.items[]` で `required:true` の各 `readCommand` を確認し、例えば `node sigma.cjs skill show sigma-hs-math-answers` で本文を読みます。必須の本文をすべて読んだ後だけ、実際に読んだ名前を申告します。次は v0.555.0 の `juku-math` で必須の7件を読んだ例です。

```sh
skills_read='sigma,sigma-hs-math-answers,sigma-problem-authoring,sigma-table-editing,sigma-graph-editing,sigma-page-layout,sigma-svg-figure'
node sigma.cjs preflight --task-profile juku-math --offline --strict-skills-read --skills-read "$skills_read" --json --non-interactive
# 実際の共有編集中は --offline を外し、対象教材の ID を渡して確認する。
node sigma.cjs preflight --task-profile juku-math --document "$file_id" --strict-skills-read --skills-read "$skills_read" --json --non-interactive
```

`--offline` の成功は共有権限の確認ではありません（`checks.auth.checked:false`）。`preflight` は実行側が書き込み前に行い、`ok:false` なら先に解消します。スキルを読んだフラグを渡すだけで内容を理解したことにはならず、`call` が毎回ディスク上のスキルを読んだり確認ダイアログを出したりするわけでもありません。

書き込みはトークンと教材の組み合わせごとに UTC の各分30件までです。まとめられる変更は1回の編集ツール呼び出しにまとめてください。上限に達すると `AGENT_APPROVAL_LIMIT` と再試行できる時刻 `error.details.retryAt`（UTC）が返ります。CLI は次の UTC の分の開始時刻と `Retry-After` の指定のうち遅い方まで、同じ状態ディレクトリからの承認送信を見合わせます。時刻を過ぎた後に同じ引数で実行すると、保存済みの操作 ID で処理を再開します。

元に戻す場合は、利用者がアプリの「過去の版」を開きます。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、サーバーが保護版として残し、一覧でも保護版と分かるように表示されます（表示はアプリのトークン管理 #554 に含まれます）。エージェントが続けて編集した場合は同じ保護版が残ります。

### 共有教材の編集が重なったとき

共有教材の `call` と同じ MCP 編集ツールでは、読み取った版と、承認直前の版、今回の変更を比較します。たとえば同じ囲みでも、相手が本文や右余白、こちらが左余白を直した場合は両方を残します。相手がすでに同じ値にしていて差分が残らないときは、新たに保存せず `data.operationId: null` と `data.changedIds: []` を返します。

同じ左余白に別々の値を指定した場合は、`EDIT_FIELD_CONFLICT`（終了コード 1）で止まります。**同じ呼び出しで右余白も直す予定だった場合、右余白だけを先に反映することもありません。** `error.details.conflicts` には例として `[{"targetId":"box","field":"frame.paddingPx.left"}]` が入ります。本文や入力値は返さず、表示対象外の項目名は `other`、表示できない ID は省略します。

この操作は `resume` できません。`node sigma.cjs read <fileId> --full` で最新の内容を読み、どちらの値を使うか利用者に確認してください。古い入力の `expectedRevision` だけを変えず、最新の内容をもとに必要な変更だけを作り直し、`--dry-run` で確かめてください。最初から古い版を指定した場合の `REVISION_MISMATCH` と、別経路の `batch` の版チェックは変わりません。

応答を受け取れなかったときは、同じ引数で再実行すると保存済みの操作をサーバーの最新状態と照合します。変更後の内容と一致すれば再送しません。ただし別の編集者が同じ値にした可能性があるため、**内容の一致とサーバーからの受領確認を区別**します。`data.receiptVerified: false` は照合時点での内容の一致だけを表します。`data.operationId`（`data.attemptedOperationId`）は送信を試みた ID で、受領の証拠ではありません。`data.changedIds` は空です。`operations <data.statusOperationId>` では、再送しない終端状態（`phase: applied`）と `receiptVerified: false` を確認できます。

照合しても反映有無を確定できないときや競合したときは自動でも明示的にも再送しません。状態と手順は `operations [id]`（MCP では `list_edit_operations`・`get_edit_operation`）で確認でき、リクエスト本文は返しません。未反映と確定した操作だけ、書き込み権限・元の教材の範囲・同じ epoch と revision を確かめて `resume <id> --yes`（MCP では `resume_edit_operation` に `confirmNotApplied: true`）で明示的に再開できます。そのための状態は `$XDG_STATE_HOME/sigma`（未設定なら `~/.local/state/sigma`）にサーバーとトークンごとに分けて保持します。`--profile <directory>` でその親ディレクトリを指定できます。通常の出力は JSON で、失敗時は終了コード 1 です（`pdf`・`preview` を SIGHUP・SIGINT・SIGTERM で書き出しを中断したときはそれぞれ 129・130・143）。共同編集サーバーが要求を断ったときは、どの要求（認証の確認、一覧、読み取り、画像、承認）でも、サーバーの理由をそのまま `error.code` に入れ、HTTP の状態を `error.details.status` に添えます。`error.message` と `error.nextAction` は、理由ごとの意味と次にすることです（`apps/desktop/cli/server-failure.ts` の表。同じ理由でも、読み取り・画像・承認のどれを断ったかで意味が変わるものは分けています）。`error.retryable` が true なら、エージェントが待つか読み直すか編集を作り直せば通ります。false なら、利用者かサーバーの側で何かが変わるまで通りません。たとえば承認の時点でトークンが失効していれば `AGENT_TOKEN_INVALID`、書き込みが許されていなければ `AGENT_TOKEN_FORBIDDEN` で、トークンや権限を確かめるよう案内します。共有したアプリが最初の内容をまだ送っていない教材を読めば `NOT_INITIALIZED` で、そのアプリでの同期を待つよう案内します。この CLI の知らない理由のときだけ、HTTP の状態から案内を決めます。`mcp` はプロトコル、`skill print` は Markdown を出力します。

対応する版では `preflight --offline --json` の `checks.storage` から確認できます（v0.555.0 の配布版には未収録）。サーバーへ接続せずに状態ディレクトリ（既定は `$XDG_STATE_HOME/sigma`、未設定時は `~/.local/state/sigma`。`--state-dir <dir>` で指定）の空き容量とカテゴリ別使用量を返します。`level` は `freeBytes` が `minFreeBytes`（64MiB）未満で `critical`、`warningFreeBytes`（512MiB）未満で `warning`、取得できなければ `unknown` です。`cleanupCandidates` は `cache` の既知の再生成可能ファイルだけの手動整理候補（`cleanupCandidate: true`）で、`originals`・`recovery`・`proposals`・`histories`・`data`・`unknown` などその他のカテゴリは `protected: true` として `protectedBytes` に含まれます。`preflight` は自動削除を行いません。書き込みが `ENOSPC`・`EDQUOT` で失敗すると `STORAGE_FULL` を返し、`error.details.errno`・`phase`・`remoteOutcome` で状態を示します。`remoteOutcome` が `not-attempted` / `not-applied` なら不要なキャッシュを整理するか空き容量を確保して再実行し、`unknown` なら再実行せず `operations [id]` で共有側の状態を確認して、未反映と確定したときだけ `resume <id> --yes` で再開してください（`applied` は共有側が保存済みなので、空き容量を確保してから共有側を確認します）。

## 一括出力で既存の PDF を保護する

生徒版と講師版を別のファイルに出し、結果を1行ずつ出力表に残す例です。終了コードが 0 でないときは配布を止めてください。

```sh
for profile in student teacher; do
  node sigma.cjs local pdf lesson.sigma "$profile.pdf" --output-profile "$profile" --no-clobber >> exports.jsonl || exit 1
done
```

`--no-clobber` は既存のパス（リンクを含む）を `ALREADY_EXISTS` で拒否します。検査後に別の処理が同じ名前で保存した場合も上書きしません。完成した PDF のハードリンクで確定するため、対応しない保存先では別の場所を指定してください。省略時または `--overwrite` では従来どおり置き換えます。両方の指定はできません。`pdf`、`preview --pdf`、`call export_pdf`（それぞれ `local` を含む）で使えます。PNG フォルダの保護は変わりません。

各行の `data.pdf`、`data.file.revision`、`data.outputProfile`、`data.sha256`（完成した PDF の SHA-256、16進小文字）を照合してください。共有教材の `pdf` では保存先と版が `data.file`・`data.revision`、下書きの `preview` では `pdf`・`baseRevision`・`currentRevision`・`outputProfile`・`sha256` です。生徒版と講師版の版が違う場合は、同じ版から別名で出し直します。

## PDF に書き出す

```sh
node sigma.cjs pdf "$file_id" ./review.pdf  # 共有。確認用に未使用のファイル名を使う
node sigma.cjs local pdf lesson.sigma ./local-review.pdf  # 手元の .sigma の場合
```

**共有教材の版を確認する。** 前回の PDF 以降に別アカウントの変更がある場合、確認なしでは出力しません。初回は共有開始から判定します。相手の編集の後に自分で編集しても、相手の変更が確認済みにはなりません。復元後の初回や、誰の変更か判定できない版も確認が必要です。教師用・生徒用・解答用、共有下書きの `preview --pdf`（確認対象は下書きの適用先の共有版）、`call export_pdf`、共有 MCP が対象です。手元の `local`、PNG だけの下書きプレビュー、デスクトップアプリの操作は変わりません。

1. `PDF_REVISION_CONFIRMATION_REQUIRED`（未確認）または `PDF_REVISION_CHANGED`（確認した版が古い、または作成中に更新）で止まったら、自動再試行しないでください。`error.details` の `reason`、`fileId`、`currentRevision`、記録があれば `previousRevision` を見ます。revision は連番ではありません。
2. `node sigma.cjs read <fileId> --full` で内容を読み、`data.file.revision` が `currentRevision` に一致する版を利用者に確認します。違う場合はその確認値を使わず、最新版を確認し直します。
3. 了承されたときだけ `node sigma.cjs pdf <fileId> ./教材.pdf --confirm-revision <confirmation>` の最後の値に、対応する `error.details.confirmation` をそのまま指定します。`export_pdf` は入力 `confirmRevision` です。数字だけ、`latest`、`--yes`、下書きの `--allow-stale` は確認になりません。画面や入力待ちのない実行でも同じです。

最初に読んだ版を描画し、PDF の置き換え直前にサーバーから取り直します。版や変更履歴が変わった場合は書き出しを取り消し、元の PDF は維持します。最後の照合後に届いた変更は次回の対象です（共同編集をロックしません）。成功したときだけ、接続先・アカウント・トークン・教材別に版の確認記録を状態ディレクトリへ保存します。誰の編集かは端末・トークンではなく、認証されたアカウントで判定します。ただし同じアカウントでも、トークンや `--profile` を切り替えると以前の他者変更に再確認を求めることがあります。記録には教材本文やトークンを含めません。`revisionCheckpointSaved: false` なら PDF は保存済みですが次回に再確認が必要な場合があります。

共同編集サーバーは、エージェントの `GET /documents/{id}/snapshot` で対象版と一緒に `pdfRevision: { actorId, lastOtherSeq }` を返せます。`actorId` は現在のアカウント。`lastOtherSeq` は同じ epoch でそのアカウント以外の最後の確定操作番号（他者による初期作成や復元等は 0）。他者の変更がないと証明できる場合だけ `null`。履歴が不完全な場合は `pdfRevision` を省略します。CLI はこの情報を返さない従来のサーバーでも、直前に確認済みの同一版を除き、版ごとに確認を求めます。教材の所有者・最後の編集者・時刻からは推定しません。

デスクトップ版の「出力する」の PDF と同じ紙面（解答つき）の PDF を作ります。CLI はデスクトップ版の表示部品（静的ビルドの `/print` ルートと、その JavaScript・CSS・フォント）を `sigma.cjs` に同梱しており、VM のヘッドレス Chromium でそれを開いて、アプリと同じ出力処理（`apps/desktop/electron/pdf-output-session.ts`）で印刷します。確定済みのページをまとめて印刷し（長い教材は最大4枚の隠しページで並列）、ページ数と用紙サイズを検証してから結合します。CLI 用の別の描き方はありません。同じ処理は MCP のツール `export_pdf`（`call export_pdf` や `mcp`）からも呼べます。

### 共有教材の確認済みの版を渡す

v0.555.0 の配布版の `pdf` には、他のアカウントの変更を検出して事前確認を求める機能や、確認した版に固定するオプションはありません（[#829](https://github.com/Atsu-Taiyo/SIGMA-Studio/pull/829) は未公開の提案）。共同編集で変わった可能性があるときは、アプリの「過去の版」や `read --full` で前に確認した版との違いを見て、利用者に確認します。現在の版を読むだけでは、変更者は分かりません。

確認後は、承認済みの PDF と別のファイル名へ `pdf "$file_id" review.pdf` で書き出します。出力 JSON の `data.revision` が、確認した `read --full` の `data.file.revision` と同じで、紙面の内容も意図した版のときだけ渡します。異なる版を出したときは元の成果物を置き換えず、読み直して差分を確認します。

| コマンド | PDF の保存先 | 書き出した版 |
| --- | --- | --- |
| 共有の `pdf` | `data.file` | `data.revision` |
| 手元の `local pdf` | `data.pdf` | `data.file.revision` |

どちらも `data.pageCount`・`data.bytes` と実ファイルを照合し、全ページを確認します。エージェントから渡すのはパスや成功 JSON だけではなく、その版の PDF ファイルです。

共有の `pdf` が成功すると、書き出したファイルの絶対パス（`data.file`）、ページ数（`data.pageCount`）、用紙の幅と高さ（`data.pageWidthMm`・`data.pageHeightMm`）、バイト数（`data.bytes`）、読んだ教材の revision（`data.revision`）を返します。教材のとおりに出ていない図があるときは、そのページ・図（同じページに複数あれば「3D図2（右上）」のように番号と場所）・理由を `data.warnings` に1件ずつ文章で入れます。表示できる書体が無く、□のまま残った文字は `data.missingGlyphs` に、同梱の書体で補った書体は `data.fontFallbacks` に入れます（どちらも後述）。`preview` ではそれぞれ `warnings`・`missingGlyphs`・`fontFallbacks` です。どれも、無ければ項目ごと省きます。PDF は作られますが、紙面には何も書かれないので、渡す前に確かめてください。出力先は `.pdf` で終わるファイル名で、フォルダは先に作っておきます。同名のファイルは置き換えます。PDF は出力先の隣にその実行だけの一時フォルダ（`.sigma-pending-` で始まる隠しフォルダ）を作って短い名前で書き、できてから名前を変えるので、途中で失敗しても元のファイルは壊れず、同じ名前のほかのファイルにも触れません。出力先がリンクのときは、リンクそのものを PDF に置き換え、リンク先には触れません。教材は変更しません。

既定の講師版（`teacher`）には解説（`solution`）が載りますが、短答（`answerText` / `answerTex`）は自動では載りません。PDF・ページ PNG では `omittedShortAnswers.count` が載らなかった短答の件数、`omittedShortAnswers.problemIds` が対象の問題 ID です。解説もある問題の短答を含め、1問につき1件と数えます。短答の値そのものは返しません。`local pdf`・`local preview`・共有教材の `pdf` は `data` 配下、下書きの `preview` は直下で、`outputProfile` と一緒に確認できます。採点用には同じ版を `--output-profile answerBook` でも書き出してください。`student`・`answerBook`・フロー表示にはこの診断は付きません。

### 書き出しの途中で止まったとき

`pdf` と `preview`（MCP の `export_pdf` も）は、SIGHUP（端末を閉じたとき）、SIGINT（Ctrl-C）、SIGTERM（エージェントのツールが時間切れで止めるときなど）を受けると、進めている書き込みを終えてから、その実行で書いたもの（一時フォルダ、置いたページ画像、作った PNG フォルダ、Chromium の一時プロファイル）を片付けて終わります。Chromium の起動やページの読み込みを待っている途中でも中断できます。

macOS と Linux では、`sigma.cjs` に同梱した起動役が書き出しごとに専用のプロセスグループを作ります。CLI は専用の接続を通じて起動役に停止を頼みます。起動の途中で応答しない Chromium には起動役がグループごと SIGTERM を送り、2 秒で終わらなければ CLI の要求を受けて SIGKILL を送ります。その後 2 秒たってもパイプが開いていれば、CLI はパイプを閉じて片付けを進めます。

中断時の終了コードは SIGHUP が 129、SIGINT が 130、SIGTERM が 143 です。エラーの `code` は `INTERRUPTED`（`retryable: true`）です。SIGHUP を受けたときは端末への出力を省きます。ファイルや開いているパイプにリダイレクトした場合は JSON を受け取れます。同じコマンドで実行し直せます。PDF を置き換えたあとに届いたシグナルでは成功として終わります。2回目のシグナルでは片付けを待たずに終わります。`mcp` サーバーは書き出しの片付けを済ませてから受けたシグナルで終わります（書き出していないときはすぐ終わります）。

CLI のプロセスグループへ SIGKILL が送られた場合や、2回目の中断で CLI がすぐに終了した場合も、接続は閉じます。起動役は接続が閉じた時点で自分のグループに SIGKILL を送り、その書き出しの Chromium と起動スクリプトを止めます。`SIGMA_CHROMIUM` に指定したスクリプトが `exec` を使わずに起動したブラウザも同じグループで止まります。

SIGKILL や電源断のあとには、出力先に `.sigma-pending-` で始まる隠しフォルダが、一時ディレクトリに Chromium の `sigma-pdf-*` プロファイルが残ることがあります。終了した実行の一時フォルダは消してかまいません。ページ画像を置いている途中で止まったときは、置いたページが PNG フォルダに残り、次の実行は `INVALID_OUTPUT` で止まります。`error.nextAction` が示すファイルを消すか、別のフォルダを指定してください。

**Chromium** は `sigma.cjs` 自体には含めず、次の順に既存のブラウザを探します（`pdf` / `preview` 実行時に無断でダウンロードはしません）。

1. 環境変数 `SIGMA_CHROMIUM` に指定した実行ファイル
2. Playwright が入れたブラウザ（`PLAYWRIGHT_BROWSERS_PATH`、未設定なら macOS は `~/Library/Caches/ms-playwright`、Linux は `$XDG_CACHE_HOME/ms-playwright` か `~/.cache/ms-playwright`・`/ms-playwright`）。ヘッドレスシェルを先に、新しい版を先に使います
3. Puppeteer のキャッシュ（`PUPPETEER_CACHE_DIR`、未設定なら `$XDG_CACHE_HOME/puppeteer` か `~/.cache/puppeteer`）
4. `PATH` 上の `chrome-headless-shell`、`chromium`、`chromium-browser`、`google-chrome`、`google-chrome-stable`、`microsoft-edge`、`brave-browser`、`chrome`
5. OS 標準の配置（macOS は `/Applications` と `~/Applications` の Chrome / Chromium / Edge / Brave・Homebrew の `chromium`、Linux は `/usr/bin/*` と `/snap/bin/chromium`）

見つからないときは `CHROMIUM_NOT_FOUND` で終了し、`error.nextAction` に導入コマンドを示します。`install-sigma.sh` で導入するときは自動で有無を確認して導入します（省略する場合は `--skip-chromium`）。導入後に手動で入れるときは `node sigma.cjs setup-chromium` を実行します。権限の扱いは次のとおりです。

- **macOS**: `npx -y playwright@<版> install --only-shell chromium` を実行します。
- **Linux（root 実行、コンテナ等）**: 既定で `npx -y playwright@<版> install --with-deps --only-shell chromium` を実行し、OS の共有ライブラリも含めて導入します（省く場合は `--without-deps`）。
- **Linux（非 root 実行）**: 断りなく `sudo` で権限昇格して OS を変更しないよう、既定では `sudo` を使わず `npx -y playwright@<版> install --only-shell chromium` だけを実行し、OS の共有ライブラリが必要な場合向けの 1 行コマンド（`npx -y playwright@<版> install-deps chromium`）を案内します。`sudo` を使って OS ライブラリまで導入する場合は、利用者が明示的に `node sigma.cjs setup-chromium --with-deps` または `install-sigma.sh --with-deps` を指定してください。
- **起動できない Chromium がすでにあるとき（Linux）**: `--with-deps` を明示すると、配置済みの Chromium を起動して確かめ、起動できなければ OS の共有ライブラリを導入（`npx -y playwright@<版> install-deps chromium`）してから、もう一度起動を確かめます（`install-sigma.sh --with-deps` も同じ）。明示しないときは導入せず、`CHROMIUM_LAUNCH_FAILED` と導入コマンドの案内だけを返します。

`setup-chromium` が導入コマンドに渡す環境変数は、ブラウザの保存先・ダウンロード元・プロキシ・証明書・npm の設定だけです（`PLAYWRIGHT_BROWSERS_PATH`、`PLAYWRIGHT_DOWNLOAD_HOST`、`PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST`、`PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT`、`PLAYWRIGHT_SKIP_BROWSER_GC`、`HTTPS_PROXY`・`HTTP_PROXY`・`ALL_PROXY`・`NO_PROXY`（小文字も）、`NODE_EXTRA_CA_CERTS`・`SSL_CERT_FILE`・`SSL_CERT_DIR`、`npm_config_cache`・`npm_config_registry` と、ロケール・ホームなど）。`SIGMA_AGENT_TOKEN` やほかの鍵は渡しません。ミラーやプロキシの URL に書いた資格情報（`https://user:pass@...`）は、転送する導入ログと失敗の JSON（`message`・`details`・`nextAction`）で `[REDACTED]` に伏せます。

Chrome for Testing のヘッドレスシェル（展開後およそ 200MB）を入れ、Linux x64・arm64 と macOS で動作を確認できます。

最初は教材の書体指定のまま紙面を組み、表示できない文字がないかを、文の並びで組んだ紙面の上で調べます。教材で指定した書体に表示できない文字があり、同梱の書体（Noto Serif JP・M PLUS 1p・Noto Sans Symbols・STIX Two Math）のどれかがその文字を持つときだけ、一度組み直します。組み直しでは、足りない文字だけを同梱の書体で描き、ほかの文字は元の書体のまま残します。指定の書体がどれだけ並んでいても、描画にはすべて使います。明朝系の指定は Noto Serif JP、それ以外は M PLUS 1p から先に探します。同梱の書体にも無い文字しか残っていなければ、最初の紙面をそのまま使うので、行もページも変わりません。教材のファイルは変更しません。

表示できないまま残った文字は、`local check --paper` と PDF 出力が `data.missingGlyphs` に返します。

```json
[{ "character": "\uF0B7", "codePoint": "U+F0B7", "page": 2, "id": "p_14", "count": 3 }]
```

1件は、あるページのある対象（`id`）にある1種類の文字で、`count` はそこに出てくる個数です。渡す前に、その文字を別の文字か画像に替えてください。書体を指定していない文字は M PLUS 1p・Noto Sans Symbols・STIX Two Math で描くので、この3つに無い漢字は、日本語フォントの無い環境ではここに入ります。組み直しで表示できた文字は、指定の書体と補った書体の組ごとに `data.fontFallbacks`（`font` と `fallback`、最初に出てくる `page` と `id`）へ返します。どちらも、あるだけなら終了コードは 0 で、PDF を書き出します。数式の中で指定した書体は補いません。ただし、数式の否定記号の欠落は等号などの意味が逆になるため、`local check --paper` では `missingGlyphs` に残し、PDF・ページ PNG の出力時はエラーで止めます。四角の記号「□」は、指定の書体が描けるなら補わず、欠けた文字にも数えません。画像内の文字や絵文字の組み合わせは調べないので、目で確認してください。

**フォント**はアプリと同じ書体を同梱しています（M PLUS 1p・Noto Serif JP・Noto Sans Symbols・STIX Two Math は SIL OFL 1.1、KaTeX と MathLive の数式フォントは MIT。WOFF2 でおよそ 9MB）。VM に日本語フォントを入れる必要はありません。Linux の Chromium は画面倍率 1 で字送りを整数ピクセルに丸めるため、文字の位置がアプリの画面から1ピクセル未満ずれます（見本の教材では行とページは同じで、96dpi で文字の位置のずれは最大 0.69px。アプリの PDF と同じ比較・同じ上限で CI の `cli-pdf` が確かめています）。`sigma.cjs` を配布するときは、リポジトリの `THIRD_PARTY_NOTICES.md` を一緒に置いてください。

`local preview --flow-width` の PNG でも、本文に指定した M PLUS 1p・Noto Serif JP と補助記号の書体を同梱ファイルから読みます。指定のない本文は M PLUS 1p です。公開サイトの閲覧環境や独自の CSS は再現しません。同梱外の書体や字形の欠落は、紙面用の `local check --paper` と PDF でも確認してください。

**通信**: 教材と画像は CLI が共同編集サーバーから読み、Chromium に渡します。共有したときの画像は保存時のハッシュを確かめ、合わなければ `INVALID_ASSET_RESPONSE` で止まります（共有を始めたあとにアプリで足した画像は、アプリと同じくサーバーが返したものを使います）。Chromium は名前解決を止めて起動し、同梱した表示部品以外への要求はすべて断るので、描画中に外部と通信しません。一時的なプロファイルは終了時に消します。

失敗したときの `error.code` は次のとおりです。サーバーが断ったときは、ほかのコマンドと同じくサーバーの理由がそのまま入ります。

| `error.code` | 意味 |
| --- | --- |
| `CHROMIUM_NOT_FOUND` | Chromium が見つからない。`error.nextAction` のコマンドで入れるか、`SIGMA_CHROMIUM` を指定する |
| `CHROMIUM_LAUNCH_FAILED` | Chromium を起動できない。OS のライブラリが足りないことが多い（`setup-chromium --with-deps` で OS のライブラリを入れて確かめ直す） |
| `PDF_LAYOUT_FAILED` | 紙面の準備が期限内に終わらない、ページの読み込み中に Chromium が終了した、または途中でページ割りが変わった。1回だけ再試行する |
| `PDF_MATH_NEGATION_MISSING` | 数式の否定記号を描けない。対象のページ・ID・文字コードを確認し、数式の書体を標準に戻してから再確認する |
| `PDF_IMAGE_UNAVAILABLE` | 教材の画像を読めない。画像を欠いた PDF は作らない |
| `INVALID_ASSET_RESPONSE` | サーバーが返した画像が、教材が名指しした中身（ハッシュ）と違う。PDF は作らない |
| `PDF_ASSETS_MISSING` | この `sigma.cjs` に表示部品が含まれていない、または壊れている |
| `INVALID_OUTPUT` | 出力先が `.pdf` でない、フォルダが無い、書き込めない、PNG フォルダが空でない（`error.nextAction` に消すファイルか別のフォルダを示す） |
| `INTERRUPTED` | SIGHUP・SIGINT・SIGTERM で中断した。その実行の出力は片付けてあり、同じコマンドで実行し直せる（終了コードはそれぞれ 129・130・143） |

ソースから作る場合は、デスクトップ版の静的ビルドを先に作ってから CLI を作ります。`out/print.html` が無いと、`--require-pdf` を付けたビルドは止まり、付けないビルドは PDF を書き出せない `sigma.cjs`（`PDF_ASSETS_MISSING`）になります。`sigma.cjs` はおよそ 26MB です（表示部品 482 ファイル・23.9MB を Brotli で圧縮して末尾に入れています。`pdf` 以外のコマンドは読みません）。

```sh
cd apps/desktop
NEXT_PUBLIC_TARGET=desktop pnpm exec next build
pnpm run sigma:build --require-pdf
```

## アカウントを削除する

`account delete` は、アプリのアカウントメニューにある「アカウントを削除」と同じ操作です。共有サーバーはエージェント用トークンでの削除を断るので、実行するたびにブラウザで Google にサインインします。このサインインは保存せず、終わったら破棄します。ブラウザが開かないときは、標準エラーに出る URL を同じコンピューターのブラウザで開いてください。

`--yes` を付けずに実行すると、削除されるもの、残るもの、ほかの人がメンバーの共有教材の一覧、支払い中の購読を `data` に返すだけで、何も削除しません。内容を利用者に見せて同意を得てから、`--yes` を付けて実行します。ほかの人がメンバーの共有教材があるときは `--delete-shared-materials`、支払い中の購読があるときは `--cancel-subscription` も必要です。足りないときは `OWNED_SHARED_MATERIALS` か `SUBSCRIPTION_ACTIVE` で止まり、何も削除しません。購読はすぐに解約し、残りの期間は返金しません。この端末の中だけにある教材と、`sigma` の状態ディレクトリは消えません。

```sh
node sigma.cjs account delete
node sigma.cjs account delete --yes --delete-shared-materials --cancel-subscription
```

接続先がまだ削除に対応していないときは `ACCOUNT_DELETION_UNAVAILABLE` を返し、何も削除しません。`ACCOUNT_DELETION_INTERRUPTED` は途中で止まった可能性があることを表します。同じコマンドをもう一度実行すると、続きから最後まで削除します。どちらも解決しないときは、プライバシーポリシーの窓口（X の @chocoschools）へ連絡してください。

## ボットで使う

- **Grok Bot** はクラウドの computer に `sigma.cjs` を配置し、`node --version` と `node sigma.cjs status` を実行します。Grok Bot のクラウド computer とコマンドラインの資格情報はアカウント内の Bot 間で共有されるため、トークンをその computer 上の Bot が利用できる前提でスコープを設定します。 [Grok Bot のクラウド computer](https://docs.grok.com/grok-bot/computer-and-apps)
- **OpenAI dots / Codex** などで実行環境を使える場合は、その環境に検証済みの `sigma.cjs` を置き、Node.js と CLI の版、`doctor` と同梱スキルで作業前に確認します。v0.555.0 は Linux x64 でローカル教材の作成・読込・PDF 出力を確認しました。次回も同じ作業フォルダ、CLI、Chromium や secret を使えるとは仮定せず、毎回確認します。共有接続は `check-server`、トークンで使える範囲は `status` で別々に確認します。 [dot の computers](https://learn.chatgpt.com/docs/dots/computers-and-apps) ・ [Codex Cloud](https://learn.chatgpt.com/docs/cloud)
- **Claude Duet** の VM での任意コマンド実行と HTTPS の外部接続は未確認です。VM 上でファイルを配置でき、端末を使える場合は `node --version` と `node sigma.cjs status` を順に実行します。

### Meta Muse

- Muse に `sigma.cjs` を配置し、書き出した `SKILL.md` をそのまま渡して「sigma CLI をカスタムコネクタとして使う」と頼みます。VM に Node.js 24 がなければ導入し、`node sigma.cjs status` で接続を確認します。 [Muse のカスタムコネクタと実行環境](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- エージェント用トークンはチャットに貼らず、Muse の安全な入力（Secure Credentials Store）からコネクタに `SIGMA_AGENT_TOKEN` として渡します。CLI は受け取った代替の値を `Authorization: Bearer` に載せます。Muse の設計では Sentinel が許可した通信で、出口で実際の資格情報に差し替えます。 [Muse の資格情報とネットワーク通信](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- Sentinel が `SIGMA_COLLABORATION_URL` のドメインへの通信を確認したら、同じ用途で繰り返し使う場合に「常に許可」が表示されれば選びます。CLI 実行時の通信先はそのドメインだけです。CLI や Node.js を導入する際のダウンロード先は別に許可します。 [Muse の安全性とプライバシー](https://muse.ai/security-and-privacy)

Muse の実 VM での Node.js の標準搭載、カスタムコネクタへの資格情報の受け渡しと差し替え、CLI の実行、リモート MCP の利用は未確認です。

## 配布方法

配布する `sigma.cjs` は、Release が済んだコミットから作ります。接続先だけを渡し、サーバーの revision は渡しません（渡しても使いません）。`account delete` のサインインに使う認証サーバーの接続先と公開用の key も渡します（アプリと同じ値で、秘密の key ではありません）。`SIGMA_STUDIO_REQUIRE_COLLABORATION_CONFIG=true` を付けると、アプリの Release と同じく、この3つが無い・公開の HTTPS オリジンでない・公開用の key でないときに作らずに止まります。作ったら、配る前に今の本番との互換を確かめます。読むのは公開の `/health` と `/contract` だけで、トークンは使いません。

```sh
cd apps/desktop
NEXT_PUBLIC_TARGET=desktop pnpm exec next build
SIGMA_STUDIO_REQUIRE_COLLABORATION_CONFIG=true SIGMA_COLLABORATION_URL="<本番の共有サーバーの HTTPS オリジン>" \
  SIGMA_SUPABASE_URL="<本番の認証サーバーの HTTPS オリジン>" SIGMA_SUPABASE_ANON_KEY="<公開用の publishable key>" \
  node scripts/build-sigma-cli.mjs --require-pdf
# 手元の環境変数に頼らず、作ったファイルだけで確かめる
env -u SIGMA_COLLABORATION_URL -u SIGMA_COLLABORATION_REVISION node dist-cli/sigma.cjs check-server
```

`ok` が true で、`server` と `revision` が今の本番のものなら配れます。`SERVER_CONTRACT_MISMATCH` なら、作ったコミットがサーバーの写しとずれています。サーバーを配備し直した後も、配布済みの `sigma.cjs` で同じ確認をすると、つながらなくなっていないかが分かります。

アプリを出さずに CLI だけを配るときは、版を上げてマージしたコミットに `cli-v<版>` のタグを付け、`gh release create cli-v<版> --latest=false` で Release を作ります。`v*` のタグはアプリの Release と npm の公開を動かし、latest の Release はアプリの自動更新と Microsoft Store の配布が読むためです。

配布先を決めたら、[`CLI.md`](../CLI.md) の導入リンク、または成果物の HTTPS URL と SHA-256 を添えて案内します。リポジトリの `apps/desktop/cli/install-sigma.sh` は、macOS / Linux のどちらでも `--latest`（`v*`・`cli-v*` から最大バージョンを自動選択）・`--tag <tag>`・従来の 3 引数（`<https-asset-url> <sha256> <destination>`）のすべてに対応し、検証済みの `sigma.cjs` を配置して Chromium が無ければ `setup-chromium` でヘッドレスシェルまで整えます（Chromium 導入を省く場合は `--skip-chromium`、Linux 非 root で `sudo` を使って OS パッケージまで導入したい場合は `--with-deps`、root コンテナ等で OS パッケージ導入を省く場合は `--without-deps`）。

```sh
sh install-sigma.sh --latest ./sigma.cjs
sh install-sigma.sh --tag cli-v0.2026.941 ./sigma.cjs
sh install-sigma.sh "$SIGMA_CLI_ASSET_URL" "$SIGMA_CLI_SHA256" ./sigma.cjs
```

単体ファイルには台帳の排他に使う `fs-native-extensions` の Linux（x64 / arm64）および macOS（x64 / arm64）バイナリが含まれます。実行時は `TMPDIR` 配下で一時展開するため、ネイティブモジュールをロードできる書き込み可能なディレクトリが必要です。Node.js のない VM 向けには SEA が候補です。Node 24 の SEA ではネイティブモジュールを一時ファイルに展開して読み込めます。公式文書には Linux arm64 の Docker コンテナ上で postject した ELF の制約があるため、配布する場合はアーキテクチャ別に実行まで検証します。 [Node.js 24 の SEA](https://nodejs.org/download/release/v24.22.1/docs/api/single-executable-applications.html)
