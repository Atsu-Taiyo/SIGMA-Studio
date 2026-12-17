# 変更から検査を選ぶ

[利用者の操作手順](../features/README.md) を正本とし、実装の変更パスと検査を別の [索引](feature-map.json) にまとめる。これは検査の**候補**。選定数を実行数や合格数にしない。既存の Required CI はそのまま実行する。

## 使い方

リポジトリ直下、Node 24、追加依存なし。手元の変更名は `select`、コミット間の変更は `diff` を使う。

```sh
kit=.agents/skills/verify-sigma-studio
index="$kit/feature-map/check-map.mjs"
node "$index" validate
node --test "$kit/feature-map/check-map.test.mjs"
node "$index" select apps/desktop/electron/local-material-store.ts apps/desktop/cli/local.ts
node "$index" diff "$(git merge-base origin/main HEAD)"
```

- `diff` には取得済みの比較元コミット (40桁) を渡す。比較先は HEAD。未コミット分は含めない。各パスに新旧両方の索引を当て、改名の両端と削除元も見る。`alsoCheck` は推移的にたどる。手動の `select` は現在の索引のみ。改名前後を両方渡す。
- 共通のスキーマ・保存・組版・印刷、未分類パス (`needsClassification`)、比較元に索引がない初回は全候補を返す。未知のファイルを無関係とは判定しない。ID・依存・検査・タイトル断片を失ったときは `lostTargets` を出して終了1。Git が追跡できる spec の改名は同じ機能・同じ断片なら移動として扱う。意図した削除やタイトル変更もレビューする。
- `example` は代表1件のコマンドで自動実行しない。Electron は先に `pnpm --filter @sigma-studio/desktop run electron:prepare`。実操作は [手順](../SKILL.md) に従い新しい run で行う。配布 CLI 用の `cli-proof/` (#764) がない場合は `available: false`。本索引だけで CLI 検証を代替しない。

## 結果を照合する例

| 変更からたどる ID | 入力・操作 | 必要な証拠 | この結果では言えないこと |
| --- | --- | --- | --- |
| [create-save-reopen](../features/create-save-reopen.md) | 新規作成 → 題名・本文 → 保存 → 再起動 | 入力時の画面、保存データ、再起動後の同じ教材と件数 | OS のファイル関連付けも動く |
| cli-inline-reference | 合成教材の参照の隣を変更し、下書き → 確定 → 別プロセスで再読 | 参照の範囲・ID、競合拒否時の原本 hash | 共有先が存在し遷移できる |
| cli-output-profiles | 解説だけ異なる2教材を生徒・講師・解答用に出力 | 抽出文字とページ画像、取り違えの拒否、原本 hash | 編集・共有・再開や図中の解答も正しい |

選定・実行・判定を分ける。`capture` は候補 SHA、作業ツリーの汚れ、環境、明示した差し替え境界、検体・証跡・検査入力の SHA-256 を標準出力に残す。**実行直後**に同じ作業ツリーで記録する。例は #764 の `reference` の実行済み run。検体、配布バイナリ、report、操作ログ、保存ファイルを明示する。run と出力はリポジトリ外か無視対象の `tmp/` に置く。

```sh
set -- cli-inline-reference packaged-cli-local "$kit/cli-proof/fixtures/inline-reference.json" \
  "$CLI" "$RUN/report.json" "$RUN/commands.json" "$RUN/saved.sigma"
node "$index" capture "$@" > "$RUN/inputs.json"
node "$index" compare "$RUN/inputs.json" "$@"
```

`compare` は同じ引数で再計算し、不一致・汚れは `STALE_OR_DIRTY` (終了1)、一致も `REVIEW_REQUIRED`。記録されたパスを開かない。配布 CLI のビルド元が HEAD であること、実行の有無、証跡の真偽・十分性は証明しない。判定者が別途、コマンド、実行環境、配布物との対応、検体、対照を確認する。過去の PASS や PDF だけを今の実績へ繰り上げない。

## 索引の更新

- [JSON Schema](feature-map.schema.json) と `validate` で形とリポジトリ内の対応を確認する。`guide` は既存の5手順・31の Sub-feature ID と同期する。`probe` は別途実行する CLI 検査2件。`proposal` の8領域は追加の操作手順候補で、現時点の網羅性を表さない。
- `owner` は担当領域、`priority` は検査優先度、`targetOS` は確認すべき OS で実行済み OS ではない。`sourcePrefixes` はリポジトリ相対の文字列前方一致。フォルダーは末尾に `/`。全パスを列挙せず、不明なら広く検査する。
- 入口、観測可能な結果、わざと壊す対照、未検証範囲を明記する。`assertion` は関連 spec のタイトル等の断片で、実際のアサーション達成までは検査しない。未割当の新機能は `relatedTests: []` と `deferred: { "reason": "...", "until": "YYYY-MM-DD" }` (UTC、当日まで) を記入し、`assertion` は省く。
- 設計の参考: [Orca の検証台帳](https://github.com/stablyai/orca/blob/3fb159aa1408ed87a9a4dad7c9ac65eaa0496ed8/config/reliability-gates.jsonc)、[pstack の検証手順](https://github.com/cursor/plugins/blob/f99500fad55ea7f3fd1e54fc392364c0762321bc/pstack/docs/guide/06-verify-and-ship.md)。
