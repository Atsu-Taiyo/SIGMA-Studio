---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について、Mac 上の SIGMA Studio の教材を探す・読む・編集案を出すよう頼まれたときに使う。
---

# SIGMA Studio の教材を扱う

1. Linux VM で `node sigma.cjs status` を実行し、保存先を確認する。作業先は `SIGMA_STUDIO_USER_DATA_DIR` または `--profile <path>` で指定する。保存先が分からない場合はユーザーに確認する。
2. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で教材を探し、`node sigma.cjs read <fileId>` で概要と revision を読む。
3. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。`node sigma.cjs call get_local_app_status --input '{}'` の形式で実行する。長い JSON は `--input-file` を使う。
4. 教材の編集は VM の保存先に提案として保存される。`node sigma.cjs proposals list` で提案を確認する。利用者のアプリで承認を確認してから編集済みと報告する。ライブラリの作成・移動・削除など、ツールの説明に直接更新とある操作は実行前に依頼内容と照らし合わせる。削除ツールに `--yes` を付けるのは利用者の明示の指示がある場合だけ。

`--agent "Grok Bot"` のように使っているエージェント名を渡すと、提案に記録される。アプリへ教材や提案が届いたかは、利用している同期手順に沿って確認する。
