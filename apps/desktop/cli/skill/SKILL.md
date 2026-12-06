---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について、Mac 上の SIGMA Studio の教材を探す・読む・編集案を出すよう頼まれたときに使う。
---

# SIGMA Studio の教材を扱う

1. Linux VM にユーザーが指定した `sigma.cjs` を配置し、Node.js 24 を使う。エージェント用トークンは VM の secret から `SIGMA_AGENT_TOKEN` に設定する。会話やコマンドの引数には書かない。`node sigma.cjs status` で権限、対象範囲、有効期限を確認する。
2. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で共有教材を探し、`node sigma.cjs read <fileId>` で概要と最新の revision を読む。扱える教材は、ユーザーが共有しておりトークンの範囲内にあるものに限る。
3. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。呼び出しは `node sigma.cjs call read_local_document --input-file input.json` の形式を使う。
4. 教材の編集は共同編集サーバーにそのまま反映され、アプリにも同期される。変更内容だけ確認したいときは `--dry-run` を付ける。反映後は教材を読み直して結果を確かめる。戻す場合はアプリの「過去の版」を使う。`--yes` が必要な削除を実行するのはユーザーが明示した場合だけ。
