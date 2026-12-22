# sigma note

同じ `.sigma` で教材の本文・数式を直し、紙面に手書きできます。編集画面は PC と共通の EditorShell です。iPad 側は SwiftUI、UIKit、PencilKit、WKWebView を使い、エディタ本体とフォントを同梱します。

## 使い方

1. 「書き始める」か「新しいノート」を押すと、白い紙が開きます。名前は上のバーの題名を押して後から付けられます。次に開いたときは、前のノートの同じ位置に戻ります。
2. Apple Pencil で書き、指1本で紙を動かし、2本指でつまんで拡大します。道具の持ち替えは要りません。ペンで書いている間は、手のひらや指が触れても紙は動かず、線も引かれません。ペンがないときは「…」の「指で書く」を入れます。そのときは指1本で書き、2本指で紙を動かします。
3. 2本指で1回たたくと取り消し、3本指でやり直しです。Apple Pencil のダブルタップとスクイーズは、iPadOS の設定に合わせて動きます。
4. 最後のページの下にもう1枚の紙が見えています。そこに書くと次のページになります。上の「＋」でも足せます。送っただけでは増えません。用紙の模様は前のページと同じになります。
5. 色3つと太さ3つはパレットからすぐ選べます。選んでいる道具をもう一度押すと、ほかの色、太さ、種類（ボールペン・万年筆・鉛筆）、消し方、囲み方が出ます。選ぶとすぐ効き、次に開いたときも残ります。パレットは左端の点をドラッグして動かし、点を押すと元の場所に戻ります。
6. ペン、蛍光ペン、テープは曲がった線のまま引けます。線の終わりで少し止めると、まっすぐな線になります。蛍光ペンは文字の下に入ります。テープは1回押すと開き、もう一度押すと隠れます。
7. なげなわで囲んだ線は、そのまま指でもペンでも動かせます。拡大・縮小、複製、固定、本文への挿入、AIへの質問もここから選びます。
8. 「1 / 3」のようなページ番号を押すと、ページの一覧が出ます。絵を押すとそのページへ移ります。並べ替え、複製、分割、結合、削除もここです。
9. 「…」に、用紙、指で書く、新しいノート、検索、コメント、コピーを送る、PDF、ファイルの取り込み、保存先、拡大率があります。
10. 本文は「テキスト・数式」の道具で直します。「書式・数式ツール」で教材エディタに切り替わり、ペンのボタンで手書きに戻ります。

### 線が付いていく先

- 文字・式・図の上や近くに書いた線は、その文字や図に付いて動きます。本文の間の空きに描いた図は、上の行に付きます。つながった線や近くの書き込みは同じ相手に付くので、図がばらばらになりません。
- 本文の後ろの空いた所に書いた線は、紙の同じ所に残ります。「書いた線を紙面に固定する」を入れるか、囲んで「紙面に固定」を選ぶと、どこに書いても紙に残ります。
- 「本文に挿入」だけが、線の分だけ後ろの文章を送ります。

### 保存先

- 保存先を選ぶまでは「このiPad内」に保存します。「保存先を選択」で iCloud Drive などのフォルダを選べます。変更は次から作るノートと取り込み先に効きます。開いているノートも移すには「SigmaDocのファイルに保存」でコピー先を選び、そちらを開きます。
- 書いた線は0.3秒後に保存し、アプリを閉じるときは残りをすぐ書き出します。同時編集で競合が見つかったときは別名で残します。
- Files の `.sigma` を開くと、その場所に保存します。PC では同じファイルを対応版で開きます。この版で開けないファイルは、開けないことを示し、中身を変えずに残します。

### AIへの質問とPDF

- 「AIに質問」は囲んだ範囲を切り出し、テープを閉じて画像を作ります。利用できる iPadOS 26 以降の端末では、Vision で読み取った文字を端末の言語モデルに渡します。画像のまま質問するときは共有シートで AI アプリを選びます。自動では送りません。
- PDF は紙面の見た目を画像として保存します。「PDFにテープを出さない」を入れると、隠していた答えも出ます。元の文書と PC のテキスト付き PDF では、テープは目隠しです。秘密情報の削除には使えません。

## コメントとメンション

「…」の「コメント」でコメント一覧が開きます。コメントがあるノートでは、上のバーにも件数付きの吹き出しが出ます。ワークスペースに戻っても、左側の「編集中のノート」から「コメント」と「メンション」を開けます。件数は未解決のスレッド単位です。同じやり取りで複数回メンションされても1件です。

- ノート全体にコメントを追加できます。手書きや数式の場所を伝えるときは、なげなわで囲んで「選択範囲にコメント」を押します。
- 返信で `@` を入力すると、ノートに名前と ID が記録された参加者が候補に出ます。氏名を入力しただけの文章はメンションに数えません。
- 返信・メンション先の ID・解決状態は同じ `.sigma` に保存します。テープや蛍光線と同様、コメントの操作で本文の文字や式は変わりません。
- ローカルファイルでは本人を特定しないため、宛先を問わずノート内のメンションを表示します。共有サーバーへの自動送信、宛先へのプッシュ通知、コメントからのエージェント起動はありません。ファイルを共有するときは、コメントの内容と参加者情報も含まれることを確認してください。

## Goodnotes から移す

「…」の「ファイルを開く・取り込む」か、一覧のフォルダボタンから `.goodnotes`、それを含むバックアップ ZIP、または PDF を選びます。取り込みごとに新しいフォルダを作り、ZIP 内の階層を保ち、1冊ずつ別の `.sigma` に変換します。同名のデータには番号を付けます。原本は読み取り専用で扱います。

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
- `tests/browser/` は、同梱する Web の画面を Playwright の WebKit で動かす検査です。ペン・指・手のひらの扱い、曲がったマーカー、ページの追加、改行後に線が付いていく先、保存を確かめます。`build-web.mjs` のあと `mise exec -- pnpm --dir apps/desktop exec playwright test --config ../ipad/tests/browser/playwright.config.mts` で実行します。
- `NotebookUITests` は、ペンの線が PencilKit から保存まで届くこと、指で動かすときに書かれないこと、書いた直後に終了しても残ることをシミュレータで確かめます。シミュレータにはペンがないので、`SIGMA_UI_FINGER_PENCIL=yes` のときだけ指1本をペンの代わりにします。`UXTaskTests` は日常の操作のタップ数を数えます。個人のノートが入っていない専用のシミュレータで実行してください。
- `tests/PencilTraceTest.swift` は、線の終わりで止まったかを決める計算の検査です。`xcrun swiftc apps/ipad/Notebook/PencilTrace.swift apps/ipad/tests/PencilTraceTest.swift -o tmp/ipad/pencil-trace && tmp/ipad/pencil-trace` で実行します。
- シミュレータの Debug ビルドで `SIGMA_UI_FIXTURE` にテスト用 JSON、`SIGMA_UI_PENCIL=yes` を指定すると、9点の PKStroke を使ってネイティブ経路を確認できます。実機での筆圧・遅延・手のひらの誤検知や、iCloud の複数端末同期は別の検証が必要です。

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
