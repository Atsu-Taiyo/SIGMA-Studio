# sigma note

同じ `.sigma` で教材の本文・数式を直し、紙面に手書きできます。編集画面は PC と共通の EditorShell です。iPad 側は SwiftUI、UIKit、PencilKit、WKWebView を使い、エディタ本体とフォントを同梱します。

## 使い方

1. 「新しく作る」を押すと、種類（ノート・ホワイトボード・PDFに書き込む）と用紙を選ぶ画面が開きます。前回選んだものが選ばれているので、いつもの用紙なら「作成」だけで始まります。名前は空のままでも作れ、上のバーの題名を押して後から変えられます。次に開いたときは、前のノートの同じ位置に戻ります。
2. Apple Pencil で書き、指1本で紙を動かし、2本指でつまんで拡大します。拡大は、つまんだ所や2回たたいた所を中心に進みます。道具の持ち替えは要りません。ペンで書いている間は、手のひらや指が触れても紙は動かず、線も引かれません。ペンがないときは「…」の「指で書く」を入れます。そのときは指1本で書き、2本指で紙を動かします。
3. 2本指で1回たたくと取り消し、3本指でやり直しです。Apple Pencil のダブルタップとスクイーズは、iPadOS の設定に合わせて動きます。
4. 最後のページの下にもう1枚の紙が見えています。そこに書くと次のページになります。上の「＋」でも足せます。送っただけでは増えません。用紙の模様は前のページと同じになります。
5. 色3つと太さ3つはパレットからすぐ選べます。選んでいる道具をもう一度押すと、ほかの色、太さ、種類（ボールペン・万年筆・鉛筆）、消し方、囲み方が出ます。選ぶとすぐ効き、次に開いたときも残ります。パレットは左端の点をドラッグして動かし、点を押すと元の場所に戻ります。
6. ペン、蛍光ペン、テープは曲がった線のまま引けます。線の終わりで少し止めると、まっすぐな線になります。蛍光ペンは文字の下に入ります。テープは1回押すと開き、もう一度押すと隠れます。
7. なげなわで囲んだ線は、そのまま指でもペンでも動かせます。拡大・縮小、複製、固定、本文への挿入、AIへの質問もここから選びます。
8. 「1 / 3」のようなページ番号を押すと、ページの一覧が出ます。絵を押すとそのページへ移ります。並べ替え、複製、分割、結合、削除もここです。
9. 「…」に、用紙、指で書く、新しく作る、検索、コメント、コピーを送る、PDF、PDF・写真・ファイルの読み込み、保存先、拡大率があります。
10. 本文は「テキスト・数式」の道具で直します。「書式・数式ツール」で教材エディタに切り替わり、ペンのボタンで手書きに戻ります。

### 用紙とホワイトボード

- ノートの用紙は、無地、横罫、方眼、ドット、コーネル、左右2分割、やること、五線譜です。大きさは A4・B5・A3・B4、向きは縦か横を選べます。書き始めた後も「…」から、開いているページの用紙を変えられます。
- ホワイトボードは端のない1枚です。どの向きにも書き広げられ、指1本で動かし、2本指で拡大します。「…」の「全体を表示」で、書いたもの全部が入る大きさになります。

### ワークスペース

左上のボタンで一覧に戻ります。最初のページの絵で探せます。並び順（新しい順・名前順）と検索があり、「…」から名前を変える、複製、移動、削除ができます。削除したノートは「ファイル」アプリの「最近削除した項目」に入り、そこから元に戻せます。

### PDF・写真に書き込む

- 「新しく作る」の「PDFに書き込む」か、「…」の「PDF・写真・ファイルを読み込む」から選びます。ほかのアプリの共有や「ファイル」からも開けます。
- 用紙は PDF の元のページと同じ大きさになります。A4・B5・スライドなど、どの大きさでも縮めたり広げたりしません。大きさの違うページが混ざるときは、いちばん多い大きさを用紙にします。小さいページは元の大きさのまま中央に置き、用紙より大きいページだけ入る大きさにします。1冊の中で用紙の大きさを変えることは、保存の形がまだ対応していません。
- 下か右に、罫線の入った余白を足せます。足した分だけ用紙が大きくなり、PDF のページの大きさは変わりません。
- 写真（JPEG・PNG・HEIC）は、短い辺を A4 の幅に合わせた1枚の用紙になります。
- ページは絵として入ります。PDF の中の文字を選んだり直したりはできません。元のファイルは変わりません。

### 線が付いていく先

- 文字・式・図の上や近くに書いた線は、その文字や図に付いて動きます。本文の間の空きに描いた図は、上の行に付きます。つながった線や近くの書き込みは同じ相手に付くので、図がばらばらになりません。
- 本文の後ろの空いた所に書いた線は、紙の同じ所に残ります。「書いた線を紙面に固定する」を入れるか、囲んで「紙面に固定」を選ぶと、どこに書いても紙に残ります。
- 「本文に挿入」だけが、線の分だけ後ろの文章を送ります。

### 保存先

- 保存先を選ぶまでは「このiPad内」に保存します。「保存先を選択」で iCloud Drive などのフォルダを選べます。変更は次から作るノートと取り込み先に効きます。開いているノートも移すには「SigmaDocのファイルに保存」でコピー先を選び、そちらを開きます。
- 書いた線は0.3秒後に保存し、アプリを閉じるときは残りをすぐ書き出します。同時編集で競合が見つかったときは別名で残します。
- Files の `.sigma` を開くと、その場所に保存します。この版で開けないファイルは、開けないことを示し、中身を変えずに残します。
- PC で作った教材（SigmaDoc 2.0）は、開いただけでは書き換えません。文字だけを直したときは 2.0 のまま保存します。ペンで書いたときや、2.0 に無い用紙を選んだときは、元の教材を変えずに残し、同じ場所の「元の名前（iPad）.sigma」に保存します。手書きのあるノート（SigmaDoc 2.1）は、2.1 に対応した版の PC で開けます。

### AIへの質問とPDF

- 「AIに質問」は囲んだ範囲を切り出し、テープを閉じて画像を作ります。利用できる iPadOS 26 以降の端末では、Vision で読み取った文字を端末の言語モデルに渡します。画像のまま質問するときは共有シートで AI アプリを選びます。自動では送りません。
- PDF は紙面の見た目を画像として保存します。「PDFにテープを出さない」を入れると、隠していた答えも出ます。元の文書と PC のテキスト付き PDF では、テープは目隠しです。秘密情報の削除には使えません。

## コメントとメンション

「…」の「コメント」でコメント一覧が開きます。コメントがあるノートでは、上のバーにも件数付きの吹き出しが出ます。ワークスペースに戻っても、左側の「編集中のノート」から「コメント」と「メンション」を開けます。件数は未解決のスレッド単位です。同じやり取りで複数回メンションされても1件です。

- ノート全体にコメントを追加できます。手書きや数式の場所を伝えるときは、なげなわで囲んで「選択範囲にコメント」を押します。
- 返信で `@` を入力すると、ノートに名前と ID が記録された参加者が候補に出ます。氏名を入力しただけの文章はメンションに数えません。
- 返信・メンション先の ID・解決状態は同じ `.sigma` に保存します。テープや蛍光線と同様、コメントの操作で本文の文字や式は変わりません。
- ローカルファイルでは本人を特定しないため、宛先を問わずノート内のメンションを表示します。共有サーバーへの自動送信、宛先へのプッシュ通知、コメントからのエージェント起動はありません。ファイルを共有するときは、コメントの内容と参加者情報も含まれることを確認してください。

## SIGMA の共有教材

ログインは任意です。しなくても今までどおり使えます。一覧の左の欄の「SIGMAにログイン」から Google のアカウントで入ると、「共有の教材」に PC や Web で共有している教材が出ます。開くと文字・数式・コメントを直せ、直した分はすぐ共有に届きます。オフラインで直した分はこの iPad に残り、つながったとき（アプリを次に開いたときを含む）に送ります。左の欄のアカウント名から、ログアウトとアカウントの削除ができます。iPad では購入の画面も外の決済へのリンクも出しません。

- ログインは `ASWebAuthenticationSession` で共有サービスの認証サーバーと PKCE を行い、戻り先は `com.chocoschools.sigma.note://auth/callback` です。トークンはこの iPad のキーチェーン（同期しない）だけに置き、ページ（JS）には アカウントの ID・メール・名前だけを渡します。共有サーバーへの HTTP と WebSocket は Swift が出し（`Notebook/SharedBridge.swift`）、ページはルートとアカウントだけを名乗ります。ルートは Web の中継（`apps/web/worker.mjs`）と同じものとアカウントの削除に限ります。
- 共有のしくみは Web と同じ `BrowserSharedClient` です。送っていない編集は アカウントごとに `Application Support/Shared/<アカウント>/<教材>.json` に残り、ログアウトしても消えません。別の人がログインしても見えず、同じ人が入り直すと送ります。
- 共有の教材（2.0）はまだ手書きを持てません。ペンで書いた線は共有に送らず、`Application Support/Drafts/<アカウント>/<教材>.sigma`（2.1、別の docId）に残し、「下書きを開く」で開けます。
- 接続先はビルド設定 `SIGMA_COLLABORATION_URL`・`SIGMA_SUPABASE_URL`・`SIGMA_SUPABASE_ANON_KEY` から Info.plist に入ります。ソースには書きません。どれかが無いビルドにはログインが出ません。値はデスクトップ版と同じ参照ファイルから `envrun -f <参照ファイル> -- xcodebuild …` で渡します。公開鍵だけを受け付け、Release は https だけです。Debug は `127.0.0.1` のローカルバックエンドにもつなげます。
- 本番の認証サーバーの Redirect URLs に戻り先を足す必要があります。

## なげなわから SIGMA AI に質問する

- なげなわで囲んで「AIに質問」を押すと、横向きは右のパネル、縦向きは下からのシートが開きます。囲んだ所は見えたままで、ページは閉じずに使えます。開いている間、ペンはパネルを押す・入力欄に手書きで書く道具になります（ノートには書きません）。
- 質問は SIGMA AI の中継（`docs/sigma-ai.md` の「中継」）の `POST /v1/chat/completions` に、`GET /v1/usage` で使えるか確かめてから送ります。どちらも Swift が送り（`Notebook/SigmaAIRelay.swift`）、サインイン・モデル・囲んだ範囲の画像は Swift が足します。ページが渡すのは会話の文字だけで、答えは届いた順に `sigma-ai` イベントで戻ります。
- 送るのは囲んだ範囲の画像だけです（閉じたテープの下は写しません。長い辺は 1280px まで）。初めて開いたときに一度だけ、そのことを知らせます。会話は閉じると消えます。
- 使えるのは利用枠のあるプランの人だけです。ログインしていない人・枠の無いプランの人・使い切った人には、その一行だけを出します（購入の画面や外へのリンクは出しません）。「…」から、この iPad の AI で答える・ほかの AI アプリに渡す、はいつでも選べます。
- 「ノートに貼る」は、答えを書き直せる文字と数式として、囲んだ所のすぐ下の本文に入れます（ホワイトボードには出しません）。
- 「グラフにする」「図にする」「きれいな数式にする」など、囲んだ所に合う依頼（端末の文字認識で選び、4つまで）を押すと、AI はデスクトップ版と同じ道具（`insert_content`・`insert_graph`・`insert_shape`・`insert_table`）で SIGMA の部品を作ります。道具の入力の形と検査は `apps/desktop/mcp/sigma-doc-mcp-insert-schemas.ts`、部品の組み立てはデスクトップ版の WebMCP の実装を、ページの中でそのまま使います（`ai/insert.ts`）。
- 図形には、問題に書かれた頂点の名前・辺の長さ・角（円・扇形は中心・半径・中心角）を同じ呼び出しで渡します（`vertexLabels` など、`ai/figure-notes.ts`）。デスクトップ版の `insert_shape` には欄が無いので、iPad の側でそれぞれを編集できる文字・直角の印・角の弧として作り、線とほかの文字に重ならない所に置きます。
- グラフは、表示範囲だけが渡されたときも軸をその範囲に合わせ、原点 O と、値がちょうど決まる切片・頂点（頂点は軸への破線つき）を足します（`ai/graph-points.ts`）。値が近いだけのものは書きません。
- 作った部品は、パネルに実物と同じ描き方の見本と「読み取った内容」（グラフの式と範囲、図の長さと角を、答えと同じ数式の組み方で）を出すだけです。「ノートに入れる」を押したときだけ、囲んだ所の近くの手書きや本文に重ならない空いた所に足し、1回の取り消しで全部戻ります。AI が既にある手書き・本文・図を変えたり消したりする道はありません。読み取れないときは、推測せずに読み取った式を示して確かめます。
- 罫線の用紙では、貼った答えの行を罫線に合わせ、分数など背の高い行は罫線2本分にします。
- 中継の場所はビルド設定 `SIGMA_AI_GATEWAY_URL`（`/v1` で終わる）から Info.plist に入ります。無いビルドでは「この版では SIGMA AI を使えません」と出ます。Debug は同じ名前の環境変数と `127.0.0.1` の中継のまね（`tests/ai-gateway-mock.mjs`）にもつなげます。

## Goodnotes から移す

「PDF・写真・ファイルを読み込む」から `.goodnotes` か、それを含むバックアップ ZIP を選びます。1冊だけならノートとして開き、ZIP は中の階層を保ったフォルダになります。1冊ずつ別の `.sigma` に変換し、同名のデータには番号を付けます。ZIP の中の PDF と `.sigma` も入ります。対応していない形式のファイルは、名前を挙げて「読み込んでいない」と示します。原本は読み取り専用で扱います。

- 既存の JSZip、PDFKit、pdf-lib、Apple の RTF 読み込みと、[oblyx の調査結果](https://github.com/Coobyk/oblyx/tree/5aa93efa2c10a36e25921b0101ea71f524f61e3e) を利用しています。[MIT ライセンス](../desktop/src/lib/goodnotes/OBLYX-LICENSE.txt) を同梱しています。
- Goodnotes のアーカイブは独自形式です。確認したサンプルの形式は 24、25、35 です。背景の PDF は画像化し、対応する筆跡・画像・テキスト・図形は個別の要素にします。元の PDF の文章が自動で SIGMA の数式や本文に変わることはありません。手書きの認識は移行条件に含めていません。
- 変換できない要素や書式の省略は取り込み結果とノート内の記録に残します。未知のバージョンや一部のオブジェクトは復元できない場合があります。移行完了を確認するまで元のファイルを保管してください。
- 読み込めるファイルは1回につき 256 MiB まで、展開処理は合計 512 MiB までです。1冊の上限は3,000ページです。端末の空きメモリによっては、これより小さいバックアップでも分割が必要です。

## PC と dots

[ノートの保存形式](../../docs/sigma-doc-schema.md) と [CLI の手順](../../docs/sigma-cli.md#ipad-のノートを選んで共有し変更を比較する) を参照してください。普段は Files と iCloud Drive でやり取りします。dots に渡すときだけ「ノートのコピーを送る」などでコピーを用意し、PC の `create --from` で選んだノートを SIGMA に共有します。返却時は `notebook-review` が共有時点、現在、返却版を比較し、新しいファイルに保存します。共有教材の作成には JSON と同期用データそれぞれ 16 MiB の上限があります。

## ビルド

iPadOS 18 以上が対象です。Xcode 26 の SDK を使います。リポジトリ直下で次を実行し、Xcode で `apps/ipad/SigmaNotebook.xcodeproj` の SigmaNotebook スキームを選びます。実機では署名チームと利用できる Bundle Identifier を指定します。

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- node apps/ipad/build-web.mjs
mise exec -- pnpm exec tsc -p apps/ipad/tsconfig.json --noEmit
xcodebuild -project apps/ipad/SigmaNotebook.xcodeproj -scheme SigmaNotebook \
  -derivedDataPath apps/ipad/DerivedData -destination 'generic/platform=iOS Simulator' build
```

TypeScript または CSS を変更したら再度 `build-web.mjs` を実行します。アプリアイコンは共通の SVG から `xcrun swift apps/ipad/build-icon.swift apps/desktop/build/icon.svg apps/ipad/Notebook/Assets.xcassets/AppIcon.appiconset/AppIcon.png` で再生成できます。

## TestFlight 向けの準備

ホーム画面とアプリ内の表示名は `sigma note` です。iPad 版の Bundle ID は `com.chocoschools.sigma.note` です。開発時の別 ID で作成したノートは、旧アプリを削除する前に「ファイル」から iCloud Drive などにコピーし、新しいアプリで開きます。PC と共通の SigmaDoc のファイル形式とタイプ識別子は変わりません。Xcode のスキーム名は `SigmaNotebook` です。`Notebook/PrivacyInfo.xcprivacy` は端末内で使う設定、更新日時の表示とユーザーが許可したファイルの情報取得を申告しています。

配信用の Release アーカイブは通常の Web バンドルから作成します。シミュレータの自動操作コードや試験用文書を含めません。App Store Connect のアプリ名・Bundle ID・チーム・既存のビルド番号を照合し、署名後に検証してアップロードします。処理完了後、テスト内容の日本語欄に [確認項目](TestFlight.ja.txt) を使います。

## 検証

- `SIGMA_GOODNOTES_SAMPLES` に [公開の10冊](https://github.com/franzthiemann/goodparse/tree/9aa333ee8146d8ed055d456f0d3feb5f53235e09/samples) を配置したディレクトリの絶対パスを指定すると変換テストに加わります。PDFKit と RTF の処理は iPad 側でも確認します。大きな文書のモデル検証には `SIGMA_NOTEBOOK_VOLUME=1` を設定します。
- `tests/exercise.mjs` と `tests/reflow.mjs` はシミュレータでの画面収録用です。配布用の Web バンドルに含めません。専用のテストコピーでエディタのボタンを操作し、PencilKit と共通のイベントに座標列を渡します。
- `tests/browser/` は、同梱する Web の画面を Playwright の WebKit で動かす検査です。ペン・指・手のひらの扱い、曲がったマーカー、ページの追加、改行後に線が付いていく先、保存を確かめます。`build-web.mjs` のあと `mise exec -- pnpm --dir apps/desktop exec playwright test --config ../ipad/tests/browser/playwright.config.mts` で実行します。ほかの作業ツリーが同じポート（既定 4188）で検査用のサーバーを動かしていると、そちらの画面を使ってしまうので、`SIGMA_NOTE_TEST_PORT` で別のポートにします。`build-web.mjs` は、QA 用の台本（`tests/*exercise.mjs`・`reflow.mjs`）とその表示がバンドルに入っていたら失敗します。
- `NotebookUITests` は、ペンの線が PencilKit から保存まで届くこと、指で動かすときに書かれないこと、書いた直後に終了しても残ることをシミュレータで確かめます。シミュレータにはペンがないので、`SIGMA_UI_FINGER_PENCIL=yes` のときだけ指1本をペンの代わりにします。`UXTaskTests` は日常の操作のタップ数を数えます。個人のノートが入っていない専用のシミュレータで実行してください。
- `tests/AccountTest.swift` は、PKCE・戻り先の検査・トークンの更新を1本にまとめること・キーチェーンに書く前に使わないこと・許可するルートの検査です。`xcrun swiftc -parse-as-library apps/ipad/Notebook/AccountCore.swift apps/ipad/tests/AccountTest.swift -o tmp/ipad/account-test && tmp/ipad/account-test` で実行します。
- `tests/unit/shared.test.ts` は、ネイティブ側の口を模して `BrowserSharedClient` を動かし、オフラインの編集・再起動・アカウントの切り替え・画像・ソケット・手書きの下書きを確かめます。
- `NotebookUITests/SharedTests` は、ローカルのバックエンドとテスト用アカウントで、ログイン → 開く → 直す → オフライン → 強制終了 → 送る → 手書き → ログアウト → 別の人 → アカウント削除 を通します。`SIGMA_SHARED_FLAGS` などを渡す実行役が要り、無ければ飛ばします。Debug のシミュレータでは `SIGMA_UI_SESSION` にローカルの Auth が発行したセッションの JSON を置くと、その人でログインした状態になります（読んだら消します。製品にこの入口はありません）。
- `tests/shared-exercise.mjs` は同じ流れを画面の中から1段ずつ動かします。シミュレータで UI テストの実行役が使えないときに、QA 用に複製したバンドルの `Web/` へ置き、`step.js` で段（`edit`・`edit-offline`・`ink`・`offline-logout`・`list`・`delete`）を選んで起動します。製品のバンドルには入れません。
- SIGMA AI: `xcrun swiftc -parse-as-library Notebook/AccountCore.swift Notebook/SigmaAICore.swift tests/SigmaAITest.swift` で要求の形・断られたときの読み方・ストリームの読み方を、`tests/unit/ask.test.ts` で会話の状態と貼り付けを、`tests/browser/ask.spec.ts` で横向き・縦向きのパネル、Pencil で押せること、答え・続けての質問・ノートに貼る・閉じる、枠の無いプランを確かめます。シミュレータでは `tests/ai-gateway-mock.mjs`（ふつうの答え・遅い答え・途中で切れる・枠切れ・Pro 以外・ログイン切れ・グラフ・図・表・数式・読み取れない）と `tests/ask-exercise.mjs` で、なげなわから答えまでを通します。
- `tests/PencilTraceTest.swift` は、線の終わりで止まったかを決める計算の検査です。`xcrun swiftc apps/ipad/Notebook/PencilTrace.swift apps/ipad/tests/PencilTraceTest.swift -o tmp/ipad/pencil-trace && tmp/ipad/pencil-trace` で実行します。
- `tests/unit/insert-corpus.ts` は高校の例36個（グラフ・図形・表・数式）です。正しい道具の呼び出しから、狙った部品と読み取った内容ができるか、問題の値（名前・長さ・角・O・切片・頂点・表の値）が部品に出ているか、図の文字が線やほかの文字に重ならないか、グラフの点が描く範囲に入っているかを `insert-corpus.test.ts` で確かめます。`SIGMA_CORPUS_SHOTS=<フォルダ>` を付けて `tests/browser/corpus.spec.ts` を流すと、36個の見本を1枚ずつ撮ります。モデルが正しく呼ぶかは、開発用の中継の設定がある所でしか測れません。
- `tests/unit/` は `mise exec -- pnpm --dir apps/desktop exec vitest run --root ../ipad --config ../desktop/vitest.config.ts tests/unit` で実行します。
- 2.0 の教材を 2.1 の区間（`pageLayout.sections`）に変換する処理は `sections.ts` にあります。配布する版には入れていません。`SIGMA_SECTIONS=yes` を付けて `build-web.mjs` を実行した版だけで動き、`tests/browser/sections.spec.ts` も同じ変数を付けて実行します。
- シミュレータの Debug ビルドで `SIGMA_UI_OPEN` にアプリの Documents 内のファイル名を指定すると、そのファイルを開くか取り込みます。
- シミュレータの Debug ビルドで `SIGMA_UI_FIXTURE` にテスト用 JSON、または `SIGMA_UI_OPEN` にファイル名を指定し、`SIGMA_UI_PENCIL=yes` を付けると、9点の PKStroke を使ってネイティブ経路を確認できます。実機での筆圧・遅延・手のひらの誤検知や、iCloud の複数端末同期は別の検証が必要です。

### 起動時の確認

ビルド2から、端末内のアプリのパスに `/private` が含まれる場合も、Web フォルダと読み出すファイルの両方を同じ方法で正規化します。ワークスペースが出るまでの読み込み状態はアプリ側で表示します。画面の初期化に失敗した場合、または15秒間応答がない場合は、同梱の Web フォルダだけにアクセスできるファイル読み込みで一度だけ再試行します。エディタの起動後に時間がかかっている場合は、自動で画面を作り直さずに再読み込みを案内します。

- L1 は起動用ファイルの場所を確認できなかった場合、L2 は予備の読み込みでも起動できなかった場合です。
- L3 はアプリとの接続後にワークスペースかノートが表示されなかった場合、L4 は予備の読み込み中に Web プロセスが終了した場合です。
- 更新テストではアプリを削除せず、初回のワークスペースと、ファイルを編集したあとの再起動の両方を確認します。

macOS で次のコマンドを実行すると、パスの正規化と2種類の起動先を確認できます。

```sh
mkdir -p tmp/ipad
xcrun swiftc apps/ipad/Notebook/WebResources.swift apps/ipad/tests/WebResourcesTest.swift -o tmp/ipad/check-web
tmp/ipad/check-web apps/ipad/Web
```

### 操作の再現

下記は専用の 11 インチ iPad Pro（M4）シミュレータを日本語・縦向きで起動し、その UDID を `QA_IPAD` に設定してから実行します。インストール先のアプリが置き換わるので、個人のデータが入っていない検証用シミュレータを使います。通常ビルドの Web ディレクトリは変更しません。

```sh
set -e
: "${QA_IPAD:?検証用のiPadシミュレータのUDIDが必要です}"
mkdir -p tmp/ipad
trial=$(mktemp -d tmp/ipad/demo.XXXXXX)
app="$trial/SigmaNotebook.app"
ditto apps/ipad/DerivedData/Build/Products/Debug-iphonesimulator/SigmaNotebook.app "$app"
cp apps/ipad/tests/exercise.mjs "$app/Web/exercise.js"
cp apps/ipad/tests/reflow.mjs "$app/Web/reflow.js"
sed -i '' 's@</body>@<script type="module" src="exercise.js"></script></body>@' "$app/Web/index.html"
xcrun simctl install "$QA_IPAD" "$app"
mise exec -- node apps/ipad/tests/seed-workspace.mjs "$QA_IPAD"
SIMCTL_CHILD_SIGMA_UI_WORKSPACE=yes xcrun simctl launch --terminate-running-process \
  "$QA_IPAD" com.chocoschools.sigma.note
```

シミュレータのアプリ領域にある `Documents/Workspace QA` に検証用ファイルを作成します。再実行すると同じ ID のサンプルを初期状態に戻します。ワークスペースでブックマーク、フォルダ移動、フォルダ作成の取り消し、教材を開く操作を順に確認します。検索結果とパレットを移動した状態を確認してから、最初の蛍光線が、最後に本文を追記した後も「上の関数から下の関数を引いて積分する」に重なることを確認します。最後にテープを含む式を囲み、質問画面で「ヒントだけほしい」を選択し、ワークスペースから「メンション」と「コメント」を開きます。テスト用の参加者を選んで返信を追加し、保存したファイル内の宛先 ID を確認します。モデルや外部アプリには送信しません。検証が済んだら同じシミュレータに通常ビルドをインストールしてください。
