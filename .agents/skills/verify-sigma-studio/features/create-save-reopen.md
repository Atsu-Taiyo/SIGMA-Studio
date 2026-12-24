# 教材を作って保存し、開き直す

利用者は「新規教材」で教材を作り、題名と本文を書く。教材は自動でこの PC に保存され、アプリを終了して起動し直しても、ワークスペース画面から開いても、書いた内容のまま開く。`.sigma` ファイルを渡して開くと、元のファイルを変えずに教材として取り込む。

## Sub-features

- `create-direct` 「新規教材」を押すと、直前の教材と同じ場所に空の教材を作り、作った場所をダイアログで示す。
- `create-menu` 「新規教材」に重ねて開くメニューから、空の教材・ホワイトボード・テンプレート・作成先のワークスペースを選べる。
- `save-auto` 題名と本文の変更は自動で保存され、状態表示が「このPCに自動保存済み」になる。
- `reload-browser` ローカルブラウザの再読み込みで、保存済みの題名・本文・教材 ID・版が変わらない。
- `reopen-restart` アプリを終了して起動し直すと、開いていた教材が同じ内容で開く。
- `reopen-workspace` ワークスペース画面の一覧から教材を開ける。
- `open-file` `.sigma` ファイルを渡して起動すると、その教材を取り込んで開き、元のファイルは変わらない。

## How to get to it (user POV)

- ツールバーの「新規教材」ボタンを押す (`create-direct`)。
- 「新規教材」ボタンに重ねて (またはフォーカスして ↓)、メニューの「空の教材」や「〇〇に作成」を選ぶ (`create-menu`)。
- ワークスペース画面 (右上の「ワークスペース」) の「新規」を押す。
- アプリのメニュー「ファイル」→「取り込む…」 (ワークスペース画面では「新規」→「取り込む…」。見ているフォルダに入る) で「sigmaファイル」を選び、「ファイルを選ぶ」で `.sigma` を選んでから「取り込む」を押す。
- ローカルブラウザの再読み込みボタン (`reload-browser`)。
- Finder / エクスプローラで `.sigma` を開く、または起動時に渡す (`open-file`)。

## Driving it with sigma-verify

Preconditions:

- **ブラウザ専用の独立した経路 (`reload-browser`)**: [pstack の検証](../SKILL.md) の手順で静的ビルドを作り、`pnpm run verify:pstack` を実行する。表示「ローカルに自動保存済み」、再読み込み前後の本文・保存済みの版・題名だけを誤って本文と判定しないことを `proof.json` で見る。以降の手動手順は Electron 用。
- `sv launch --run create --fresh` のあと `sv doctor --run create` が `HEALTHY`。
- 画面には「無題の教材」が1つ開いている。題名が「検証 二次関数の演習」の教材は無い。
- 以下のコマンドは `export SIGMA_VERIFY_RUN=create` のうえで実行する。

- **作る (`create-direct`)。** 「新規教材」を押す。`sv click --role button --name 新規教材 --exact`。ダイアログ「教材を作成しました」が開き、教材名「無題の教材」、ワークスペース「マイ教材」、フォルダ「ワークスペースの直下」、保存先「このPC」が並ぶ。`sv snapshot --within 'role=dialog[name="教材を作成しました"]' --out create/01-created.aria.yml` で残す。
- **閉じる。** `sv click --role button --name 閉じる --within 'role=dialog[name="教材を作成しました"]'`。タブ「無題の教材」が選ばれた状態で編集画面に戻る。
- **題名を付ける。** `sv fill --role textbox --name 教材タイトル --value "検証 二次関数の演習"`、続けて `sv press --key Enter --role textbox --name 教材タイトル`。タブの名前が「検証 二次関数の演習」になる (`sv assert --role tab --name "検証 二次関数の演習" --visible`)。
- **本文を書く (`save-auto`)。** `sv click --selector ".page-flow .ProseMirror" --nth 0`、`sv type --text "放物線 y=x^2 の頂点を求めよ。"`。状態表示が「このPCに自動保存済み」になる (`sv wait --text このPCに自動保存済み`)。`sv screenshot --out create/02-typed.png`。
- **保存を別の見方で読む。** `sv saved`。題名「検証 二次関数の演習」の教材が1件あり、`text` が「放物線 y=x^2 の頂点を求めよ。」、`workspace` が「マイ教材」。
- **起動し直す (`reopen-restart`)。** `sv restart`。続けて `sv doctor` が `HEALTHY`。`sv assert --role tab --name "検証 二次関数の演習" --visible` と `sv assert --selector ".page-flow .ProseMirror" --nth 0 --text "放物線 y=x^2 の頂点を求めよ。"` で、本文がそのまま。`sv screenshot --out create/03-after-restart.png`。
- **ワークスペース画面から開く (`reopen-workspace`)。** `sv click --role button --name ワークスペース --exact --nth 1` で一覧を開き、`sv snapshot --out create/04-workspace.aria.yml`。行「検証 二次関数の演習 …」がある。`sv dblclick --role row --name "/^検証 二次関数の演習/"` で開き、本文が同じことを `sv assert --selector ".page-flow .ProseMirror" --nth 0 --text "放物線 y=x^2 の頂点を求めよ。"` で確かめる。
- **ファイルに出力する。** `sv dialog --save evidence:create/exported.sigma`、`sv click --role button --name ファイル --exact`、`sv click --role menuitem --name 出力する…`、`sv click --role radio --name sigmaファイル`、`sv click --role button --name 出力する --exact --within 'role=dialog[name="出力する"]'`。ダイアログが閉じ、状態表示が「保存しました: <パス>」になり、`sv dialog --calls` の既定の名前が「検証 二次関数の演習.sigma」。
- **ファイルから開く (`open-file`)。** 出力したファイルのハッシュを取り (`shasum tmp/verify/create/evidence/create/exported.sigma`)、別の run で渡して起動する: `sv launch --run open-file --fresh --open tmp/verify/create/evidence/create/exported.sigma`。状態表示「JSONを読み込みました」とともに、ファイル名を名前にしたタブ「exported」が開き (`sv assert --run open-file --role tab --name exported --visible`)、本文が「放物線 y=x^2 の頂点を求めよ。」(`sv assert --run open-file --selector ".page-flow .ProseMirror" --nth 0 --text "放物線 y=x^2 の頂点を求めよ。"`)。`sv saved --run open-file` に「exported」の教材が1件ある。もう一度 `shasum` を取り、元のファイルが変わっていない。
- **メニューから作る (`create-menu`)。** run `create` に戻って (`export SIGMA_VERIFY_RUN=create`) `sv hover --role button --name 新規教材 --exact` でメニュー「新規教材」が開き、「空の教材」「ホワイトボード」「テンプレートから新規」「テンプレートを挿入」と「マイ教材に作成」が並ぶ (`sv snapshot --within 'role=menu[name="新規教材"]' --out create/06-new-menu.aria.yml`)。`sv click --role menuitem --name 空の教材 --exact` でダイアログ「教材を作成しました」が開き、`sv saved` の件数が1つ増える。
- **後片付けと証拠。** `sv stop --run create`、`sv stop --run open-file`。`tmp/verify/create/evidence/` に `create/*.png`・`create/*.aria.yml`・`create/exported.sigma`・`commands.log` が残り、`sv runs` で両方の run が `stopped`。

## Gotchas

- 「ワークスペース」という名前のボタンは2つある (左上のアイコンと右上のボタン)。`--nth 1` が右上のボタン。名前だけで押すと候補が2つ出て止まる。
- 何も書いていない新規教材は、終了時に片付けられて一覧から消える。起動直後の「無題の教材」も、何も書かずに `restart` すると消える。
- 新しい教材の本文の書体は「アプリ設定」の「既定のフォント」(初期値は TeX) で決まる。ツールバーの書体の表示は、空の段落ではこれと違う名前を示すことがある (2026-12-07 時点で「M PLUS 1p」と表示され、入力した文字は TeX の書体だった)。書体を確かめるときは `sv saved --file <fileId> --json` の `fontFamily` を見る。
- 本文を入れると、題名を付けていない教材は本文の冒頭が題名になる。題名を確かめる手順では先に題名を付ける。
- 自動保存はすぐではない。`sv saved` の前に、状態表示が「このPCに自動保存済み」になるのを待つ。
- 自動化された回帰の検査: `tests/electron/new-material-destination.spec.ts` (作成先)、`tests/electron/open-document.spec.ts` (ファイルから開く・元のファイルの保持)、`tests/electron/workspace-return-location.spec.ts`。
