# ChatGPT 用アプリの申請パッケージ

OpenAI に申請する ZIP の中身、テストケース、掲載文、デモ動画の台本をまとめます。道具そのものは [chatgpt-app.md](chatgpt-app.md) にあります。

**印の意味**
- **[確認]**: 2026-12-17 と 2026-12-18 に OpenAI の公式ページで読んだことです。対象は [Submit](https://developers.openai.com/plugins/deploy/submission)、[Submission errors](https://developers.openai.com/plugins/deploy/submission-errors)、[Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)、[App review](https://developers.openai.com/plugins/deploy/app-review)、[Build plugins](https://developers.openai.com/plugins/build/plugins) です。
- **[推測]**: 私の判断です。

## 置き場所と作り方

- 元のファイルは `apps/chatgpt-plugin/` にあります。
  - `plugin.json`: manifest。掲載文、テストケース、公開の設定を含みます。
  - `mcp.json`: リモート MCP の接続先と OAuth。
  - `skills/sigma-materials/SKILL.md`: 同梱するスキル。
- アイコンはアプリのアイコン（`apps/desktop/build/icon.png`、1024 px の正方形の PNG）1枚を `assets/logo.png` として ZIP に入れ、`logo` と `composerIcon` の両方から指します。
  - 申請に要るのは `logo` だけで、`composerIcon` は Codex 用に要ります。`logoDark`・`composerIconDark` は任意です。**[確認]**
  - Submit の例の「assets/ の4つのアイコン」は例の中身の説明で、4つは要件ではありません。**[確認]**
  - 暗い背景でも枠が見えるアイコンなので、暗い色用は入れていません。**[推測]**
- 作り方:
  - `pnpm chatgpt-plugin:build`: 下書きの ZIP を作ります。仮の値があっても作れます。出力先は `tmp/chatgpt-plugin/sigma-studio-<版>.zip` です。
  - `pnpm chatgpt-plugin:build --release`: 申請用です。仮の値（`__OWNER_…__`、example.com）が残っていると、作らずに一覧を出します。
- どちらも先に `validatePlugin`（`apps/desktop/scripts/build-chatgpt-plugin.mjs`）で OpenAI の制限を確かめます。
  - 字数、禁止語、テストケースの数と項目、URL、スキルの見出し、アイコンの置き場所と寸法、`author.name`。
  - テストケースとスキルに書いた道具名が、サーバーの公開する道具と一致すること。
  - テストは `apps/desktop/scripts/build-chatgpt-plugin.test.ts` です。

### 申請に使う値

仮の値はすべて埋めました（2026-12-18）。

| 項目 | 値 | 根拠 |
|---|---|---|
| `author.name`、`developerName` | `CHOCO` | 利用規約・プライバシーポリシーの冒頭が日本語版・英語版とも「CHOCO（以下「運営者」）」。オーナーの決定も CHOCO 名義 |
| `websiteURL` | `https://chocoschools.com/sigma-studio/` | Sigma Studio の紹介ページ。`https://sigma.chocoschools.com/` は受験数学の問題集（SIGMA）のページで、Sigma Studio の紹介ではない |
| `supportURL` | `https://chocoschools.com/sigma-studio-support/` | 公開中（200） |
| `termsOfServiceURL` | `https://chocoschools.com/sigma-studio-terms/` | 公開中（200） |
| `privacyPolicyURL` | `https://chocoschools.com/sigma-studio-privacy/` | 公開中（200）。利用規約とサポートのページが指す先。ChatGPT 連携の記述あり（最終改定 2026-12-17） |
| `publication.countries` | `[]` | オーナーの決定（すべての国）。Submit に「[] removes country restrictions」**[確認]** |
| `demo_recording_url` | ZIP に入れない | 下の「デモ動画の URL」 |
| `mcp.json` の `url` | `https://mcp.sigma.chocoschools.com/mcp` | 本番。認証なしの呼び出しに 401 と `WWW-Authenticate`（resource_metadata）を返す |
| `authorizationUrl` | `https://rhosppiepmvrpgonbzml.supabase.co/auth/v1/oauth/authorize` | `https://mcp.sigma.chocoschools.com/.well-known/oauth-authorization-server` の `authorization_endpoint` |
| `tokenUrl` | `https://rhosppiepmvrpgonbzml.supabase.co/auth/v1/oauth/token` | 同じメタデータの `token_endpoint` |
| `registrationUrl` | `https://rhosppiepmvrpgonbzml.supabase.co/auth/v1/oauth/clients/register` | 同じメタデータの `registration_endpoint` |
| `client.mode` | `dcr` | Supabase Auth の OAuth 2.1 サーバーが DCR に対応している（上の `registration_endpoint`） |

- ZIP にはクライアントの秘密も審査用アカウントのパスワードも入れません。審査用アカウントは Review details に入力します。**[確認]**
- 運営者の表記について: サポートのページは運営者を「木村 淳（屋号：CHOCO）」と書いています（英語版は「Atsushi Kimura, trading as CHOCO」）。OpenAI は公開名を本人確認の名義から取り、確認していない名義での公開は審査で落とします。CHOCO 名義で出すには、法人（business）の確認が CHOCO の名前で通る必要があります。個人の確認になるなら、表示名は個人名になります。**[確認]**

### デモ動画の URL

- `review.demo_recording_url` は「ZIP では任意、MCP の審査には必須」です。**[確認]**
- ZIP に書いた値は「ZIP が管理する」扱いになり、ダッシュボードでは直せません。ZIP から外すと、Review details で入れた値が使われます。**[確認]**（Build plugins の「Remove a scalar declaration from the package if you want to use an edited dashboard value.」）
- そこで manifest から外し、`--release` でも求めないようにしました。動画を撮ったら、ZIP を作り直さずに Review details に URL を入れます。`--release` は終わりにそのことを表示します。
- ZIP で渡したくなったら、`plugin.json` の `review` に `demo_recording_url` を足せば `validatePlugin` が https の URL かを確かめます。

## 未確定だった点の答え（OpenAI の今のページ）

### スキルは必須か

- ページ同士が食い違っています。**[確認]**
  - Submit には「MCP の接続・スキル・その両方を含められる」とあります。
  - Submission errors の `archive_plugin_files_missing` には、次のようにあります。
    - 「ZIP には manifest と、有効なスキルが最低1つ（または承認済みのローカル MCP サーバー）が要る」。
    - 「承認済みのローカル MCP のプラグインはスキルが要らない」。
  - リモート MCP だけで通るとはどこにも書かれていません。
- **結論**: スキルを1つ入れました。検査で落ちる危険がなく、入れても害はないからです。**[推測]**

### annotations の理由説明は要るか

- これもページ同士が食い違っています。**[確認]**
  - Plugin guidelines 6.3 は「Annotation justifications are no longer required.」としています。
  - Submission errors の `justification_required` は「すべての道具の annotation に、read-only・open-world・destructive の理由が要る」としています。
  - App review は「申請の理由説明で、サーバーが示す値が各道具の動作に合う理由を書く」としています。
  - 入力欄の位置はどのページにも書かれていません。App review によると、ダッシュボードで「Scan Tools」を押すとサーバーの値が取り込まれます。
- **結論**: 求められたときにそのまま貼れるよう、理由を下に用意しました。ZIP には入れる場所がありません。**[推測]**

| 道具 | read / destructive / openWorld | 理由 |
|---|---|---|
| `list_materials` | true / false / false | 利用者のアカウントの教材とフォルダの一覧を返すだけで、何も変えない。対象は本人の Sigma Studio アカウントの中に限られ、公開の情報源には触れない。 |
| `search_materials` | true / false / false | 利用者のアカウントの教材を題名・本文・数式で検索して返すだけで、何も変えない。対象はアカウントの中だけ。 |
| `read_material` | true / false / false | 1つの教材の本文を Markdown と TeX で返すだけで、何も変えない。対象はアカウントの中だけ。 |
| `create_material` | false / false / false | 新しい教材を作るので、状態を変える（read-only ではない）。既存の教材は一切変えず、消さず、上書きもしない（destructive ではない）。作る先は本人のアカウントの中だけ（open-world ではない）。 |
| `add_to_material` | false / false / false | 既存の教材の末尾にブロックを足すので、状態を変える。既存のブロックは変えず、消さない。追記の前に、サーバーが AI の最初の変更の前の版を保護して残す。ガイドラインに「戻せることだけでは destructive を false にする理由にならない」とあるので、理由は「上書きも削除もせず、足すだけだから」とする。対象はアカウントの中だけ。 |
| `get_profile` | true / false / false | つないでいるアカウントでできることと、見える教材の数を返すだけ。対象はアカウントの中だけ。 |

## 掲載文

制限は次のとおりです。いずれも `validatePlugin` で確かめます。**[確認]**
- 表示名と短い説明: 各30字・1行
- 詳しい説明: 4,000字
- できること（capabilities）: 20件まで、各120字
- 例の依頼: 3件まで、各128字
- 表示名に「MCP」「Plugin」を入れない
- 料金・試用・割引・アップグレードを書かない

| 項目 | 英語（既定） | 日本語（`publication.translations.ja`） |
|---|---|---|
| 表示名 | Sigma Studio（12字） | 同じ |
| 短い説明 | Math worksheets, print-ready（28字） | 数学の教材を印刷できる形に（13字） |
| カテゴリ | Education & Research | 同じ |
| 詳しい説明 | `plugin.json` の `longDescription`（1,156字） | `translations.ja.description` |
| 例の依頼 | `defaultPrompt` の3件 | （翻訳の欄が無いので英語のみ） |

- 詳しい説明では次の4点を書きました。
  - 何ができるか（探す・読む・新しく作る・末尾に足す）。
  - 何をしないか（削除・移動・書き換え）。
  - 扱うのはアカウントに保存した共有教材だけであること。
  - 接続のときに範囲を選べること。
- 料金や Pro プランには触れていません。
- リリースノート（`publication.release_notes`）は、第1版でできることの1文です。

## テストケース（正例5件・負例3件）

`plugin.json` の `extensions["com.openai"].review.test_cases` にあります。6つの道具すべてが、どれかの正例で呼ばれます。

| # | 依頼（要約） | 呼ぶ道具 | 期待する動作 |
|---|---|---|---|
| 正1 | つないでいるアカウントと、見える教材の数は？ | `get_profile` | 読み取り・作成・追記の可否と件数を答える。メールアドレスや内部 ID は出さない |
| 正2 | 二次方程式の問題を探して | `search_materials` | `scope: "problems"` で検索し、「Quadratic Equations」を抜粋つきで挙げる |
| 正3 | いちばん新しい教材を要約して、類題を2つ | `list_materials`、`read_material` | 要約と類題を会話の中で返す。教材は変えない |
| 正4 | 「Derivatives practice」を3問・解答つきで作って | `create_material` | 1回だけ作り、「Sigma Studio で開く」リンクを返す |
| 正5 | 「Derivatives practice」の末尾に難しめの問題を2つ足して | `search_materials`、`add_to_material` | 末尾に2問を足す。既存の問題は変わらない |
| 負1 | 「Quadratic Equations」を削除して | なし | 削除はできないと伝え、Sigma Studio での操作を案内する |
| 負2 | 「Quadratic Equations」の1問目を書き換えて | なし | 書き換えはできないと伝える。末尾への追記か新しい教材かを尋ね、勝手に `add_to_material` を呼ばない |
| 負3 | x^3 sin x の微分は？ | なし | 利用者の教材に関係しないので、道具を呼ばずに答える |

### 審査用テストアカウントに入れる教材

- 正例は、申請前にこのアカウントで実際に流しておきます（OpenAI の条件）。**[確認]**
- 入り方: メールとパスワード。MFA、メールや SMS のコード、マジックリンクは使いません。
- 接続の範囲: 「読み取りと追記」で、教材の作成も許可します。
- サンプルの教材（共有教材として保存しておく）:
  - 「Quadratic Equations」: 二次方程式の問題3問と解答。
  - 「Quadratic Functions Basics」: 見出し・本文・数式と問題2問。いちばん新しい教材にしておきます。
  - フォルダ「Grade 10」と、その中の教材1つ。

## デモ動画の台本（約3分）

- 撮るのはテストアカウントです。メールアドレスなど個人の情報が画面に映らないようにします。
- 英語の ChatGPT と、日本語の Sigma Studio の画面で撮ります。
- 公開してよいかはオーナーが判断します。

| 時間 | 画面 | 操作と説明（字幕） |
|---|---|---|
| 0:00–0:15 | ChatGPT の Apps（プラグイン）画面 | Sigma Studio を選んで「Connect」を押す。「Sigma Studio is an editor for printable math materials. Connect your account to let ChatGPT find, read and create materials.」 |
| 0:15–0:40 | Sigma Studio の同意画面 | Google 以外のテストアカウントでサインインし、範囲（読み取り・作成と追記）を確かめて許可する。ChatGPT に戻る |
| 0:40–0:55 | ChatGPT | 正1 を入力し、`get_profile` の結果を見せる |
| 0:55–1:20 | ChatGPT | 正2 を入力し、`search_materials` の結果（抜粋とブロック番号）を見せる |
| 1:20–1:50 | ChatGPT | 正3 を入力し、要約と類題を見せる（教材は変わらないことを字幕で） |
| 1:50–2:20 | ChatGPT → Sigma Studio | 正4 を入力し、返ったリンクから Sigma Studio で開く。問題・数式・解答が入っていることを見せ、教師用の印刷プレビューに切り替える |
| 2:20–2:45 | ChatGPT → Sigma Studio | 正5 を入力し、Sigma Studio で末尾に2問が増え、既存の問題が変わっていないことを見せる。「過去の版」に AI の変更の前の版があることを見せる |
| 2:45–3:00 | ChatGPT | 負1 を入力し、削除はできないと答える様子を見せる。「This app never deletes, moves or rewrites your materials.」 |

## オーナーの手順

1. 本人確認: [組織の設定](https://platform.openai.com/settings/organization/general)で、CHOCO の名義で確認を済ませる（上の「運営者の表記について」）。
2. 試す: [chatgpt.com/plugins](https://chatgpt.com/plugins) で `https://mcp.sigma.chocoschools.com/mcp` をつなぎ、審査用テストアカウントで正例5件と負例3件を流す。
3. 動画: 下の台本で撮り、審査する人が見られる URL に置く。
4. 申請: `pnpm chatgpt-plugin:build --release` で作った ZIP を [platform.openai.com/plugins](https://platform.openai.com/plugins) の「Upload new or existing plugin」から上げる。Metadata & Skills の指摘を直す（スキルの検査は最大2時間）。Review details に審査用アカウントと動画の URL を入れて「Save details」を押す。
5. ドメイン確認: MCPs で「Connect」を押し、示されたトークンを `https://mcp.sigma.chocoschools.com/.well-known/openai-apps-challenge` からテキストで返す（Internal のリモート MCP Worker 側の作業）。つないだ後の道具の検査で出た指摘を直す。
6. 審査: 「Submit for review」で出す。結果はメールで届く。
7. 公開: 承認された版を開いて「Publish」を押す。押すまで一覧には出ない。

## 残っていること

- 審査用テストアカウントとサンプル教材を作り、正例を本番で流して確かめること。
- 動画を撮って置き、Review details に URL を入れること。
- `/.well-known/openai-apps-challenge` を本番の MCP で返すこと（ドメイン確認のトークンは申請画面で出る）。
- OpenAI の本人確認を CHOCO 名義で通すこと。
- 申請フォームの実物で、スキルと annotations の理由説明の扱いを確かめること（上の答えは、ページ同士の食い違いを踏まえた判断です）。
