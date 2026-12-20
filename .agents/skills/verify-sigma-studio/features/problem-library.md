# 問題ライブラリから問題を追加する

利用者はメニューの「問題」で問題ライブラリを開き、受験数学研究所やライブラリの問題を探して「取り込む」を押し、取り込み先 (開いている教材か新しい教材) と位置を選ぶ。問題は解答や図ごと教材に入り、保存され、元に戻すと一度で消える。

## Sub-features

- `library-open` 「問題」で「問題ライブラリ」が開き、取得元ごとの問題が並ぶ。ログインしていないと「問題検索APIの認証が未設定です。…」と出る。
- `library-insert-open` 「取り込む」→「開いている教材に追加」で、選んだ位置に問題が入る。
- `library-insert-new` 「新しい教材として取り込む」で、問題だけの教材ができる。
- `library-without-solution` 「解答を含める」を切ると、解答と解答の図は入らない。
- `library-undo` 取り込みは1回の編集で、元に戻すと問題と図が一緒に消える。

## How to get to it (user POV)

- メニュー「問題」を押す (ダイアログ「問題ライブラリ」)。
- メニュー「挿入」→「問題」は空の問題枠を入れる (ライブラリではない)。
- AI に「整数の良問を5問」と頼んで集める (AI の接続が要る。このマップでは扱わない)。

## Driving it with sigma-verify

Preconditions:

- `sv launch --run library --fresh` のあと `sv doctor --run library` が `HEALTHY`。`export SIGMA_VERIFY_RUN=library`。
- ライブラリは共有サービスにログインしたアカウントで取得する。使い捨てのデータにはログインが無いので、外部サービスとの境目 (main プロセスの `problems:*`) だけを差し替える: `sv run .agents/skills/verify-sigma-studio/scripts/stub-problem-library.mjs`。受験数学研究所の「整数の確認問題」(解答なし) と、ライブラリの「検証用ライブラリ問題」(解答付き) の2件を返す。画面・取り込みのダイアログ・保存は本物のまま。

- **ログインが無いとき (`library-open`)。** 差し替える前に `sv click --role button --name 問題 --exact`。ダイアログ「問題ライブラリ」に「問題検索APIの認証が未設定です。管理者に接続設定を確認してください。」と「もう一度読み込む」が出る。`sv snapshot --within 'role=dialog[name="問題ライブラリ"]' --out library/01-unconfigured.aria.yml`。閉じる: `sv click --role button --name 閉じる --within 'role=dialog[name="問題ライブラリ"]'`。
- **開く (`library-open`)。** `sv run .agents/skills/verify-sigma-studio/scripts/stub-problem-library.mjs`、`sv click --role button --name 問題 --exact`、`sv wait --selector 'article[data-source="library"]'`。取得元「すべて」「受験数学研究所」「検証用ライブラリ」と、記事「整数の確認問題」「検証用ライブラリ問題」が並ぶ。`sv screenshot --out library/02-list.png`。
- **開いている教材に入れる (`library-insert-open`)。** `sv click --role button --name 取り込む：検証用ライブラリ問題`。ダイアログ「取り込み先を選ぶ」で「開いている教材に追加」が選ばれている。`sv click --role button --name 取り込む --exact --within 'role=dialog[name="取り込み先を選ぶ"]'`。「問題ライブラリ」が閉じる (`sv assert --role dialog --name 問題ライブラリ --count 0 --timeout 60000`)。`sv saved` に `problem` が1つ増え、`text` に問題文「放物線 y=x^2 と直線 y=x+2 で囲まれた部分の面積を求めよ。」と解答「交点は x=-1, 2。面積は 9/2。」。`sv screenshot --out library/03-inserted.png`。
- **位置を選ぶ。** 問題のある教材でもう一度「取り込む」を押すと、「追加する位置」に「先頭に入れる」「末尾に入れる」「「問題 1 …」の後に入れる」などの radio が出る。選んだ位置に入ったことを `sv saved --file <fileId> --json` の `content` の並びで確かめる。
- **解答なし (`library-without-solution`)。** 「問題ライブラリ」で `sv click --role switch --name 解答を含める` を切ってから取り込む。入った `problem` の `solution` が空。
- **元に戻す (`library-undo`)。** `sv press --key ControlOrMeta+z`。直前に入れた問題が保存データからも消える。
- **再起動後も残る。** `sv restart` のあと `sv saved` が同じ。差し替えは再起動で消えるので、もう一度ライブラリを開くなら `sv run .../stub-problem-library.mjs` から。

## Gotchas

- 本物のライブラリで確かめるにはログインが要る。共有サービスの接続先を入れて起動し、利用者本人がログインする (その場合は本物のアカウントで検索するだけで、書き込みはしない)。
- 空の教材に問題を入れると、教材名が問題文の冒頭になる (題名を付けていないため)。
- 受験数学研究所の問題は TeX の文字列で届き、ライブラリの問題は教材の形で届く。図の付き方を確かめるときはライブラリの問題を使う。
- 自動化された回帰の検査: `tests/electron/problem-library-insert.spec.ts` (位置・図・解答なし・元に戻す・再読み込み)、`tests/electron/problem-library-progressive.spec.ts`。
