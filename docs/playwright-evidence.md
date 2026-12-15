# Playwright の選定と実行を照合する

最初の候補は `undo-menu`、`selection-format-retention`、`shared-peer-return` の Electron 3 spec。まず任意の検証として観測する。Required CI の必須ジョブや既存チェックは変更しない。spec 本数・ファイル名の検索結果・一覧表示だけを合格数にしない。

## まず試す

依存をインストールしたクリーンなチェックアウトのルートで実行する。出力先の親だけを作り、毎回新しい出力先を使う。

```sh
mkdir -p tmp
node --test scripts/playwright-evidence.test.mjs
node scripts/playwright-evidence-pilot.mjs tmp/pw-list --list
pnpm --filter @sigma-studio/desktop run electron:prepare
node scripts/playwright-evidence-pilot.mjs tmp/pw-first
```

- `--list` は実際の Electron 設定・引数・OS でテストを収集するだけ。実行時は新たに収集し、同じ引数で実行する。Linux では通常の Electron テスト同様、仮想ディスプレイと共有テスト用のキーリング等を準備する。実サービスの環境変数や認証情報は使わない。
- `plan.json` は期待する SHA、run、環境、予定 shard 数と対象ファイル。`list.json` は収集結果、`shard-1.json` は各試行、`audit.json` が照合結果。準備不足や異常終了で実行証跡が欠けたら終了1。テスト自体の失敗と、ビルド・環境の不備はログで区別する。失敗時の trace 等はローカルに留める。
- `renderer-key` は CDP の打鍵、`electron-menu-api` は Electron のメニュー項目を直接呼んだ結果。いずれも実 OS のキーやメニュー操作ではない。`native-os-menu: 0` は未観測。単なるタイトルからは分類しない。
- `OBSERVED` は選定された結果が揃ったこと。`OBSERVED_WITH_RETRY` は初回失敗などを別に確認する。`INCOMPLETE` は未選定・欠落・失敗などで終了1。全件が明示的に対象外なら `OS_EXCLUDED` で、合格ではない。対象外にするのは、収集時点の静的な skip と、例えば `{ type: "sigma-exclude-linux", description: "macOS 固有の操作" }` の注記が両方ある場合だけ。環境不備を OS 除外で隠さない。

## 別の job や分割実行で使う

対象の OS・arch・設定・絞り込みごとに別の run を作る。まず計画した引数で、分割なしの `--list` を1回実行する。次に同じ引数から `--list` を外し、`--shard=1/2`、`--shard=2/2` のように実行する。

- `apps/desktop` から `--reporter=list,../../scripts/playwright-evidence-reporter.mjs` を指定する。環境変数 `SIGMA_PW_RUN` は同じ検査・同じ CI 再実行番号で共通の一意な ID、`SIGMA_PW_REPORT` は実行ごとに新しい JSON ファイルの絶対パスとする。Playwright が消す output ディレクトリには置かない。
- 計画は収集前に固定する。例: `{ "run":"job-123-attempt-1", "sha":"<40桁のコミット>", "os":"linux", "arch":"x64", "total":2, "requiredFiles":["undo-menu.spec.ts"] }`。パスは Playwright の rootDir 相対。OS・project・ファイル・階層を含むテスト名・repeat 番号を照合し、retry ごとの結果は畳まずに記録する。掲載された実行結果から期待ファイルや shard 数を逆算しない。
- `node scripts/playwright-evidence.mjs audit plan.json list.json shard-1.json shard-2.json` で照合。SHA、追跡ファイルの変更、設定と選定引数のハッシュ、収集時との `--grep` の違い、0件、全 skip、重複や欠落を調べる。対象外の project や絞り込みを計画と実行の**両方**から消す変更は別途レビューする。未追跡ファイルやビルド成果物の由来は証明しない。

## 必須化の前に

同種の PR ごとに1行、`{ "prWaitMs": 123456, "workflowAttempts": 1, "audit": <audit.json の内容> }` を配列で集める。`node scripts/playwright-evidence.mjs compare before.json after.json` は PR 待ち時間の中央値・p95、初回失敗率、テスト retry 率、ワークフロー再実行率、未選定ファイル数と結果欠落数を比較する。待ち時間は PR の対象 push から必須ジョブ終了までを同じ定義で集める。テスト実行時間で代用しない。

まず既知の誤りで失敗することと複数回の安定性を確認する。隔離が必要なら理由・担当・解除条件・期限・代替検査を記録する。CI への接続、既存の全 spec の割当、実機 OS 操作、蓄積した実 PR の計測・必須化は別工程とする。
