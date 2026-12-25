<p align="center">
  <a href="https://chocoschools.com/sigma-studio/"><img src="docs/images/hero-abstract.jpg" alt="Sigma Studio — チョークで描いたΣと、理系の発想が広がるキャンバス" width="900" /></a>
</p>

<h1 align="center">Sigma Studio</h1>

<p align="center">
  <strong>数式・図形・グラフ、全部ひとつ。</strong><br />
  理系の教材を作る、オープンソースのデスクトップアプリ（Windows・macOS）。
</p>

<p align="center">
  文章・数式・図形・グラフ・問題と解答を1つの教材にまとめて編集し、PDF に出力できます。<br />
  AIに編集案を出させたり、仲間と同じ教材を共同編集したりもできます。
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9PLZ8T3XVQM1?mode=direct"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Microsoft Storeから入手（Windows版）" height="48" /></a>
  <a href="https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest"><img src="docs/images/download-macos.svg" alt="macOS版をダウンロード" height="48" /></a>
  <a href="https://chocoschools.com/sigma-studio/#try"><img src="docs/images/demo.svg" alt="公式サイトでデモを試す" height="48" /></a>
</p>

<p align="center">
  <a href="https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest"><img src="https://img.shields.io/github/v/release/Atsu-Taiyo/SIGMA-Studio?style=flat-square&label=release&color=f28a18" alt="最新リリース" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-171717?style=flat-square" alt="対応OS: Windows / macOS" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-171717?style=flat-square" alt="MIT License" /></a>
  <a href="https://discord.gg/BsbcBQXbT"><img src="https://img.shields.io/badge/Discord-参加する-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Discordに参加する" /></a>
</p>

<p align="center">
  <a href="https://sigma.chocoschools.com/docs/"><strong>使い方ガイド</strong></a> ·
  <a href="#demo">動画で見る</a> ·
  <a href="#install">入手する</a> ·
  <a href="CLI.md">CLI（AIエージェント）</a> ·
  <a href="#features">できること</a> ·
  <a href="#develop">開発する</a> ·
  <a href="https://discord.gg/BsbcBQXbT">Discord</a> ·
  <a href="https://chocoschools.com/sigma-studio/">公式サイト</a>
</p>

> [!TIP]
> 操作の手順は Web の **[使い方ガイド](https://sigma.chocoschools.com/docs/)** にまとめています。インストールから、数式・図形・PDF・共同編集・AI・CLI まで、実際の画面と押す場所の印つきで説明しています。

<a name="demo"></a>

## 動画で見る

デスクトップ版の実際の画面です。どれも撮影用のアプリで撮り、外部への通信と実際の AI は使っていません。

### 教材を作って、数式を入れる

<p align="center">
  <a href="https://sigma.chocoschools.com/docs/math/"><img src="docs/images/videos/create-and-math.gif" alt="ワークスペース画面で新しい教材を作り、本文に y = ax² + bx + c と、分数を使った x = −b/2a の数式を入れる操作" width="900" /></a>
</p>

「新規」から教材を作り、ツールバーの Σ か <kbd>Ctrl</kbd>+<kbd>M</kbd> で数式を入れます。分数は <kbd>Ctrl</kbd>+<kbd>/</kbd> です。→ [教材の作成と開き方](https://sigma.chocoschools.com/docs/create/) · [数式の入力](https://sigma.chocoschools.com/docs/math/)

### 図形を描いて、右クリックのメニューで操作する

<p align="center">
  <a href="https://sigma.chocoschools.com/docs/shapes/"><img src="docs/images/videos/shape-menu.gif" alt="ツールバーの「図形」から四角形を選んで紙面に描き、水色に塗ってから、右クリックのメニューで複製する操作" width="900" /></a>
</p>

図形は画像にならず、あとから色・大きさ・重なり順を直せます。右クリックのメニューから複製・ロック・素材への追加などができます。→ [図形と線](https://sigma.chocoschools.com/docs/shapes/)

### PDF に出力する

<p align="center">
  <a href="https://sigma.chocoschools.com/docs/pdf/"><img src="docs/images/videos/pdf-export.gif" alt="「ファイル」→「出力する…」を選び、PDF の紙面を確かめる操作" width="900" /></a>
</p>

「ファイル」→「出力する…」で PDF を選び、印刷する紙面を確かめてから保存します。TeX や sigma ファイルも同じ画面から出力できます。→ [PDF・印刷・アプリ設定](https://sigma.chocoschools.com/docs/pdf/)

### 教材を共有して、招待リンクを作る

<p align="center">
  <a href="https://sigma.chocoschools.com/docs/sharing/"><img src="docs/images/videos/share-invite.gif" alt="編集画面右上の「共有」を押し、参加者の一覧を確かめてから「招待リンクを作成」で招待リンクを作る操作" width="900" /></a>
</p>

右上の「共有」から招待リンクを作り、相手に送ります。共有にはGoogleアカウントでのログインが必要です。→ [共同編集](https://sigma.chocoschools.com/docs/sharing/)

<sub>動画は `apps/desktop/tests/docs-shots/videos.ts` から毎回同じ手順で撮り直せます（[撮り方](apps/desktop/tests/docs-shots/README.md)）。</sub>

<a name="install"></a>

## 入手する

| | 入手先 |
| :--- | :--- |
| **Windows** | [Microsoft Store](https://apps.microsoft.com/detail/9PLZ8T3XVQM1)から入手できます。アップデートもストアから届きます。 |
| **macOS** | [最新リリース](https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest)から、Apple Silicon / Intel に対応する `.dmg` をダウンロードしてください。 |
| **CLI（`sigma.cjs`）** | macOS・Linux のターミナルや AI エージェント（Meta Muse・Claude Code・Codex 等）から、デザインテンプレート参照・教材の作成・検査・PDF 出力ができます。エージェントへ渡す自動導入ガイドは **[`CLI.md`](CLI.md)**、詳細な仕様は [CLI の章](https://sigma.chocoschools.com/docs/cli/)・[`docs/sigma-cli.md`](docs/sigma-cli.md) を見てください。 |
| **npm** | 教材の編集・表示を別の React アプリに組み込む [`@sigma-studio/editor`](https://www.npmjs.com/package/@sigma-studio/editor) と [`@sigma-studio/viewer`](https://www.npmjs.com/package/@sigma-studio/viewer) を公開しています（[組み込み](#embed)）。 |
| **ブラウザ** | [公式サイトのデモ](https://chocoschools.com/sigma-studio/#try)で、デスクトップ版と同じ編集画面を試せます（編集内容は保存されません）。 |

インストールの細かな手順は使い方ガイドの[インストール](https://sigma.chocoschools.com/docs/install/)にあります。

<a name="features"></a>

## できること

### AIに、任せ切らない

<p align="center">
  <a href="docs/images/screen-ai.jpg"><img src="docs/images/screen-ai.jpg" alt="Sigma Studioの実画面。漸化式のプリントに、AIが作った類題の挿入案が緑の差分で表示され、右のサイドチャットにAIとの会話が並ぶ" width="900" /></a>
</p>

- **ChatGPT（Codex）・Claude・Antigravity** を、契約中のプランのままアプリの中で使えます。Pro の利用枠があれば、内蔵の **SIGMA AI** も使えます。
- 頼んだ編集は「編集案」として届き、確かめてから取り込みます。適用するまで教材は変わりません。
- AIはアプリ内のローカルMCPを通して、本文・数式・問題・表・グラフ・図を Sigma Studio の教材として作成・修正します。
- AIとのやりとりは選んだAIサービスへ直接届き、運営者を経由しません。

使い方は使い方ガイドの [AI による教材の編集](https://sigma.chocoschools.com/docs/ai/) と [MCP の接続設定](https://sigma.chocoschools.com/docs/mcp/) にあります。

### 教材を、みんなで

<p align="center">
  <a href="docs/images/screen-collab.jpg"><img src="docs/images/screen-collab.jpg" alt="Sigma Studioの実画面。共有中の教材で、問題ごとのコメントと@メンション付きの依頼が並んでいる" width="900" /></a>
</p>

- 招待リンクを送るだけで、同じ教材を一緒に編集できます。コメントで @メンションして、作問・校正・解答チェックを分担できます。
- 通信が切れても編集は止まらず、つながれば同期します。
- 招待された人は無料です。無料プランでも、1つの教材を1人と共有できます。フォルダやワークスペースごとの共有と大人数での共有はProで使えます（[プランの説明](docs/sharing-plans.md)）。

### 良問を、解答ごと

<p align="center">
  <a href="docs/images/screen-library.jpg"><img src="docs/images/screen-library.jpg" alt="Sigma Studioの実画面。問題ライブラリに、数列・確率・整数などのおすすめの問題が並んでいる" width="900" /></a>
</p>

大学受験数学の良問を投稿・評価・共有する[りずりーの受験数学研究所](https://jukenmath.net/)と連携しています。気になった問題を、解答付きのまま教材に取り込めます。AIに「整数の良問を5問」と頼んで集めることもできます。問題ライブラリの利用にはログインが必要で、取り込んだ問題には出典が残ります。→ [問題と箱](https://sigma.chocoschools.com/docs/problems/)

### そのほか

<p align="center">
  <a href="docs/images/editor-canvas.png"><img src="docs/images/editor-canvas.png" alt="理系教材を編集中のSigma Studio。本文・数式・図形を同じページに配置できる" width="900" /></a>
</p>

| 数式は、文章の流れのまま | 図形・グラフは、あとから直せる | 問題と解答を、構造で持つ |
| :--- | :--- | :--- |
| インラインもディスプレイも、TeXの正確さで。 | 画像で固めず、編集できるオブジェクトのまま残ります。 | 問題・解答・解説を同じ文書に。教師版・生徒版を見据えた作りです。 |
| **手元の資料を取り込む** | **教材は、あなたの端末に** | **オープンソース** |
| JSON・TeX・PowerPoint・PDFから教材へ。仕上げた教材はPDFに出力できます。 | 普段の教材は端末内に保存。運営者が内容を取得・閲覧することはできません。 | MITライセンスで、ソースコードをこのリポジトリに公開しています。 |

### 教材から、解説動画まで（開発中）

<p align="center">
  <a href="https://x.com/chocoschools/status/2108427182402113723"><img src="docs/images/video-sample.jpg" alt="解説動画のサンプル。y = tan x のグラフで不等式を読み解いている場面" width="220" /></a><br />
  <sub>サンプル：tan の不等式をグラフで読む解説動画（画像を押すとXで再生できます）</sub>
</p>

Sigma Studioの問題から、図が動き、声で解説する縦型の動画を作れるようにします。公開は[X（@chocoschools）](https://x.com/chocoschools)と[Discord](https://discord.gg/BsbcBQXbT)でお知らせします。

<a name="embed"></a>

## あなたのアプリにも、Sigma Studioを

React向けのEditor・Viewerを npm で公開しています。編集機能や教材の表示を、別のアプリにも組み込めます。

| パッケージ | 用途 | ドキュメント |
| :--- | :--- | :--- |
| [`@sigma-studio/editor`](https://www.npmjs.com/package/@sigma-studio/editor) | 教材を編集する | [Editor README](packages/editor/README.md) |
| [`@sigma-studio/viewer`](https://www.npmjs.com/package/@sigma-studio/viewer) | 教材を表示する | [Viewer README](packages/viewer/README.md) |

ホスト側の状態管理や組み込み方は、[組み込みガイド](docs/embedding-guide.md)を参照してください。

<a name="develop"></a>

## 開発する

Node.js 24 と pnpm を使います。リポジトリのルートで実行してください。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

Electronアプリの開発起動は `pnpm run electron:dev` です。文書の正本はSigmaDoc JSONです。

- [開発・検証手順](CONTRIBUTING.md)
- [アーキテクチャ](docs/architecture.md)
- [組み込みガイド](docs/embedding-guide.md)
- [Sigma CLI の細かな使い方と配布の決まり](docs/sigma-cli.md)（利用者向けの手順は使い方ガイドの [CLI の章](https://sigma.chocoschools.com/docs/cli/)）
- [ローカルアプリMCP](docs/mcp-local-app.md)
- [使い方ガイドの画面写真と README の動画の撮り方](apps/desktop/tests/docs-shots/README.md)

## 一緒に育てていく

使い方の相談、ほしい機能、作った教材の話は [Discord](https://discord.gg/BsbcBQXbT) へどうぞ。開発者もいます。

「ここがうまく動かない」「こんなことができたらうれしい」。どちらも[Issue作成画面](https://github.com/Atsu-Taiyo/SIGMA-Studio/issues/new/choose)からお寄せください。「不具合報告」または「機能リクエスト」を選ぶと、フォームに沿って記入できます。GitHubアカウントが必要です。

投稿内容と添付ファイルは公開されます。教材や画像を添付する際は、生徒名などの個人情報を取り除いてください。コードの変更を提案する際は、再現手順と実行した検証を添えてください。

<p align="center">
  <strong>Sigma Studioが役に立ったら、GitHubのStarで応援してください。</strong><br />
  日々のフィードバックと応援が、開発を続ける励みになります。<br /><br />
  <a href="https://github.com/Atsu-Taiyo/SIGMA-Studio">☆ GitHubでStarを付ける</a>
</p>

## Supported by

<p align="center">
  <a href="https://sss-education.jp/"><img src="docs/images/sss-education.png" alt="SSS Education" width="300" /></a>
</p>

<p align="center">
  Sigma Studioは、<a href="https://sss-education.jp/"><strong>SSS Education</strong></a>の支援を受けて開発しています。<br />
  開発を支えていただき、ありがとうございます。
</p>

## ライセンス

[MIT License](LICENSE)。同梱する第三者コンポーネントのライセンスも適用されます。掲載素材については[画像の出典](docs/images/README.md)を参照してください。
