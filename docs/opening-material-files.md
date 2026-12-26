# 教材ファイルの形式と開き方

出力と `.sigma` を開く操作の手順は、Web の使い方ガイドの[「保存とファイルの受け渡し」](https://sigma.chocoschools.com/docs/files/)にあります。この文書はファイルの形式とOSとの連携の決まりをまとめます。

Sigma Studioの「出力する」で保存する教材は `.sigma` ファイルで、中身はSigmaDoc JSONです。
以前の `.sigma.json`、`.sigmadoc.json`、`.json` 教材も、「取り込む」の「sigmaファイル」で選べます。新しく出力すると `.sigma` になります。
旧形式の `.sigma.json` / `.sigmadoc.json` は、Sigma Studioを明示指定したOSの「開く」やコマンドラインから渡された場合も受け付けます。
旧ファイルをOSから直接開きたいときは、コピーの末尾全体を `.sigma` に変える方法もあります。JSONの中身を変える必要はありません。

開いたファイルは、ライブラリの新しい教材として取り込みます。編集中の教材は切り替える前に保存し、保存できなければ切り替えません。元のファイルは変更しません。

公開サイトの「SIGMA Studio で開く」リンク（`sigma-studio://open?url=…`）からも、同じく新しい教材として開けます。
仕組みとサイトの側に要ることは [open-in-sigma-studio.md](open-in-sigma-studio.md) を参照してください。

## 拡張子とOS連携の設計

`.sigma.json` の末尾は `.json` なので、全OSで独立した関連付けとして扱えるとは限りません。
Appleの [`pathExtension`](https://developer.apple.com/documentation/foundation/nsstring/pathextension) は最後のピリオド以降を拡張子と定義しています。
Microsoftの [`Path.GetExtension`](https://learn.microsoft.com/en-us/dotnet/api/system.io.path.getextension) も末尾からピリオドを探し、
[Windowsのファイル種別](https://learn.microsoft.com/en-us/windows/win32/shell/fa-file-types) は拡張子とProgIDで登録します。
このため移植可能な関連付けは単一の `.sigma` とし、一般JSONの関連付けを登録しません。
Linuxの[Shared MIME-info](https://specifications.freedesktop.org/shared-mime-info/latest-single/) は複合拡張子のglobにも対応しますが、
配布形式はOS間で統一します。独自MIMEは `application/x-sigma-studio` です。

[Electronの仕様](https://www.electronjs.org/docs/latest/api/app#event-open-file-macos)に従って、macOSの `open-file` は `ready` 前から購読します。
Windows/Linuxの初回起動はargv、追加起動は `second-instance` で受け取ります。追加起動の作業ディレクトリで解決した
パスを `requestSingleInstanceLock` のデータに入れ、Chromiumによる引数の変更にも影響されないようにします。
二番目のプロセスは保存ストアやAIセッションの初期化前に終了します。

mainはOSから受け取ったパスだけを保持し、rendererはライブラリの準備完了後に順番に取り込みます。
購読前のイベント、準備中の複数指定、workspace画面からの復帰に対応し、受領の確認まではキューを保持します。
読み込みとスキーマ検査の失敗は既存の画面内ステータスで表示します。
内部の `data/documents/*.sigmadoc.json`、ライブラリID、SigmaDocスキーマ、既存教材のファイル名は移行しません。

## 配布時の確認

[`fileAssociations`](https://www.electron.build/docs/api/electron-builder.interface.fileassociation/) は `.sigma` のみを宣言します。
macOSのInfo.plist、Windows NSIS/AppX、LinuxのMIME/desktop entryの生成に使います。
開発用Electronの起動だけでは、OSへのインストールや関連付けの動作は確認できません。
現在の標準配布対象はmacOS/Windowsで、Linux配布物は未提供です。

配布前には各対象OSで、未起動時と起動中のダブルクリック、複数選択、日本語・空白を含むパス、
編集→別ファイルを開く→保存再読込、アンインストールを確認してください。
Windowsではユーザー単位/全ユーザーのインストールとAppXも別々に確認します。
一般 `.json` の既定アプリが変わっていないことも確認します。
ローカル検証のためにインストーラを公開したり、OSの既定アプリを強制変更したりしないでください。

## PDF・PowerPoint の取り込み

「ファイル > 取り込む…」(教材一覧では「新規 > 取り込む…」) で PowerPoint か PDF を選ぶと、見た目を保ったページ固定の新しい教材として取り込めます。
PDF の取り込みの仕組みと確認方法は [pdf-import.md](pdf-import.md) を参照してください。
