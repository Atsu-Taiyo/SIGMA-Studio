# SigmaDoc 2.1 の iPad のノート

`ipad-note.sigma` は、iPad の枝 (Atsu-Taiyo/sigma-ipad-notes の a4e6d77e) のコードで作ったノートを、確定した 2.1 の形
(`docs/sigma-doc-schema.md`) に写したもの。元は `apps/ipad/NotebookUITests/NotebookUITests.swift` の見本 (2.0) で、
区間 3 つ (横罫・方眼)、本文に固定した図形、各種の置き場所 (文字・式・図形・区間・余白・置き場所なし) を持つ線 7 本。
写すときに、区間の開始を本文の並びへ入れ (`pageSection`)、線を `ink` のまとまりと層 (`inkLayer`) にし、2 つ目の区間の後ろに
空の区間 (白紙) を 1 つ足した。式の置き場所からは段落の ID を除いた (確定した形では式の ID から導く)。

iPad の枝はまだ試作の形で書くので、この見本は iPad のアプリが書いたものではない。iPad が確定した形で書くようになったら、
iPad で作ったノートで置き換える。

PC で開いて編集・保存しても区間・手書き・図形の位置が失われないことを
`src/lib/sigmadoc-21-roundtrip.test.ts` と `cli/sigmadoc-21.test.ts` が確かめる。手で書き換えない。
