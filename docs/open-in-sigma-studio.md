# 公開サイトから「SIGMA Studio で開く」

公開サイト（SIGMA — The Open Math Archive、`https://sigma.chocoschools.com`）の教材のページから、ボタン一つで教材をデスクトップ版で開くための仕組みです。
サイトはリンクを置くだけで、教材を取りに行く・確かめる・開くのはアプリが受け持ちます。
この文書は、アプリの決まりと、サイトの側に要ることをまとめます。

## リンクの形

```text
sigma-studio://open?url=<教材ファイルの URL を encodeURIComponent したもの>
```

例:

```text
sigma-studio://open?url=https%3A%2F%2Fsigma.chocoschools.com%2Fmath%2Ftodai-2022-rikei-5%2Ftodai-2022-rikei-5.sigma
```

サイトでは次のように作れます。

```js
const fileUrl = new URL("/math/todai-2022-rikei-5/todai-2022-rikei-5.sigma", "https://sigma.chocoschools.com").href;
const openLink = `sigma-studio://open?url=${encodeURIComponent(fileUrl)}`;
```

- `url` は1つだけにします。`url` が無い・空・2つ以上あるリンクは、「リンクの形が正しくありません。」と断ります（下の「開けなかったとき」のダイアログを出します）。
- `url` は `https://sigma.chocoschools.com/…/<名前>.sigma` の形にします（下の「信頼する配り元」）。クエリ（`?v=2` など）は付けてかまいません。
- リンクに `#` 以降は付けません。知らないパラメータは無視するので、後から足しても古いアプリは断りません。
- 長さはリンク全体で 4,096 字、`url` で 2,048 字までです。
- 解釈と判定の実装は `apps/desktop/src/lib/material-link.ts` にあります。

## アプリが受け取ってから開くまで

1. **受け取る**: macOS は `open-url`、Windows は初回起動の引数と、起動中なら `second-instance` で届きます（[Electron のディープリンクの説明](https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app)）。共有リンク（`sigma-studio://share/…`）と同じ入口 `openAppLink`（`electron/main.ts`）で受け、アプリ内ブラウザや画面内のリンクから届いたものも同じに扱います。二番目のプロセスはリンクを最初のプロセスへ渡して終わり、自分では取りに行きません。同じリンクが、取っている間や受け取ってから2秒の間にもう一度届いたら捨てます（二度押しや、ページがリンクへ移り続ける不具合で写しが積み上がらないように）。
   - 引数は、パスとして解決する前に、アプリのリンク（`sigma-studio:` で始まるもの）とファイルに分けます。公開教材のリンクも `.sigma` で終わるので、分けないと作業フォルダからの相対パスとしてファイルの読み込みに回ってしまいます。はっきり URI とわかるもの（`https://`・`file://` のように `scheme://` で始まるもの）もファイルとしては読みません。それ以外はパスのままです。macOS と Linux はファイル名にコロンを使えるので、`Unit: review.sigma` のような名前は今までどおり開きます（Windows のドライブ名 `C:` もパスのまま）。初回起動と `second-instance` は同じ関数で分けます（`launchRequestsFromArgv`・`forwardedLaunchRequests`、`electron/external-document-open.ts`）。
   - `sigma-studio://open` の形のリンクかどうかと、`url` が正しいかは別に見ます。`open` のリンクなのに `url` が無い・空・2つ以上あるときは、黙って捨てずに「開けなかったとき」のダイアログを出します。
2. **判定する**: https であること、信頼する配り元であること、パスが `.sigma` で終わること、利用者名・パスワードが付いていないことを確かめます。通らなければ、通信せずに断ります。
3. **取りに行く**: Electron の main プロセスが取ります（`electron/material-link.ts`）。Cookie や認証情報は送りません。User-Agent は `SigmaStudio/<版>` です。
   - リダイレクトは自分で追い、行き先ごとに 2 と同じ判定をします。信頼する配り元の外へ移るリダイレクトは、移った先へ通信する前に断ります。追うのは3回までです。
   - 16MB（16 × 1024 × 1024 バイト）を超えるものは、`Content-Length` を見て、無ければ読みながら打ち切ります。共有教材の上限と同じです。
   - 30秒で打ち切ります。
4. **形を確かめる**: `Content-Type` は見ません（Firebase Hosting は `.sigma` を `text/plain` で返します）。UTF-8 として読めて、JSON として読めて、SigmaDoc として読める（`recoverSigmaDocument`）ものだけを受け付けます。
   - 共有の保管場所を指す画像（`sigma-doc-storage://…`）は、ここで外します（`src/lib/material-link-document.ts`）。画像の図形は残り、画像だけが無い状態で開きます。ほかの読めない画像と同じく、復旧の知らせ（「図形素材の形式が異なるため除外しました。」）を出します。
   - 断らずに外すのは、`file:` や `http(s):` を指す画像を外すのと同じ扱いにするためです。公開教材がそれを含むのは配る側の誤りで、本文やほかの図はそのまま使えます。外すのは main が教材を作る前なので、保存や表示の時点でこの参照はもうありません。共有サーバーへの問い合わせ（利用者のアカウントで）も、共有のセッションキャッシュの読み出しも起きません。
   - 受け付けた教材は main に置いたままにし、画面には「取れた」ことと配り元だけを知らせます。
5. **開く**: 画面が今の教材を保存してから、main に作るよう頼みます（保存できなかったときは何も作らず、リンクは次の機会まで残ります）。main は、いつも**このPCだけの個人用ワークスペース**に**新しい教材**として作ります（新しい `docId`）。いちばん上のワークスペースを共有していても、共有の側（カタログ）には作りません。共有していないワークスペースが無ければ、個人用のワークスペースを作ります。サインアウト中も同じです。そのときは共有のカタログが手元に無くても、このPCに残っている各アカウントのカタログの記録から、自分が共有したワークスペースとフォルダを避けます（避けないと、サインインし直したときに共有ワークスペースの一覧に出てしまう）。既存の教材は上書きしません。同じリンクを二度開くと写しが2つでき、2つ目の名前は「…-2」になります。教材名は教材自身の題名（`metadata.title`。空ならファイル名）です。開いたら「教材を開きました」のダイアログで、配り元（ホスト名）・ワークスペースとフォルダ・保存先（このPC）と、サイトの教材とほかの教材は変わらないことを示します。

### 開けなかったとき

「教材を開けませんでした」のダイアログに、理由と配り元、「サイトから教材ファイル（.sigma）をダウンロードし、ファイルを開いて使うこともできます。」を出します。

| 理由 | いつ | 画面の文言 |
|---|---|---|
| `invalid` | URL として読めない・利用者名やパスワードが付いている・`url` が無い、空、2つ以上ある | リンクの形が正しくありません。（配り元は出しません） |
| `scheme` | https ではない（`file:`・`http:` など） | 安全な接続（https）で配られている教材だけを開けます。 |
| `origin` | 信頼する配り元ではない | この配り元の教材は、リンクからは開けません。 |
| `path` | `.sigma` を指していない | リンクが教材ファイル（.sigma）を指していません。 |
| `redirect` | リダイレクト先が判定を通らない・多すぎる | 教材の置き場所が、開けない場所へ移されていました。 |
| `network` | つながらない・途中で切れた・時間切れ | 配り元につながりませんでした。インターネットへの接続を確かめて、もう一度お試しください。 |
| `notFound` | 404・410 | 配り元に教材が見つかりませんでした。 |
| `http` | そのほかの HTTP の失敗 | 配り元から教材を受け取れませんでした。しばらくしてから、もう一度お試しください。 |
| `tooLarge` | 16MB を超える | 教材ファイルが大きすぎます（上限は16MB）。 |
| `format` | SigmaDoc として読めない | SIGMA Studio の教材ファイルとして読めませんでした。 |

## 信頼する配り元

今は `https://sigma.chocoschools.com` だけです（`TRUSTED_MATERIAL_ORIGINS`）。`chocoschools.com` の本体、ほかのサブドメイン、Firebase のプレビュー（`*.web.app`）は信頼しません。

信頼する配り元はそのまま開き、**それ以外は確かめずに断ります**。配り元を示して確かめてから開く形にしなかった理由は次のとおりです。

- 外から来たリンクで、利用者の知らない宛先へアプリが通信しないようにするためです。確かめる形にすると、どの宛先へ通信するかが、その場の利用者の判断に任されます。サイトのボタンを押した直後で、ブラウザも「Sigma Studio を開きますか？」と確かめた後なので、もう一度の確認は読まれずに押されがちです。
- 配っているのは今のところこのサイトだけで、ほかの配り元を開けなくても困る人がいません。
- 断っても道は閉じません。ほかのサイトの教材は、これまでどおりファイルをダウンロードして開けます。

配り元を足すときは、`TRUSTED_MATERIAL_ORIGINS` に https のオリジンを足してリリースします。

### 開発とテスト

未パッケージのアプリ（`electron:dev`・`electron:preview`・Electron の e2e）だけは、環境変数 `SIGMA_STUDIO_MATERIAL_LINK_ORIGINS` で配り元を足せます。`,` で区切ったオリジンで、https か、自分の端末の http（`http://127.0.0.1:<ポート>`・`http://localhost:<ポート>`）だけを受け付けます。配布版（`app.isPackaged`）はこの変数を読みません。

サイトのプレビュー（`*.web.app`）にあるボタンは、インストールした配布版では開けません（配布版は本番の配り元だけを信頼し、開発版は OS にスキームを登録しません）。ボタンからアプリまでを通して確かめられるのは、`https://sigma.chocoschools.com` へ公開した後です。それまでは、リンクの形とダウンロードの道をプレビューで確かめます。

## OS への登録

| OS | 登録のしかた |
|---|---|
| macOS | electron-builder の `protocols` から `Info.plist` の `CFBundleURLTypes` が作られます。 |
| Windows（インストーラー、NSIS） | GitHub のリリースで配っています（`Sigma-Studio-<版>-x64.exe` と自動更新の `latest.yml`）。NSIS は `protocols` を登録しません（ファイルの関連付けだけ）。そこで `apps/desktop/build/installer.nsh` が、インストール時に `Software\Classes\sigma-studio`（`URL Protocol` と `shell\open\command` = `"<exe>" "%1"`）を、選んだ範囲（「すべてのユーザー」なら HKLM、「このユーザーだけ」なら HKCU）と HKCU の両方に書きます。インストールしただけで、まだ起動していなくてもリンクが届きます。アンインストールと更新では、その2か所のうち、消す exe を指している行だけを消します（ほかの場所に入れた版を指す行には触りません）。 |
| Windows（ストア、AppX） | `protocols` から `windows.protocol` の拡張が作られます。 |
| すべて（配布版） | 起動のたびに `app.setAsDefaultProtocolClient("sigma-studio")` でも登録します。Windows では HKCU に、インストーラーと同じ `"<exe>" "%1"` を書きます。 |
| Linux | **配布していないので範囲外で、確かめていません。** `electron:dist` とリリースは macOS と Windows だけです。`.desktop` は `%F`（ファイル）だけで、`x-scheme-handler/sigma-studio` と `%U` を入れていないため、Linux のブラウザからは起動しません。Linux を配るときに足して確かめます。 |

Windows では、同じ名前なら HKCU が HKLM より優先されます（[HKEY_CLASSES_ROOT の合成](https://learn.microsoft.com/en-us/windows/win32/sysinfo/merged-view-of-hkey-classes-root)）。インストーラーが HKLM にだけ書くと、前に「このユーザーだけ」で入れた版や起動時の登録が HKCU に残した、もう無い exe を指す行が勝ってしまいます。そこでインストーラーも起動時の登録と同じ HKCU に書き、書く範囲を揃えました。

起動時の登録をやめてインストーラーに任せる形にしなかったのは、古い版が起動のたびに各利用者の HKCU に書いているからです。インストーラーが直せるのは、インストールした利用者の HKCU だけです。ほかの利用者の HKCU に残った行は、その人が新しい版を起動したときの登録でしか、新しい exe に向け直せません。同じ理由で、「すべてのユーザー」版のアンインストールで消せるのも、アンインストールした利用者の HKCU と HKLM だけです。ほかの利用者が起動したときに書いた HKCU の行は、消えた exe を指したまま残ります（アプリが無いのでリンクは開けず、入れ直して起動すれば向け直されます）。

登録が生成されることと、インストーラーが書く範囲・消す条件は、`scripts/file-associations.test.mjs` が electron-builder の実際の生成器と、マクロを展開したスクリプトで確かめます。実機での起動の確認は下の「確かめ方」に書きます。

## サイトの側に要ること

### ボタン

- リンクは `<a href="sigma-studio://open?url=…">` で置き、利用者が押したときに開くようにします。ページを開いただけで自動で遷移させると、ブラウザが止めることがあります。
- `target="_blank"` は付けません。新しいタブを開くと、空のタブが残ることがあります。
- 押すと、ブラウザが「Sigma Studio を開きますか？」と確かめることがあります。ボタンの近くにそう書いておくと迷いません。

### アプリが入っていないとき

Web ページから、アプリが入っているかは確実には分かりません。ブラウザは、入っているアプリをページに明かしません。押した後にウィンドウのフォーカスが移るかを時間で見て推し量る方法もありますが、ブラウザごとに振る舞いが違い、当てになりません。

そこで、次の形を勧めます（Zoom の「起動しない場合は…」と同じ形です）。

- 「SIGMA Studio で開く」の近くに、いつも「開かないときは」として、アプリのダウンロード（`https://chocoschools.com/sigma-studio/`）と、教材ファイル（.sigma）のダウンロードを並べます。
- 押した後はページを移らず、その場で「SIGMA Studio が開かないときは、アプリを入れるか、教材ファイルをダウンロードしてください」と出します。
- アプリを使わない人には、サイトの「紙面で見る」（`@sigma-studio/viewer`）も案内できます。

### 教材ファイルの配り方

- `https://sigma.chocoschools.com` から、パスが `.sigma` で終わる URL で配ります。
- 別のホストへリダイレクトしません（`chocoschools.com` の本体への転送も断られます）。同じホストの中のリダイレクトは3回まで追います。
- 16MB を超えないようにします。
- 中身は UTF-8 の SigmaDoc JSON（`version: "2.0"`）のままにします。

### HTTP ヘッダ

- **CORS は要りません。** アプリはブラウザの外（main プロセス）で取るので、`Access-Control-Allow-Origin` は使いません。
- 必須のヘッダはありません。次を勧めます。
  - `Content-Type: application/x-sigma-studio`（アプリは見ませんが、ブラウザでのダウンロードと、デスクトップ版の関連付けの MIME と揃います）
  - `X-Content-Type-Options: nosniff`
  - `X-Robots-Tag: noindex`（今のまま）
- Cloudflare のボット対策やチャレンジで、User-Agent が `SigmaStudio/` の `.sigma` の GET を止めないでください。チャレンジの HTML が返ると、アプリは「SIGMA Studio の教材ファイルとして読めませんでした」と出します。

### Web 版について

Web 版（`sigma-studio-web`）は共有教材専用で、ログインして共有された教材だけを開きます。手元の教材を持たないので、公開教材を開く経路はありません。そのため `https://<Web 版>/open?url=…` は作っていません。Web 版で開けるようにするなら、開いた教材をどこに置くか（保存しない一時的な写しか、ダウンロードか）を決めたうえで、サイトに `Access-Control-Allow-Origin: <Web 版のオリジン>` が要ります。

## 守っていること

外から来たリンクで、次のことをしません。

- 既存の教材を書き換える（いつも新しい教材として作る）
- 共有しているワークスペースに作る（いつもこのPCだけの個人用ワークスペースに作る）
- ローカルのファイルを読む（`file:` は断る。起動の引数のリンクもファイルとしては読まない）
- 信頼する配り元の外へ通信する（リダイレクトで移る場合も、移った先へ通信する前に断る）
- 共有の保管場所を読む（`sigma-doc-storage://` の画像は保存と表示の前に外すので、共有サーバーにも共有のセッションキャッシュにも行かない）

同じ権限で動く悪意あるプロセスによる差し替えは、守る範囲の外です。Windows でリンクに Chromium の引数を混ぜる攻撃（[CVE-2018-1000006](https://www.electronjs.org/blog/protocol-handler-fix)）は Electron 側で直っています。

## 確かめ方

- 単体:
  - `src/lib/material-link.test.ts`（リンクの解釈・スキーム・配り元・パス・テスト用の配り元・`url` が無い／空／2つの `open` リンク）
  - `src/lib/material-link-document.test.ts`（共有の保管場所を指す画像を外すこと、新しい `docId` と題名）
  - `electron/material-link.test.ts`（手元の HTTP サーバーからの取得・リダイレクト・大きさ・形・共有画像を外すこと・つながらないとき・二重に届いたとき・形の正しくない `open` リンク）
  - `electron/external-document-open.test.ts`（起動時と `second-instance` の引数で、リンクがファイルの読み込みに回らないこと。Windows と Linux の両方の形で。`Unit: review.sigma` のようにコロンを含む相対名は、ファイルとして開くこと）
  - `electron/collaboration/catalog.test.ts`（いちばん上のワークスペースを共有していても、このPCだけに作り、共有の側に何も作らないこと。サインアウト中に開いても、サインインし直した後に共有ワークスペースに出ないこと）
  - `electron/ipc/file.test.ts`・`src/components/editor/editor-shell/use-document-file-commands.test.tsx`（保存してから main に作らせる順番と、作れなかったときの扱い）
  - `scripts/file-associations.test.mjs`（NSIS が `installer.nsh` を読み込むこと、書く範囲が選んだ範囲と HKCU であること、消すのは消す exe を指す行だけであること、AppX と macOS の登録）
  - `tests/electron/open-document.spec.ts`（コロンを含む相対名を、起動時の引数と本物の二番目のプロセスから開く。Windows はファイル名にコロンを使えないので除く）
- Electron の e2e: `tests/electron/material-link.spec.ts`。起動時の引数・`open-url`・本物の二番目のプロセスで手元のテスト用サーバーから開くこと、二番目のプロセスのリンクがファイルとして読まれないこと、共有の保管場所を指す画像に一度も問い合わせず保存した写しにも残らないこと、編集した写しが残ること、断るべきリンク（`url` が無い・空・2つを含む）で断り通信もしないこと、テスト用の配り元を足さなければ手元のサーバーを信頼しないことを確かめます。`pnpm run electron:prepare` の後に `pnpm exec playwright test --config playwright.electron.config.ts tests/electron/material-link.spec.ts`。
- インストールした配布版で、ブラウザのボタンからアプリが起動すること（OS への登録）は、配布版でしか確かめられません。macOS と Windows で、未起動のときと起動中のときを確かめます（まだ確かめていません）。Linux は配布していないので確かめません。
