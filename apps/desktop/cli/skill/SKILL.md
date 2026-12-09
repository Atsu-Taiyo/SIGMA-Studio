---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について頼まれたときに使う。SIGMA Studio の共有教材を探す、読む、編集する。
---

# SIGMA Studio の教材を扱う

1. Linux VM にユーザーが指定した `sigma.cjs` を配置し、Node.js 24 を使う。エージェント用トークンは VM の secret から `SIGMA_AGENT_TOKEN` に設定する。会話やコマンドの引数には書かない。`node sigma.cjs status` で権限、対象範囲、有効期限を確認する。`AGENT_TOKENS_UNSUPPORTED` が返ったら、接続先のサーバーがまだエージェント用トークンに対応していないと利用者に伝えて止める。
2. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で共有教材を探し、`node sigma.cjs read <fileId>` で概要と最新の revision を読む。扱える教材は、ユーザーが共有しておりトークンの範囲内にあるものに限る。
3. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。呼び出しは `node sigma.cjs call read_local_document --input-file input.json` の形式を使う。
4. 教材の編集は共同編集サーバーにそのまま反映され、アプリにも同期される。変更内容だけ確認したいときは `--dry-run` を付ける。反映後は教材を読み直して結果を確かめる。`--yes` が必要な削除を実行するのはユーザーが明示した場合だけ。
5. 書き込みはトークンと教材の組み合わせごとに UTC の各分30件まで。まとめられる変更は1回の編集ツール呼び出しにまとめる。`AGENT_APPROVAL_LIMIT` が返ったら、`error.details.retryAt` まで待ち、必要な場合に同じ引数で再試行する。ほかの失敗では `error.code` がサーバーの理由になり、`error.message` と `error.nextAction` がその理由の意味と次にすることを示す。`error.retryable` が true なら `error.nextAction` のとおり待つか読み直して再試行し、false なら再試行せず `error.nextAction` に従って利用者に伝える（たとえば `AGENT_TOKEN_INVALID` はトークンの確認、`NOT_INITIALIZED` は共有したアプリでの同期を待つ）。
6. 戻したいと頼まれたら、利用者にアプリの「過去の版」を案内する。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、保護版として一覧に残る。
7. PDF にしたいと頼まれたら `node sigma.cjs pdf <fileId> 教材.pdf` で書き出す。アプリの「PDFを書き出し」（解答つき）と同じ紙面になり、教材は変わらない。`CHROMIUM_NOT_FOUND` が返ったら、`error.nextAction` のコマンド（Chromium のヘッドレスシェル、約200MB）を VM に入れてよいか利用者に確かめてから入れ、同じコマンドを再実行する。

## Meta Muse

この `SKILL.md` をそのまま Muse に渡し、「sigma CLI をカスタムコネクタとして使う」と頼む。利用者にはチャットにトークンを貼らず、Muse の安全な入力（Secure Credentials Store）を使い、コネクタに `SIGMA_AGENT_TOKEN` として渡すよう案内する。CLI には代替の値を渡す。

Sentinel が共同編集サーバーのドメインへの通信を確認したら、利用者は「常に許可」が提示された場合に選ぶ。CLI 実行時の通信先はそのドメインだけで、導入時のダウンロード先は別に扱う。Muse VM に Node.js 24 がなければ導入し、`node sigma.cjs status` で接続を確認する。Muse での Node.js の標準搭載、資格情報の受け渡し、実行は未確認。
