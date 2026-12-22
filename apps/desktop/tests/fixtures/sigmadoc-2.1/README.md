# SigmaDoc 2.1 の iPad のノート

`ipad-note.sigma` は iPad の枝 (Atsu-Taiyo/sigma-ipad-notes の a4e6d77e) のコードで作ったノート。
元は `apps/ipad/NotebookUITests/NotebookUITests.swift` の見本 (2.0) で、iPad と同じ関数
(`splitSheet`・`appendSheet`・`createInkStroke`・`withInkShapes`) で区間を 3 つにし、横罫・方眼、
本文に固定した図形、各種のピン (文字・式・図形・区間・余白) を持つ筆跡を足して `parseSigmaDocument` を通した。

PC で開いて編集・保存しても区間・インク・図形の位置が失われないことを
`src/lib/sigmadoc-21-roundtrip.test.ts` が確かめる。手で書き換えない。
