# 手書きの判定の調べ（ぐちゃぐちゃで消す・止めると図形になる）

2026-12-22 に、公開のノート・手書きアプリとライブラリのソースと資料を読んで比べた。Σigma Note（iPad）の判定は
`apps/desktop/src/features/drawing/scratch-out.ts`（消す）と `apps/desktop/src/components/editor/notebook/held-shape.ts`（図形）にある。

GPL・AGPL のコードは写していない。考え方だけを参考にした。リンクは読んだときのコミットに固定してある。

## 止めると図形になる

| 実装（ライセンス） | 止まったとみなす動き | 図形の判定 | 大きさの下限 | ソース |
|---|---|---|---|---|
| js-draw（MIT） | 画面の点で半径 11 以内、平均の速さ 8.5 点/秒 未満が 0.5 秒続く。速さは前回との差を半分ずつ混ぜてならす | 直線・長方形の型に当て、外れの最大が `min(30, 大きさ/4)` 画面点以内（型ごとに 0.5〜1 倍） | 画面の点で 32 | [StationaryPenDetector.ts:18](https://github.com/personalizedrefrigerator/js-draw/blob/d11df39b2dec987f10922bbd2aaf50b289296d69/packages/js-draw/src/tools/util/StationaryPenDetector.ts#L18-L22)、[makeShapeFitAutocorrect.ts:87](https://github.com/personalizedrefrigerator/js-draw/blob/d11df39b2dec987f10922bbd2aaf50b289296d69/packages/js-draw/src/components/builders/autocorrect/makeShapeFitAutocorrect.ts#L87-L91) |
| Excalidraw（MIT） | 止めない。図形の道具で描き、離すと判定 | 64点に取り直す。始めと終わりの距離が道のりの 15% 以内なら閉じた形。閉じた形は「凸包の面積/外接長方形」「曲がりが強い4か所に集まる割合」「x と y の尖度の積」の3つで、長方形・ひし形・楕円の型との距離（許容 0.2・0.2・0.7 で割る）が 1.5 未満の一番近いもの。開いた形は細長さ 0.25 以下と、弦からの外れ 15% 以下で直線か矢印 | 画面の点で 25 | [convertToShape.ts:95-123](https://github.com/excalidraw/excalidraw/blob/9743fa54f920249a594305c9306e8204b6dbeaf7/packages/element/src/convertToShape.ts#L95-L123)、[同:359-415](https://github.com/excalidraw/excalidraw/blob/9743fa54f920249a594305c9306e8204b6dbeaf7/packages/element/src/convertToShape.ts#L359-L415) |
| Xournal++（GPL-2） | 止めない。図形の道具で描き、離すと判定 | 慣性モーメントで円らしさ（det > 0.95）と、半径からの外れの平均（< 半径の 10%）。多角形は線分ごとの慣性で 4 辺まで分け、つなぎ目の外れは三角形 30%・四角形 20%、直角は ±15°、水平・垂直は ±5° | 外接の対角 40 点（文書の単位） | [ShapeRecognizerConfig.h:18-27](https://github.com/xournalpp/xournalpp/blob/46f3688e6dfa3a8f4a0ba4f0bfa2857217feaf9a/src/core/control/shaperecognizer/ShapeRecognizerConfig.h#L18-L27)、[CircleRecognizer.cpp:62-75](https://github.com/xournalpp/xournalpp/blob/46f3688e6dfa3a8f4a0ba4f0bfa2857217feaf9a/src/core/control/shaperecognizer/CircleRecognizer.cpp#L62-L75)、[Settings.cpp:160](https://github.com/xournalpp/xournalpp/blob/46f3688e6dfa3a8f4a0ba4f0bfa2857217feaf9a/src/core/control/settings/Settings.cpp#L160) |
| Saber（GPL-3） | 図形ペンで、動き始めから 500ms ごとに判定し直し、離したときの最後の結果を使う（設定で変更可） | $1 認識器＋Protractor（パッケージ one_dollar_unistroke_recognizer、BSD-3、1.3.5）。直線・円・長方形・三角形・星 | なし | [shape_pen.dart:38-58](https://github.com/saber-notes/saber/blob/1dd4da6b92f423112669c820e3e1d0395f15722c/lib/data/tools/shape_pen.dart#L38-L58)、[prefs.dart:160-163](https://github.com/saber-notes/saber/blob/1dd4da6b92f423112669c820e3e1d0395f15722c/lib/data/prefs.dart#L160-L163) |
| Apple（メモ、マークアップ） | ペン先を画面に付けたまま「少し止める」。数値は非公開 | 1画の円・四角・星・直線・矢印・吹き出しなど（iPadOS 14 の記事では16種） | 非公開 | [Apple サポート 108919](https://support.apple.com/108919) |
| Google ML Kit | 判定のみ（止める動きは無い） | 学習済みのモデル `zxx-Zsym-x-shapes`（長方形・三角形・矢印・楕円）と AutoDraw | ― | [base models](https://developers.google.com/ml-kit/vision/digital-ink-recognition/base-models) |
| $1・Protractor・$Q（New BSD） | ― | 型の点列との距離。回転・大きさを正規化するので、型との違いを細かく見る用途には弱い | ― | [ACE Lab](https://depts.washington.edu/acelab/proj/dollar/index.html) |
| PaleoSketch（論文、Paulson & Hammond, IUI 2008） | ― | 方向の変化の比（DCR）と方向の極値の間の距離（NDDE）で、曲線か折れ線かを分ける。閉じ具合、重ね描き（総回転角）も見る。しきい値は本文を入手できず未確認 | ― | [Paulson の博士論文](https://oaktrust.library.tamu.edu/bitstream/1969.1/ETD-TAMU-2010-05-7808/2/PAULSON-DISSERTATION.pdf) |
| Rnote（GPL-3）、tldraw（独自ライセンス）、Write（AGPL-3） | 図形の自動判定は無い（Rnote は図形の道具だけ） | ― | ― | ― |

### Σigma Note の判定（1.0 (6)）との違い

- **止まった判定が厳しすぎる。** `use-ink-gestures.ts` は、1回のイベントで 0.75 点（文書の単位）より動くたびに待ち時間を始めから数え直していた。js-draw は半径 11 画面点、平均の速さ 8.5 点/秒で見ており、ペンを止めた手の震え（0.5〜2点）で数え直すことはない。実機で「止めても変わらない」主な原因と考える。
- 大きさの下限を紙の上の 15mm（57 点）で決めている。ほかは画面の点（25〜40）で決め、拡大して描けば小さい形も変わる。
- 円の当てはめはどこも「中心と半径（または慣性楕円）からの外れの平均」で、Xournal++ は半径の 10%、Σigma Note は 8.5%。大差はない。
- 閉じた形とみなす隙間は Excalidraw が道のりの 15%、Σigma Note は大きさの 28%。Σigma Note の方がゆるい。

## ぐちゃぐちゃで消す

| 実装（ライセンス） | 何を見るか | 消す相手 | ソース |
|---|---|---|---|
| Microsoft（Tablet PC・WPF の ScratchOut） | 「できるだけ水平に、少なくとも3回往復。高さが増えたら往復も増やす」。認識器が強い確信度で ScratchOut と返したときだけ | ジェスチャーの線と当たり判定した線 | [Application gestures](https://learn.microsoft.com/en-us/windows/win32/tablet/application-gestures-and-semantic-behavior)、[How to: Recognize Application Gestures](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/advanced/how-to-recognize-application-gestures) |
| Microsoft（Windows Journal / 入力パネル） | 入力パネルは単語の上の1画で消す。Journal は3画で消す（1〜2画は残す） | 単語 | [Providing Erasers](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/ms698143(v=vs.85)) |
| Microsoft の特許 US7551779 | 形は問わない。認識済みの単語と交わり、幅がその単語の 80% 以上（短い単語は 120%）、箱の幅の半分より長く横切り、一部が基線より上 | 単語の範囲（間の単語、隣の句読点も） | [US7551779](https://patents.google.com/patent/US7551779) |
| Goodnotes・Notewise（非公開） | 数値は非公開。Goodnotes は推奨のぐちゃぐちゃの形を示し、i の点のように外にある線は残ることがあると書く | ぐちゃぐちゃの下にあるペンと蛍光ペンの線 | [Notewise](https://help.notewise.dev/articles/3193655-scribble-to-erase-handwriting) |
| Apple（スクリブル） | 文字入力欄で「単語をぐちゃぐちゃに消す」。数値は非公開 | 単語 | [iPad ユーザガイド](https://support.apple.com/guide/ipad/enter-text-with-scribble-ipad355ab2a7/ipados) |
| Android 14（手書き入力） | 判定は IME（Gboard）側で非公開。アプリは `DeleteGesture`（矩形と単語/文字の単位）を受け取るだけ | 矩形内の文字 | [DeleteGesture](https://developer.android.com/reference/android/view/inputmethod/DeleteGesture) |
| MyScript iink・Nebo（非公開） | scratch と strikethrough を対応と書くが、数値は非公開 | 認識した内容 | [interactive features](https://developer.myscript.com/doc/interactive-ink/4.0/overview/interactive-features) |
| tldraw（独自ライセンス） | ぐちゃぐちゃの判定は無い。消しゴムの軌跡を「scribble」として描くだけ | 消しゴムの線分と、余白つきで交わる図形 | [Erasing.ts:95-133](https://github.com/tldraw/tldraw/blob/4ef85f2787670b6eaaf5e4f94786dac1bac9bd93/packages/tldraw/src/lib/tools/EraserTool/childStates/Erasing.ts#L95-L133) |
| Write（AGPL-3）、Rnote、Xournal++、Saber、Excalidraw、js-draw | ソースにぐちゃぐちゃで消す判定は無い（消しゴムの道具だけ） | ― | ― |

### Σigma Note の判定（1.0 (6)）との違い

- **往復の数を多く求めすぎている。** Σigma Note は向きの反転を 7 回（長い往復は 5 回）求める。Microsoft は「少なくとも3回の往復」を目安にしている。2〜3往復の小さな消し方は、いまはまず効かない。
- 丸を描くぐちゃぐちゃ（「round」）、ゆっくりのもの（「slow」）、往復の間隔が広いもの（「loose」）も、形だけで断っている。Microsoft の特許は形を問わず「消す相手とどれだけ重なるか」で決めている。
- 消す相手の選び方は、Σigma Note は「ぐちゃぐちゃの往復の間の面に、線の点の 75% 以上が入る」。特許は相手の幅の 80% 以上を覆うことを求める。考え方は近い。

## 使えるライブラリ

そのまま入れて得になるものは見つからなかった。

- one_dollar_unistroke_recognizer（BSD-3）は Dart。$1・$Q の JS 参照実装（New BSD）は型との一致度を返すだけで、型の形を細かく直す（傾き・楕円・角の位置）ことはできず、往復の判定にも使えない。
- Excalidraw の `convertToShape.ts`（MIT）は `@excalidraw/element` と `@excalidraw/math` に結び付いており、単独で入れられない。長方形・ひし形・楕円だけで、三角形や折れ線は無い。特徴量（凸包の面積の比、角への曲がりの集中）は考え方として借りる。
- ML Kit は Android・iOS のネイティブのみで、WKWebView の中の判定には使えない。

## 測った数（2026-12-22）

`apps/desktop/src/components/editor/notebook/ink-accuracy.measure.test.ts` で測った。線は2種類。

- 実機に近い合成の線（`apps/desktop/tests/fixtures/pen-motion.ts`）: 240Hz の点を WebKit のように 120Hz のイベントにまとめる。曲がる所で遅くなる手（2/3乗則）、8〜12Hz の震え、ゆっくりしたずれ、センサーの揺れ、拡大率 0.8〜2 倍。止めたときは、小さく行き過ぎて（0〜2mm）から、震えながら毎秒 0〜2.5mm ずれる。震えとずれの大きさは仮定で、実機の記録で確かめる。
- 人の線: Quick, Draw!（CC BY 4.0）の丸・四角・三角・直線・ジグザグと、UJI Pen Characters 2（CC BY 4.0、60人の英数字）。形だけを使い、点の時間と揺れは上の手で付け直した。データはリポジトリに入れない。

調整には合成の種1、Quick, Draw! の先頭200枚、UJI の trn の書き手を使い、下の数は確認用（種2、次の200枚、tst の書き手）。

| 止めると図形 | 1.0 (6) | 直した後 |
|---|---:|---:|
| 丸・傾いた楕円・いびつな丸 | 77〜85% | 100% |
| ゆるく止めた丸（止めた後に毎秒 0.8〜2.5mm ずれる） | 43% | 100% |
| 小さい丸 10〜15mm（画面の上） | 23% | 100% |
| 小さい丸 5〜10mm | 2% | 42% |
| 閉じきらない丸（1〜2割開く） | 13% | 45%（25% は折れ線などになる） |
| 四角・三角 | 78〜90% | 100% |
| 早く描いた四角・三角 | 73〜80% | 92〜97% |
| 折れ線 | 73% | 93% |
| 人の丸・四角・三角・直線・ジグザグ | 87・82・73・90・71% | 98・90・85・95・83% |
| 4〜8mm の文字を止めて離したとき、形が変わる | 5.1% | 6.7%（ほとんどはまっすぐな1画が直線になる。o・O が丸になるのは 0.14%） |
| 10〜20mm の文字を止めて離したとき | 21% | 36% |

| ぐちゃぐちゃで消す（効いた／効きすぎた） | 1.0 (6) | 直した後 |
|---|---:|---:|
| 2往復ちょうど（反転4回） | 0% | 0%（W と区別できないので効かない） |
| 1文字を2往復半〜3往復 | 0% | 80% |
| 2往復半〜3往復 縦・横・斜め | 0・35・3% | 53・87・65% |
| 4〜6往復 縦・横・斜め | 85・90・67% | 87・88・73% |
| 輪を描いて塗る | 0% | 65% |
| 大きい字（8〜14mm）を2往復半〜3往復 | 33% | 62% |
| 文字・W・m・Σ・∞・8・波線・取り消し線・筆算の線・ハッチングを、字の横や上に書く | 0% | 0% |
| 人の字（UJI、6,231画）を字の横に書く | 0% | 0% |
| 人の字を別の字の上に重ねて書く | 0% | 0.2% |
| 字の上に斜線を引いて塗る（消すのと区別できない。参考） | 65% | 65% |

効きすぎ（隣の行や隣の字を消す）はどの組も 0%。

### 何を直したか

- 止まった判定: 最新の点から画面で 2mm 以内に収まっている間を止まっているとみなす（`Stillness`）。以前は 1回のイベントで 0.75 点動くたびに数え直していた。
- 図形の大きさの下限: 拡大率が分かるときは、画面の上の大きさで見る（12mm、丸は 8mm）。字は画面の上の大きさで書かれるため。以前は紙の上の 15mm で、拡大して描くと外れていた。
- 閉じる隙間: 大きさの 28% か、道のりの 15%（Excalidraw と同じ）の大きい方。開いた弧にも当たる最小二乗の楕円を候補に足した。端が近いだけの折れ線は、開いた形として見直す。
- ぐちゃぐちゃ: 反転 7 回以上は今までどおり。反転 5〜6 回と輪は、往復の間隔が往復の長さの 3 割以下で、往復の 6 割（輪は 5 割）が下の線の中ほどを横切るときに消す。字が大きいほど広い間隔を許す。
- 消す相手: 線の 75% 以上が、ぐちゃぐちゃの外形（凸包）の中か、往復の間隔ほどの近さにあれば消す。以前は往復の間の面の中に半分以上入ることを求め、折り返しの先にある字の端の線が残った。長い線の一部だけを切るのは、反転 7 回以上のときだけ。
- 書いている間、ぐちゃぐちゃで消える線を薄くする（120ms ごとに判定）。

### 残ること

- 2往復ちょうどは W・M と形で区別できない。2往復半から効く。
- 字の上の斜線の塗りは、ぐちゃぐちゃと区別できない（1.0 (6) と同じ）。
- 95% に届いていないのは、ぐちゃぐちゃの細い往復が字の端まで届かない場合と、輪の塗り。合成の線の作り方（行き過ぎの量、往復の間隔）に頼った数なので、実機の記録で確かめてから詰める。
- 判定の時間は中央値で 1画 0.1ms。99% の値は Mac の負荷が高く（load 70〜100）信用できないので、測り直す。

測り直し: `INK_MEASURE=1 INK_DATA=<Quick, Draw! の <word>.part と ujipenchars2.txt を置いた所> INK_OUT=<出力先> INK_SET=tune|check pnpm exec vitest run src/components/editor/notebook/ink-accuracy.measure`（apps/desktop で）。`INK_RULE=old` で 1.0 (6) の止まった判定を真似る。

### 考えながら止まったとき（字が勝手に図形にならないか）

字の1画を書いて止まる場合と、画の途中で止まってから続ける場合を、止めた時間ごとに数えた。図形になった割合で、字1種・止め方1種・止めた時間1つにつき 40画を数えた（`INK_ONLY=pause`）。「後」は、直線の下限を画面上 8mm にした後（それまでは紙の上の 24 点で、縮小すると 4mm 弱で直線になっていた）。

| 画面上の字の大きさ | 字 | 止め方 | 1.0 (6) 450 / 650 / 1000ms | 後 450 / 650 / 1000ms |
|---|---|---|---|---|
| 5mm | 一 二 十 | 終わりで止まる | 1 / 10 / 8% | 0 / 0 / 1% |
| 5mm | 一 二 十 | 途中で止まって続ける | 0 / 0 / 0% | 0 / 0 / 0% |
| 5mm | 口 日 く し つ 2 7 L V | 終わりで止まる | 0 / 1 / 1% | 0 / 0 / 0% |
| 5mm | 同上 | 途中で止まって続ける | 2 / 10 / 7% | 0 / 1 / 0% |
| 5mm | ○ | どちらも | 0% | 0% |
| 12mm | 一 二 十 | 終わりで止まる | 33 / 73 / 77% | 73 / 83 / 89% |
| 12mm | 一 二 十 | 途中で止まって続ける | 13 / 27 / 19% | 0 / 3 / 3% |
| 12mm | 口 日 く し つ 2 7 L V | 終わりで止まる | 5 / 21 / 32% | 10 / 37 / 48% |
| 12mm | 同上 | 途中で止まって続ける | 33 / 48 / 50% | 51 / 59 / 60% |
| 12mm | ○ | 終わりで止まる | 0 / 45 / 88% | 0 / 88 / 100% |

300ms 以下の止まりでは、どちらも 1.4% 以下だった。

- 普段の大きさ（5mm 前後）の字は、0.5〜1秒止まっても、ほぼ図形にならない（1.0 (6) より少ない）。
- 12mm くらいの大きい字で 0.5秒以上止まると、半分ほどが直線か折れ線になる。1.0 (6) より多い。止まった判定をゆるめたので、ペン先が少しずつ動く「考えている止まり」も止まりとして数えるようになったため。わざと止めた図形と形の上では区別できないので、オーナーの記録（取り消した画に印が付く）を見てから、待つ時間か大きさの下限を決める。
