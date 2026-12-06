---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について、Mac 上の SIGMA Studio の教材を探す・読む・編集案を出すよう頼まれたときに使う。
---

# SIGMA Studio の教材を扱う

1. ユーザーの Mac で `sigma status` を実行し、保存先とアプリの起動状況を確認する。PATH にない場合は `"/Applications/Sigma Studio.app/Contents/Resources/bin/sigma" status` を使う。
2. 教材を特定する。開いている教材は `sigma active`、一覧は `sigma list`、本文を含む検索は `sigma search "二次関数"`。候補の `fileId` が分かったら `sigma read <fileId>` で概要と revision を確認する。
3. `sigma tools` でツールを探し、`sigma tools read_local_document` のように指定して説明と `inputSchema` を読む。`sigma call get_local_app_status --input '{}'` の形式で実行する。長い JSON は `--input-file` を使う。図や問題の作成方針は `sigma skill official` で公式スキルを探し、該当する ID を渡して読む。
4. 教材の編集は提案として保存される。ユーザーが SIGMA Studio の「AI提案」で承認するまで、編集済みと報告しない。`sigma proposals list` で確認できる。利用者から判断を待つよう頼まれたら `sigma proposals wait <proposalId>` を使う。ライブラリの作成・移動・削除など、ツールの説明に直接更新とある操作は実行前に依頼内容と照らし合わせる。削除ツールに `--yes` を付けるのは利用者の明示の指示がある場合だけ。

`--agent "Grok Bot"` のように使っているエージェント名を渡すと、アプリの提案に表示される。保存先を指定された場合は各コマンドに `--profile <path>` を付ける。描画などアプリの起動が必要な機能は、同じ保存先の SIGMA Studio を起動してから実行する。
