# SigmaDoc Schema

## Current Version

保存形式は SigmaDoc 2.0、2.1、2.2 です。2.1 は区間・手書き・横罫・文字に追従する図形・段落の固定行を保護します。2.2 は下記の用紙4種を保護します。

`SigmaDoc` は教材データの正本です。Tiptap JSON、HTML、TeX全文、SVG、PDF、編集UIの一時状態は正本にしません。通常の検証と保存は `src/lib/sigma-doc-schema.ts` の `parseSigmaDocument` を使い、ファイル読み込みだけは `recoverSigmaDocument` で局所的に壊れた要素を除外した後、最後に同じ厳格schemaを通します。編集・保存前には `src/lib/page-layout.ts` の `ensurePageLayout` で `pageLayout` を正規化します。

デスクトップ版では、Electron main process が管理するローカルlibrary内の `documents/<fileId>.sigmadoc.json` にSigmaDoc JSONを保存します。`workspace`、`folder`、`file`、revision、asset参照は文書管理メタデータであり、SigmaDoc本体とは役割を分けます。`fileId` はローカルlibrary上のファイル管理ID、`docId` はSigmaDoc内部IDです。provider固有のtable名、bucket名、policy名はSigmaDoc JSONへ保存しません。

`2.0` の大きな変更点は、本文フローに `list` / `listItem`、`layoutSection`、`boxBlock` をfirst-class nodeとして持つことです。箇条書き・番号付きリスト・入れ子リストは、見た目の記号を付けた段落ではなく、SigmaDocの構造として保持します。単純なTeX風の箱はoverlay図形ではなく `boxBlock` と `BoxFrameSpec` に保存します。コメント、コメントリアクション、問題エリアレイアウト、問題番号、ページ設定、running region、単一の連続overlay snapshotも現行schemaの一部です。本文は `content` の論理順だけを持ち、ページごと、段ごと、図形ごとに分割しません。

読み込みルールは次の扱いです。

- `version` は `"2.0"`、`"2.1"`、`"2.2"` を受け付けます。
- `1.x` は受け付けません。読み込み時の移行処理は持ちません。
- 本文ブロック、文中要素、コメント、overlay shape/assetは個別検証し、読めない1件だけを除外して残りを開きます。
- `version`、`docId`、`metadata`、`content`配列、`outputProfiles` などの必須構造が壊れている場合は復旧せず、文書全体の読み込みを中止します。
- 局所復旧が発生したローカル教材は、自動保存前に原文JSONを `data/recovery/` へ保護します。
- 未定義フィールドは、正規データとして保持しません。

## 版の決め方 (2.0、2.1、2.2)

前の版で読めない内容や読み落とす内容を使うときだけ版を上げます。判定は `features/document/model/version.ts` の `requiredSigmaDocVersion` の 1 か所で、次の表を見ます。

| 2.1 にする内容 | 2.0 の読者で起きること |
| --- | --- |
| 本文の `pageSection` (区間の開始) | 本文要素の種類が不明で、その要素が落ちる (区間が消え、紙の境目が無くなる) |
| 文書の `ink` と図形の `inkLayer` (手書き) | 知らない項目・図形として落ちる |
| `pageLayout.background` と `pageSection.background` の `"lines"` (横罫) | 値が不明で読み込みに失敗する |
| 図形の固定の `follow: "text"` (文字に追従する図形) | 知らない項目として落ち、図形の置き方が変わる |
| 段落の `fixedLine` (固定行) | 知らない項目として落ち、行の改行位置と位置が変わる |

- `pageLayout.background` または任意の `pageSection.background` に `cornell` (コーネル)、`halves` (左右2分割)、`checklist` (やること)、`staff` (五線譜) がある教材は **2.2** です。iPad 1.0 (12) までが書いた 2.1 の用紙も読み、保存時は 2.2 にします。0.2026.1065 は 2.1 の未知の区間を復旧時に落としますが、2.2 なら読み込み前に断ります。
- 表に無い教材は入力の版を保ちます。2.0 の教材は開くだけでは 2.1 になりません。表示も保存の中身も変わりません。新しく作る教材は 2.0 です。
- 用紙を取り除いても 2.2 から 2.1 や 2.0 へ、また 2.1 から 2.0 へは自動で戻しません。表の内容がすべて無い教材だけ、利用者が明示したときに 2.0 の写しを書き出せます。
- 新しい内容を足すときは、直前に配布した版の読者で上の二つのどちらかが起きるかを確かめ、起きるなら表に 1 行足します (段落に任意の項目を足す場合も同じ。2.0 の読者は知らない項目を黙って落とします)。起きないものは表に足さず、版も上げません。
- 判定はすべての保存の入口で通します: ローカル保存と自動保存 (`ensurePageLayout`)、復旧の保存、`.sigma` の書き出し、CLI とローカル MCP の書き込み、AI 編集の承認、共有教材への書き込み (`SharedDocument.change` の前)。読み込み (`parseSigmaDocument`) は入力の版を表で検査し、表の内容があるのに 古い版を名乗る教材は必要な版で読みます。
- この版より新しい版 (`2.3` など) は壊れた教材として扱わず、「新しい版の Sigma Studio で保存されています」と出して開きません。書き換えません。
- iPad の試験版が書いた古い 2.1 の形 (`pageLayout.sections`、図形の `props.ink`) は読みません。その項目がある教材は黙って項目を落とさず、「試験版の形式のため開けません」と出して開かず、書き換えません。
- 図形の置き方は版で変えません。2.0 の教材に手書きを 1 本足して 2.1 になっても、前からある図形は同じ位置に描きます。新しい追従は図形ごとの `follow` で指定します。

## 区間 (手で作った紙)

区間は、紙を必ず改める境目に ID と用紙を与えたものです。本文の並びの中に、専用の要素として置きます。

```ts
interface PageSectionBlock {
  type: "pageSection";
  id: string;
  /** この区間の紙の模様。無ければ pageLayout.background。 */
  background?: "none" | "lines" | "grid" | "dots" | "cornell" | "halves" | "checklist" | "staff";
}
```

- 置けるのは `content` の最上位だけです (枠・リスト・問題・段組の中には置けません)。
- 区間を 1 つでも持つ教材は、`content` の先頭が必ず `pageSection` です。最初の紙にも保存された ID があり、教材の ID から導きません (複製で教材の ID が変わっても所属は変わりません)。
- 本文のブロックの所属は、本文の並びだけで決まります (開始から次の開始の直前まで)。別の配列や先頭ブロックの ID で所属を持ちません。
- 空の区間 (開始が続く・末尾の開始) は空の紙 1 枚です。紙は中身が無くなっても残り、消えるのは区間を消す操作だけです。入力のための空段落は、利用者が空の紙に書き始めたときに作ります。
- 区間の開始は必ず新しいページから始まります。2 段組以上でも改段ではなく改ページです。通常の手動改ページ (`pagination.break`) とは別のもので、区間の開始の直後にある手動改ページは空の紙を足しません。
- 区間の中は今までどおり自動改ページで続きます。紙の番号 (`leaf`) は区間の中での 0 からのページの数です。段組でも段ではなくページを数えます。
- ページ番号・ヘッダー・フッターは区間をまたいで通しで数えます。
- ホワイトボードには区間を置けません。読み込みで除き、復旧の報告に出します。
- 印刷・PDF・TeX (`\clearpage`)・公開ページは、区間の開始で新しいページにします。

### 整った形を保つ決まり

次の 2 つが崩れた教材は、読み込み (`recoverSigmaDocument`) と、共有の合流・CLI の三者合流の後の整え (`settleSections`) で直します。直した内容は復旧の報告と合流の報告に出します。直す開始の ID は決まった作り方にするので、二つの端末が同時に直しても同じ ID になり、開始は 1 つに重なります。

| 崩れ | 直し方 |
| --- | --- |
| 区間を持つのに先頭が開始でない (例: 先頭の区間を消すのと同時に、その中へ書き足した) | 先頭に開始を入れる。ID は `page_section_` + SHA-256(`"lead\0"` + 先頭のブロックの ID) の先頭 16 桁 |
| 2.1 以上で、ホワイトボードでない教材の本文が空になった (例: 二人が別々の区間を同時に消した) | 空の区間を 1 つ入れる。ID は `page_section_` + SHA-256(`"empty\0"` + `docId`) の先頭 16 桁 |

共有教材では、1 つ目の崩れは、見せるときに直すだけでは足りません。共有サーバーも配布済みの版も、区間を持つのに先頭が開始でない教材を読まないので、二人の編集を合わせた端末が、先頭の開始を教材に書き込みます (`features/collaboration/model/first-page.ts`、MISS の R43)。

- ID は `page_section_` + SHA-256(`"lead\0"` + `docId`) の先頭 16 桁。共有の文書では消した ID を二度と使えないので、それが消されていれば、その ID から同じ作り方で次の ID を作ります。何台が同時に書いても、開始は 1 つです。
- 置く場所は、消したブロックも含めた並びのいちばん前です。消えた区間に同時に書き足されたブロックは、後から届いたものも、この区間に入ります。
- 用紙は、消えた区間のものを引き継ぎます。紙に固定した図形、余白のコメント、ページごとのヘッダーは、区間が消えたときに 1 ページ前へ移っているので、元のページへ戻します。
- 区間を消した人がそれを取り消すと、元の区間が戻り、書き込んだ開始は消えます。その紙に線があれば残します。

開始の ID の重複、最上位以外の開始は、読み込みで断ります (直しません)。ただし合流の後の整えで、決まった作り方の ID が既にある開始と同じになったときは、新しく入れずに既にある開始を先頭へ動かします (例: `R` = lead(x) で `AaRx → Rx` と `AaxR` を合わせた `xR` は `Rx` にする)。整えは何度通しても結果が変わりません。

### 区間の操作

| 操作 | 決まり |
| --- | --- |
| 紙を足す | 指定した区間の最後のブロックの後 (次の開始の前) に新しい開始を 1 つ入れる。段落は足さない。用紙は前の区間を引き継ぐ |
| 分ける | 最上位のブロック b の前に開始を入れる。b がすでに区間の先頭なら何もしない。紙に固定した線は、b のあるページより後の紙のものを新しい区間へ移し、`leaf` から b のページの番号を引く (画面の組版から数える。b のページ自身の線は元の区間に残る) |
| つなぐ | 開始を 1 つ消す。中身は前の区間に入る。その区間の紙に固定した線は前の区間へ移し、`leaf` に前の区間のページ数を足す |
| 並べ替え | 開始と中身を 1 つのまとまりとして動かす。先頭の区間を下げるときは、次の区間を上げる。ページの番号や紙の上の位置で覚えているもの (そのページだけのヘッダーとフッター、ページごとの段の罫線、紙に固定した図形、範囲へのコメント) も、新しい番号と位置へ直す |
| 消す | 開始・中身・その区間に属する線 (「所属」) を消す。最後の 1 つを消すと、新しい ID の空の区間を 1 つ残す |
| 複製 | 開始・中身・属する線と図形を新しい ID で写し、写した中の参照だけを張り直す。画像の asset は共有する |

- 「分ける」「つなぐ」は紙のページ数を使うので、画面 (組版がある所) だけで行います。CLI と AI は行いません。
- 通常のブロックの削除・移動・選択範囲の削除は、区間の開始を消しも動かしもしません。ブロックを動かすと、そのブロックだけが行き先の区間に入ります (動かしていないブロックの所属は変わりません)。
- AI と MCP の本文ツールは開始を本文要素として扱わず、ID を指定して消す・動かす・書き換えることはできません。`END_OF_DOCUMENT` への挿入は最後の区間に入ります。
- 本文のコピーと貼り付けは開始を運びません (貼り付けで区間は増えません)。

### 同時編集での決まり

判断できないときは、書いたものを失わない側に倒し、利用者に知らせます。共有教材の合流 (`SharedDocument`) と CLI の三者合流 (`notebook-review`) で同じ決まりにします。

| 同時に起きたこと (大文字が開始、小文字が段落) | 結果 |
| --- | --- |
| 二人が同じ所で分ける (`Aabc → AaBbc / AaCbc`) | 開始を 2 つとも残す (`AaBCbc` のように片方が空の紙)。どちらの開始の ID と、そこへの参照も残す |
| 分けると、分けた所のブロックを消す (`Aabc → AaBbc / Aac`) | 合流後の並びのとおり。区間 B は残る |
| 区間を消すと、その区間へ書き足す (`AaBb → Bb / AaxBb`) | 書き足したブロックは残る。先頭が開始でなくなるので、先頭の開始を直す (上の表。共有教材では端末が書き込む)。x は直した先頭の区間に入り、「同時の編集で区間が分からないブロックがあります」と知らせる |
| 二人が別々の区間を消して本文が空になる (`AaBb → Bb / Aa`) | 空の区間を 1 つ残す (上の表) |
| 区間を消すと、その区間の段落を書き換える (`AaBb → Bb / a を ax に`) | 共有教材の決まりのとおり、消した側が勝つ (消したエンティティへの同時の編集は捨てる。MISS の削除の決まりと同じ)。捨てた編集の数を知らせる。CLI の三者合流は今までどおり「編集対削除」として報告し、書き戻さない |
| 区間を動かすと、その区間へ書き足す (`AaBb → BbAa / AaBbx`) | 書き足しの時点の区間 (書いた端末がブロックの前の開始として記録する) が分かるので、書き足したブロックをその区間の中へ移す (`BbxAa`)。記録が無い・その区間が無いときは動かさず、「同時の編集で区間が分からないブロックがあります」と知らせる |

- 書き足しの時点の区間の記録: 端末は最上位に新しいブロックを入れる書き込みで、そのブロックの ID と、その時に前にあった開始の ID (と同じ区間で前にあったブロックの ID) を、共有の文書の取り消し対象外の表 (`placedIn`) に書きます。合流の後の整え (`settleMergedNotebook`) だけが読み、区間が動いたときにそのブロックを区間へ戻すのに使います (前にあったブロックがその区間にあればその後ろ、無ければ区間の始まり)。ブロックが別の区間へ動かされたり消されたりしたら、記録は捨てます。SigmaDoc のファイルには書きません。
- 知らせた結果はそのまま残し、利用者が直します (自動でさらに動かしません)。

### 区間を親にする形との比較

区間に子のブロックの並びを持たせる形 (`{ type: "pageSection", blocks: [...] }`) も試しました。共有の合流 (`SharedDocument`) で同時編集を流した結果です (2026-12-22)。

| 同時に起きたこと | 開始の要素 (この仕様) | 子の並び |
| --- | --- | --- |
| 区間を動かす + その区間に書き足す | 記録で移動先に付ける (記録が無ければ知らせる) | 書き足しが区間と一緒に動く |
| 同じ所で分ける | 両方の開始が残る | 両方の区間が残る |
| 区間を消す + 書き足す | 書き足しが残る | 書き足しが消える |

子の並びでも、消すのと同時の書き足しの決まりが別に要ります。そのうえ最上位の `content` を本文の並びとして読むコード (約 280 か所) と編集面の文書の形をすべて変える必要があります。開始の要素は、区切り線 (`divider`) と同じ扱いの所 (約 70 ファイル) に種類を 1 つ足し、合流の後の整えを 1 つ置けば済むので、開始の要素を採ります。

### 2.0 からの変換

区間を持たない教材で、利用者が初めて区間を使う操作 (紙を足す・分ける・紙の模様を変える・紙に固定する線) をしたときだけ変換します。

- 1 段組: 先頭に開始を 1 つ入れ、最上位のブロックの手動改ページ (`pagination.break`) ごとに、そのブロックの前に開始を入れます。手動改ページは外しません (区間の開始の直後なので空の紙は増えず、区間をつないでも元の改ページが残ります)。先頭のブロックの手動改ページでは開始を増やしません。自動改ページでは分けません。枠・引用・問題の中の改ページはそのまま残します。
- 2 段組以上: 先頭に開始を 1 つだけ入れます (改段はそのまま)。
- 開始の ID: 先頭は `page_section_` + SHA-256(`"first\0"` + `docId`)、改ページの所は `page_section_` + SHA-256(`"break\0"` + `docId` + `"\0"` + ブロックの ID)、どちらも先頭 16 桁。入力の種類を分けるので、ブロックの ID が何でも先頭と重なりません。何度変換しても、二つの端末が同時に変換しても同じ ID になります。
- ホワイトボードは区間を作らず、手書きだけで 2.1 になります。
- 変換で見た目は変わりません。

## 手書き (ink)

手書きの線は、図形 (`pageLayout.overlay`) ではなく文書直下の `ink` に置きます。重なりの順とグループは、図形の並びに置く層 (`inkLayer`) で持ちます。

```ts
interface SigmaDocument {
  // ...
  ink?: { chunks: InkChunk[] };
}

/** 線のまとまり。1 つの層で、同期の単位。 */
interface InkChunk {
  id: string;
  strokes: InkStroke[];
}

interface InkStroke {
  id: string;
  brush: "pen" | "pencil" | "fountain" | "highlighter" | "tape";
  /** #rrggbb。透明度は筆の種類で決まる (蛍光ペン 0.37、鉛筆 0.76、ほか 1)。 */
  color: string;
  /** 線幅 (px)。線の太さはこの値だけで決まる。0 より大きく 256 以下。 */
  width: number;
  /** 置き場所。これだけが位置を決める。 */
  pin: InkPin;
  /** 点と筆圧などをまとめた分けられない値 (「筆跡のデータ」)。 */
  data: string;
}

/** 本文の図形の並び (pageLayout.overlay.overlaySnapshot.shapes) に置く。 */
interface OverlayInkLayerShape {
  id: string;
  type: "inkLayer";
  x: 0; y: 0;
  /** 図形と同じ: 本文の前か後ろか、グループ、ロック、非表示、不透明度。 */
  stackLayer?: "foreground" | "background";
  parentId?: string;
  locked?: boolean;
  hidden?: boolean;
  opacity?: number;
  props: { chunkId: string };
}
```

- 1 本の線は 1 つの `InkStroke` で、1 本ずつ選び、動かし、消せます。線幅と置き場所はそれぞれ 1 か所だけにあります (図形の `size`・`strokeScale`・`anchor` は持ちません)。
- 筆跡を文字に重ねても本文は変わりません (本文にマークを入れません)。置き直しは線全体の平行移動だけで、改行で線を分けません。
- テープの開閉は保存しません。印刷では「隠す」か「省く」を選べます。

### 重なりの順とグループ (層)

- まとまり (`InkChunk`) 1 つが層 1 つです。層の重なりの位置は、図形の並びの中の `inkLayer` の位置で決まり、層の中の線はまとまりの `strokes` の順に重なります。画像 → 線 → 文字の図形、のような順は、その位置に `inkLayer` を置いて表します。
- 本文の文字の後ろに描く線 (下地のある所の蛍光ペンなど) は、`stackLayer: "background"` の層に入れます。前に描く線は `"foreground"` の層です。
- まとまりと `inkLayer` は 1 対 1 です。`inkLayer` の無いまとまりは読み込みで一番上に層を足し、まとまりの無い `inkLayer` は除きます (どちらも復旧の報告に出す)。`inkLayer` は本文の図形の並びにだけ置けます (ヘッダー・フッターには置けません。読み込みで断ります)。
- 1 つのまとまりは 1,000 本まで、JSON で 512 KiB までです。超えるときは、すぐ上に新しい層を作って続けます (重なりの順は変わりません)。1 本だけで 512 KiB を超える線 (点の数は 65,535 まで) は、その線だけのまとまりにします。
- 層とまとまりの 1 対 1、線の ID が文書全体で 1 つずつであること、層の順、層の属性は、1 回の確定 (読み込み・保存・合流の後の整え) でまとめて検査します。
- グループ: グループの親子関係 (層の `parentId`) と、線の置き場所 (`pin`) は別々に持ちます。図形と線を 1 つのグループにすると、線は `parentId` がそのグループの層へ移りますが、置き場所は変えません (解答の段落に固定した線は、グループに入れても解答の段落に固定したまま、所属も同じ)。グループを解くと、線はグループの無い層へ戻り、置き場所はそのままです。
- グループを動かすと、中の線も 1 回だけ一緒に動きます。同じグループの中の図形に固定した線は、その図形と一緒に動くので置き場所を書き換えません。それ以外の線は、置き場所の `dx`,`dy` (`formula`・`figure` は枠の大きさで割った `rx`,`ry`、`free` は筆跡のデータの最初の点) を動かした分だけずらします。
- 子から枠が決まるもの (`group`) と `inkLayer` は、線の置き場所 (`figure` の `shapeId`) にできません (読み込みで断ります)。グループの枠 (`props.w`・`props.h`) は今までどおり子の図形から決め、線は含めません。画面の選択の枠だけが線も含みます。
- ロック・非表示・不透明度は層ごとに持ちます (線ごとには持ちません)。

### 置き場所 (pin)

```ts
type InkPin =
  | { type: "text"; blockId: string; offset: number; dx: number; dy: number; edge?: true }
  | { type: "formula"; mathInlineId: string; rx: number; ry: number }
  | { type: "figure"; shapeId: string; rx: number; ry: number }
  | { type: "sheet"; sectionId: string; leaf: number; dx: number; dy: number }
  | { type: "free" };
```

| 種類 | 決まり |
| --- | --- |
| `text` | `blockId` の段落の文字の位置 `offset` (UTF-16 の単位。数式と改行は数えない。`lib/text-positions.ts` と同じ) の文字の左上から、線の最初の点までが `dx`,`dy`。`edge` があれば `dx` は紙の左端からの位置で、行の上下だけに付いていく |
| `formula` | 数式 `mathInlineId` の表示の枠を (0,0)〜(1,1) とした座標で、線の最初の点の位置。枠の外も表せる (負や 1 より大きい値も可)。段落は数式の ID から導く |
| `figure` | 図形 `shapeId` (`group` と `inkLayer` 以外) の回転前の枠を (0,0)〜(1,1) とした座標で、線の最初の点の位置。枠の外も可 (左端 100・幅 50 の図形に x=90 から描いた線は `rx = -0.2`) |
| `sheet` | 区間 `sectionId` の `leaf` 枚目の紙の左上から、線の最初の点まで |
| `free` | 筆跡のデータの点をそのまま文書の座標で描く (ホワイトボードと、本文の流れに付けない線) |

- 本文を編集すると、`text` の置き場所は文字に付いていきます。文字の前に書き足すと後ろへずれ、置き場所の文字を消すと `edge` になって行の上下にだけ付いていきます。段落を分ける・つなぐと、その文字のある段落へ移ります。
- 区間は、そこに固定した線の最大の `leaf` までの紙を必ず持ちます。本文が減って区間のページ数が減っても、線は次の区間や紙の外に出ません (足りない分は空の紙を足して描きます)。
- 出力から外れる所 (生徒用で隠す解答など) に固定した線は、その所と一緒に出しません。参照の切れた線として扱いません。

### 所属 (どの区間の線か)

線の所属は置き場所だけから導きます。まとまりは所属を持ちません。

| 置き場所 | 所属する区間 |
| --- | --- |
| `sheet` | `sectionId` |
| `text` | `blockId` の段落がある区間 |
| `formula` | 数式がある段落の区間 |
| `figure` | その図形の所属 (本文に固定した図形はその段落の区間、図形に固定した図形はその先、ページに固定した図形とホワイトボードは区間なし) |
| `free`、参照の切れた線 | 区間なし |

- 区間を消すと、その区間に所属する線を消します。区間なしの線は消しません。
- 本文のブロックを別の区間へ動かすと、そのブロックに固定した線の所属も一緒に変わります (線は何も書き換えません)。

### 置き場所の相手が無くなったとき

- 画面 (組版がある所) で段落・数式・図形を消したら、そのとき描いていた紙の上の位置で `sheet` に付け替えます (図形を消しても線は巻き込みません)。
- CLI と AI (組版が無い所) で相手を消したときは付け替えず、参照の切れた置き場所をそのまま残します。画面は参照の切れた線を筆跡のデータの点 (描いた時の文書の座標) に薄く描いて「置き場所を失った線」と示し、勝手に紙へ固定しません (描いた時の座標は、後の本文の変化で本当の位置と違うことがあるため)。利用者が動かすか固定し直したときに初めて新しい置き場所を書きます。
- 区間を消したときは、所属する線も消えます (上の「所属」)。共有で、区間の削除とすれ違って届いた線は、描かずに、書いた人の端末で控えに入れます ([sigmadoc-21-server-changes.md](sigmadoc-21-server-changes.md)「3」)。

### 筆跡のデータ (第 1 版)

`data` は点と筆圧・傾き・方位・時刻 (Apple Pencil Pro では軸まわりの回転も) を 1 つにまとめた値で、合流でも部分的に書き換わりません (`features/drawing/ink-data.ts`)。次のバイト列を、base64url (RFC 4648 §5、`=` の詰め物なし) にしたものです。

| 順 | 中身 | 形 |
| --- | --- | --- |
| 1 | 形式の番号 | 1 バイト。`1` |
| 2 | 旗 | 1 バイト。bit 0 = サンプルあり、bit 1 = 回転あり (bit 0 が無いときの bit 1 は断る)。ほかのビットは 0 (0 でなければ断る) |
| 3 | 点の数 N | 符号なし LEB128 (1〜65535) |
| 4 | 座標 | 点ごとに x、y の順。値は `Q(v) = floor(v × 10 + 0.5)` (0.1 px 単位、.5 は +∞ 側へ丸める)。最初の点は Q そのもの、2 点目からは前の点の Q との差。どれも zigzag (`(n << 1) ^ (n >> 31)`) の符号なし LEB128 |
| 5 | サンプル (旗の bit 0 のときだけ) | 点ごとに 3 バイト: 筆圧 `floor(clamp(p, 0, 1) × 255 + 0.5)`、傾き (紙面からの角度、ラジアン) `floor(clamp(a, 0, π/2) / (π/2) × 255 + 0.5)`、方位 (x 軸の正から y 軸の正 (下) へ回る角度、ラジアン) `floor(mod(z, 2π) / 2π × 256 + 0.5) mod 256` |
| 6 | 時刻 (旗の bit 0 のときだけ) | 点ごとに、前の点からの ms を符号なし LEB128。時刻 T は最初の点からの経過 `floor(t − t0 + 0.5)` で、前より小さければ前と同じにする |
| 7 | 回転 (旗の bit 1 のときだけ) | 点ごとに 1 バイト: 軸まわりの回転 (ラジアン) `floor(mod(r, 2π) / 2π × 256 + 0.5) mod 256` |
| 8 | CRC | 1〜7 の全バイトの CRC-32 (zlib の crc32。多項式 0xEDB88320、初期値と最後の反転 0xFFFFFFFF)。4 バイト、リトルエンディアン |

- 点の座標は、描いた時の文書の座標 (ホワイトボードは面の座標) です。描くときは、置き場所が決める位置に最初の点を置き、残りの点は差のとおりに並べます。
- サンプルのある線で、ある点に値が無いときは、筆圧 0.5、傾き π/2、方位 0、時刻は前の点と同じを入れて書きます。サンプルの無い線 (旗 0) は 5〜7 を持ちません。
- 回転は Apple Pencil Pro の `UITouch.rollAngle` (ラジアン) をそのまま入れます。Apple の資料は範囲と向きを書いていない (回転を測れないペンは 0 とだけある) ので、方位と同じく 1 周で丸めて、どの範囲 (−π〜π でも 0〜2π でも) の値も同じバイトになるようにしました。精度は約 1.4°。回転が 1 点でもある線はすべての点に書き (無い点は 0)、回転の無い線は旗の bit 1 を立てず、回転を足す前と 1 バイトも変わりません。描くときに回転を使わない実装も、読んで残します。
- 読み込みは、形式の番号・旗・点の数・LEB128 の長さ (5 バイトまで)・余ったバイト・CRC のどれかが合わない線を除き、「筆跡のデータが欠けています」と復旧の報告に出し、原文の JSON を `data/recovery/` に残します (黙って描かない・別の形で描くことはしません)。
- 固定の例 (`ink-data.test.ts` が確かめる。別の実装でも同じバイト列になること):
  - 点 (12.34, 56.78, 筆圧 0.5, 傾き π/4, 方位 π, 時刻 1000)、(13, 55, 1, 0, −π/2, 1008.4)、(−2.05, 60, 値なし) → `010103f601f0080e23ab0264808080ff00c080ff000008005a5478dc` = `AQED9gHwCA4jqwJkgICA_wDAgP8AAAgAWlR43A`
  - サンプルなしの 2 点 (0, 0)、(100, 0) → `0100020000d00f00035751ee` = `AQACAADQDwADV1Hu`
  - 1 つ目の例の 3 点に回転 π/2、−π/4、値なしを足す → 旗が `03` になり、時刻の後ろに `40 e0 00` が付く → `010303f601f0080e23ab0264808080ff00c080ff00000800` + `40e000` + CRC = `AQMD9gHwCA4jqwJkgICA_wDAgP8AAAgAQOAAtSbNJQ`
- 2.1 以上の教材は 1 つのファイルで完結します。まとまりも筆跡のデータもファイルの中にあり、外のファイルを参照しません。

### 消しゴム (部分消去)

- 線の中心線のうち、消しゴムの中心から「半径 + 線幅 / 2」以内の部分を消します。点の番号ではなく線分の上で切ります。切れ目の点は線分の上で補間し、筆圧・傾き・時刻は直線で、方位と回転は短い向きの円弧で補間します (2 点だけの線 0→100 を中央で半径 4・幅 2 で消すと、0→45 と 55→100 が残る)。
- 残った連続した部分ごとに、新しい ID の線を作ります。元の線は消えます。新しい線の筆跡のデータは、その部分の点 (切れ目の点を含む) で作り直し、時刻はその部分の最初の点からの経過にします。置き場所は元と同じ相手のまま、最初の点が動いた分だけ `dx`,`dy` (`formula`・`figure` は `rx`,`ry`) を足します。
- 消した結果に点が 1 つも残らない部分は捨てます。
- 線は消去の履歴 (元の線・範囲) を持ちません。複製しても系譜は無く、ただの新しい線です。
- 図形 (長方形・円・線など) の線を部分消去したときも、残った部分ごとに新しい ID の `line`・`arrow`・`arc` を作り、元の図形と置き換えます。塗りか文字のある図形は、元の図形を `strokeOpacity: 0` で残し、残った線と 1 つのグループにします。新しい形は使わないので、ほかの実装はただの図形として扱えます。
- 同時の消去は合わせ直しません。書いたものを失わない側に倒します:
  - 二人が同じ線を別々に部分消去すると、両方の結果の線が残ります (片方の消した所が、もう片方の残した線で見えることがあります)。
  - 線を丸ごと消すのと、同じ線の部分消去が同時に起きると、部分消去の結果が残ります。
  - どちらも、合流で元の線を消した端末に「同時に消した線の一部が残っています」と知らせます。

## 共有

- 共有中は同じ epoch 内で版を変えません。新しい版を要する変更は `VERSION_UPGRADE_REQUIRED` で断り、書き込み前に形式の更新を案内します。
- 2.2 の共有開始と移行には `GET /contract` の `sigmaDocVersions` に 2.2 が必要です。PC の共有の詳細で更新を選ぶと、入力を一時停止して送信待ちの編集を確定し、2.0 または 2.1 から 2.2 へ直接移します。移行先は `POST /documents/{id}/upgrade` です。2.0 からは 2.1 への移行と同じ形式で、2.2 の本文の `state` と `chunks` を送ります。2.1 からは `{protocol:1, operationId, fromRevision, epoch, version:"2.2"}` だけを送り、サーバーが本文と筆跡を写します。どちらも文書 ID と内容を保ち、epoch を 1 つ進めます。応答が失われた場合は同じ要求を再送します。新しい状態を取り直し、旧 journal は保持します。ほかの PC は、前の epoch の記録を送らず、つながず、入力も受け取りません (`leaveEpoch`)。送れていない編集が無いと確かめられたときは、自分で新しい状態へ移ります (`followEpoch`)。残っているときと、確かめられないときは、前の記録のまま止まり、利用者がその編集をコピーに残してから新しい状態を開きます。PC では更新後に用紙を選びます。iPad では用紙を選んだときに確かめ、同じ順で移してから、その用紙を入れます。
- 手書きのまとまりは、本文と別の同期の単位にします。端末が書くのは本文とまとまりの中身だけです。サーバーが受け付けた更新から、本文の版と各まとまりの確定した版の組 (どのまとまりのどの状態か、線の数、中身の hash) を作って公開します。端末は一覧を書きません。
- 端末は、組に並ぶまとまりの状態がすべて揃ったときだけ、その組を教材として表示・保存・書き出しします。揃わない間は、直前に揃った組を使い続け、足りないまとまりを取り直します。到着の順は問いません。その間に利用者が直したときは、直したものがすぐ見えるように、届いているまとまりに重ねて表示します。
- 共有中の `text` の置き場所は、共有の文書の中では本文の段落の Yjs の相対位置で持ちます (数え方は SigmaDoc と同じ: 数式と改行を数えない)。組を作るとき、その組の本文の版で `offset` に直してから hash を取ります。段落を分けた・つないだ端末は、その操作で文字が移った線の相対位置を新しい段落に書き直します。相対位置が解けない (段落が消えた) 線は「置き場所の相手が無くなったとき」に従います。
- 取り消しは操作ごとに、本文とまとまりにまたがって戻します。他の人が足した線は残します。
- オフラインの未送信の編集は、本文とまとまりの組で残します。履歴・未送信・複製が参照している組の状態は消しません。
- 目安 (2026-12-22 の試作。32 点と筆圧などの線、筆跡のデータは 282 文字): 紙 1 枚 500 本の JSON 250 KB・値 6,001 個、100 枚で 25 MB・60 万値 (共有の文書 1 つの上限 16 MiB・50 万値を超えるので、まとまりに分けて同期する)。2,000 本のまとまりの共有の状態は 1.83 MB (更新の上限 2 MiB に近いので 1,000 本で区切る。1,000 本では約 0.9 MB の見込み)、1 本足す更新は 966 B。層の `inkLayer` は 1 つ 154 B・値 7 個で、100 層でも本文に約 15 KB しか足しません。4 点・サンプルなしの線では紙 1 枚 121 KB、100 枚 12 MB です。今の形 (点の配列) では 32 点の紙 1 枚が 1.38 MB・12.5 万値でした。

## 図形の道具と出力

- 一般の選択・移動・コピー・グループ・削除、AI の図形の操作、CLI の選択の操作は、図形と線をまとめて扱えます。図形とそれに固定した線を一緒に動かしても、線は二重に動きません (線は固定先と一緒に動くだけ)。コピーは、写した中の参照だけ張り直し、写さなかった固定先への線は、写した位置で紙に固定し直します。
- 図形を消しても、それに固定した線は巻き込まず、その時の位置で紙に固定し直します (CLI と AI では参照の切れた線として残す)。
- PDF (PageCanvas の出力) と公開ページ (`packages/viewer`) は、同じ層の順・非表示・テープの扱い・線だけの紙を描きます。

## Source Files

schema確認時は次の実装を正とします。

- `src/types/sigma-doc.ts`: 永続データのTypeScript型
- `src/lib/sigma-doc-schema.ts`: Zodによる読み込み検証
- `src/lib/page-layout.ts`: pageLayoutの既定値、正規化、ページメトリクス、ページ分割
- `src/lib/box-blocks.ts`: built-in box style、`BoxFrameSpec` の解決、CSS変数への変換
- `src/lib/print-renderer.ts`: 出力profileごとの本文とoverlayの表示可否
- `src/components/editor/overlay-canvas/types.ts`: overlaySnapshot、shape、table shapeの型
- `src/components/editor/overlay-canvas/store.ts`: overlaySnapshotとshapeの実行時検証

## Top Level

```ts
interface SigmaDocument {
  version: "2.0" | "2.1" | "2.2";
  docId: string;
  metadata: SigmaMetadata;
  content: SigmaBlock[];
  outputProfiles: Record<OutputProfileName, OutputProfile>;
  comments?: SigmaCommentThread[];
  pageLayout?: PageLayout;
  /** 2.1。手書き (「手書き (ink)」)。 */
  ink?: { chunks: InkChunk[] };
  updatedAt?: string;
}
```

各フィールドの役割は次の通りです。

| field | required | role |
| --- | --- | --- |
| `version` | yes | 保存形式。通常は `"2.0"`、区間・手書き・横罫・文字に追従する図形・段落の固定行を使うと `"2.1"`、用紙4種は `"2.2"` (「版の決め方」) |
| `docId` | yes | 文書ID。空文字不可 |
| `metadata` | yes | 文書メタデータ。現行では `title` のみ |
| `content` | yes | 本文ブロックの論理順 |
| `outputProfiles` | yes | 生徒用、教師用、解答冊子用の出力設定 |
| `comments` | no | コメントスレッド。anchorで本文・数式・ブロック・図形・図中数式へ紐付ける |
| `pageLayout` | no | 用紙、余白、段組み、ヘッダー/フッター、overlay |
| `updatedAt` | no | 保存更新時刻。schema上は文字列 |

`pageLayout` はoptionalですが、読み込み後は `normalizePageLayout` によって既定値つきの `PageLayout` として扱います。新規に保存するデータでは明示的に持たせるのが基本です。

最小構成の例です。

```json
{
  "version": "2.0",
  "docId": "doc_example",
  "metadata": {
    "title": "二次関数の確認"
  },
  "content": [
    {
      "type": "heading",
      "id": "heading_title",
      "level": 1,
      "children": [{ "type": "text", "text": "二次関数の確認" }]
    },
    {
      "type": "paragraph",
      "id": "paragraph_intro",
      "children": [
        { "type": "text", "text": "次の関数のグラフと交点を確認する。" }
      ]
    }
  ],
  "outputProfiles": {
    "student": { "showSolutions": false, "showHints": false, "includeAnswers": false },
    "teacher": { "showSolutions": true, "showHints": true, "includeAnswers": true },
    "answerBook": { "onlySolutions": true, "includeAnswers": true }
  }
}
```

## Metadata

```ts
interface SigmaMetadata {
  title: string;
  styleUnits?: {
    fontSize?: "pt";
  };
}
```

`metadata` は文書タイトルと、保存値の単位など文書全体に関わる軽量メタ情報だけを保持します。`styleUnits.fontSize` は現行では `"pt"` です。`grade`、`subject`、`assets` などは正規schemaのフィールドではありません。教材分類や検索タグが必要な場合は、SigmaDoc本体ではなくホストアプリ側の文書管理メタデータとして扱います。

## Output Profiles

```ts
type OutputProfileName = "student" | "teacher" | "answerBook";

interface OutputProfile {
  showSolutions?: boolean;
  showHints?: boolean;
  includeAnswers?: boolean;
  onlySolutions?: boolean;
  includeComments?: boolean;
}
```

`outputProfiles` は必ず `student`、`teacher`、`answerBook` の3キーを持ちます。各flagはoptionalで、印刷や出力時の表示制御に使います。

- `showSolutions`: `problem.solution` を表示する
- `showHints`: `problem.hints` を表示する
- `includeAnswers`: `problem.answer` を含める
- `onlySolutions`: 解答冊子のように解答・解説中心で出力する
- `includeComments`: 未解決コメントをPDF末尾のコメント一覧に含める

本文データ自体はprofileごとに分岐させません。profileは同じ `content` をどう出力するかの設定です。

## Comments

コメントは `SigmaDocument.comments` にスレッドとして保存します。対象が削除されてもスレッドは削除せず、UIと検証では「対象なし」として扱います。

```ts
interface SigmaCommentThread {
  id: string;
  anchor: SigmaCommentAnchor;
  messages: SigmaCommentMessage[];
  reactions?: SigmaCommentReaction[];
  resolved?: boolean;
  color?: string;
  createdAt: string;
  updatedAt?: string;
}

interface SigmaCommentMessage {
  id: string;
  authorName?: string;
  body: InlineNode[];
  reactions?: SigmaCommentReaction[];
  createdAt: string;
  updatedAt?: string;
}

interface SigmaCommentReaction {
  id: string;
  emoji: string;
  authorName?: string;
  createdAt: string;
}

type SigmaCommentAnchor =
  | { type: "textRange"; start: SigmaCommentTextPosition; end: SigmaCommentTextPosition; quote: string; mathInlineIds?: string[]; mathTex?: string[] }
  | { type: "inlineMath"; blockId: string; mathInlineId: string; quote?: string; tex?: string }
  | { type: "block"; blockId: string; quote?: string }
  | { type: "document"; quote?: string }
  | { type: "canvasRegion"; bounds: { x: number; y: number; w: number; h: number }; quote?: string }
  | { type: "overlayShape"; shapeIds: string[]; quote?: string }
  | { type: "overlayMath"; shapeId?: string; mathInlineId?: string; quote?: string; tex?: string };
```

`document` は場所を指定しない文書全体へのコメントです。対象が存在しなくなることがないので、本文やキャンバスを編集しても孤立しません。

`canvasRegion` はホワイトボードの空領域へ付ける固定アンカーです。`bounds` はズーム・パンに依存しないキャンバス絶対座標（px）で、x/yは負値も許し、w/hは正の有限値に限ります。図形の生成・削除とは独立して保持します。ドラッグ中・保持中の選択矩形自体は文書に保存しません。

`overlayMath` は、図中のテキストラベル、グラフラベル、表セルなどに含まれる数式へコメントするためのアンカーです。`shapeId` や `mathInlineId` が取れる場合は保持しますが、外部由来データや復元不能な対象でも `quote` / `tex` だけでコメントを表示できます。

`reactions` は現在スレッド単位とメッセージ単位の両方を読めます。スレッド単位reactionは、UIでは先頭メッセージのreactionとして扱います。新規データではメッセージ単位reactionを優先します。

## Content Model

`content` は本文の論理順を表す1本の配列です。

```ts
type SigmaBlock = SectionNode | HeadingNode | ParagraphNode | ListNode | QuoteBlockNode | CodeBlockNode | DividerNode | ProblemNode | LayoutSectionNode | BoxBlockNode | PageSectionBlock; // PageSectionBlock は 2.1、最上位だけ (「区間」)
type RichBlock = HeadingNode | ParagraphNode | ListNode;
type ProblemAreaBlock = RichBlock | QuoteBlockNode | CodeBlockNode | DividerNode | LayoutSectionNode | BoxBlockNode;
type LayoutSectionChildBlock = SectionNode | HeadingNode | ParagraphNode | ListNode | QuoteBlockNode | CodeBlockNode | DividerNode | BoxBlockNode;
type BoxBlockChildBlock = LayoutSectionChildBlock | LayoutSectionNode;
type QuoteChildBlock = HeadingNode | ParagraphNode | ListNode | CodeBlockNode | DividerNode;
type ListItemContinuationNode = HeadingNode | ParagraphNode | DividerNode;
```

`RichBlock` に `quote` / `codeBlock` / `divider` が入っていないのは意図です。ヘッダー/フッター
(`PageRunningRegion`) はこの型で組まれていて、ページごとに複製・採寸される領域に入れ物や
中身の無いブロックを通すと、`children` を前提にした経路がそこでも分岐を持つことになります。
ヘッダーに罫線が要るなら図形で引きます。

通常の説明文、問題文、見出し、本文フロー内の箱、数式は `content` に入れます。画像、図形、グラフ、表、位置固定の注釈は本文ブロックではなく `pageLayout.overlay.overlaySnapshot.shapes[]` に入れます。

### Common Node Fields

```ts
interface BaseNode {
  type: string;
  id: string;
  pagination?: PaginationHints;
}

interface PaginationHints {
  break?: boolean;
}
```

すべての本文ブロックは `id` を持ちます。`id` は空文字不可で、同一文書内で重複させません。`getDocumentIssues` は本文ブロック、問題内のrich block、`mathInline` の重複IDを検出します。

`pagination` はページ分割の手動指定です。

- `break`: このブロックから次のページへ送る。段組み内では次の段へ送る

`break` は編集画面と印刷/PDFのページネーションに反映されます。

以前あった `keepTogether` / `keepWithNext` は廃止しました。これらを含む旧教材もそのまま読み込めますが、読み込み時に黙って取り除かれ (`break` だけが残り、空になった `pagination` は項目ごと消えます)、次の保存でファイルからも消えます。AI・WebMCP・ローカルMCPのツールに渡された場合も、拒否せずに無視します。

`break` は TeX の `\newpage` と同じく、本文の流れの中の一点です。トップレベルのブロックだけでなく、入れ物の内側のブロックでも効き、その位置で入れ物を分割して次のページへ続けます。段組みのページでは改ページではなく改段になります。

- 問題エリア(`problem.lead` / `prompt` / `hints` / `solution`)・引用(`quote.blocks`)・箱(`boxBlock.blocks`)・1段組の `layoutSection.children` 内のブロック: そのブロックの前で分割します。箱や引用の縁は切れ目で開きます
- 独立した複数段の `layoutSection.children`: 列の所属は `layout.columnStartIds` が決めます。列の内側の `break` は無視します (箱内の複数段の既存の `break` は改段として扱います)
- 入れ物の**先頭**ブロックに付けた `break` は「その入れ物の前で改ページ」として扱います。編集で入れる区切りは、引用・箱・1段組の段組みの先頭では最初から入れ物に付けます (問題のエリアの先頭は「そのエリアの前」なので持ち上げません)
- ページや段の頭に既にいる (前から溢れて送られてきた・文書の先頭にある) ブロックの `break` は何もしません (空のページを作りません)。区切りの後ろに空の行を挟んで続けた `break` は、空の行が 1 行を占めるので空のページ (段) を作ります
- リストの項目の間には置けません (リスト全体の前・後ろには置けます)

編集での扱い:

- 入れる: 右クリックメニューの「改ページを挿入」、`/newpage` (`/改ページ`)、⌘/Ctrl+Enter、コマンドパレットの「改ページ・改段を挿入」。どれもキャレットの位置に入れ、キャレットより後ろの内容とキャレットが次のページへ移ります (空行で入れるとその行ごと移ります)。区切りの直後 (空のページ・段の上) でも続けて入れられ、Word と同じく入れた分だけ空のページ (段) ができます。既に区切りがある位置では、空の段落を 1 つ挟んでその前で区切ります。区切りの前に本文も区切りも無い位置 (文書の先頭) だけは入れません
- 越える: 区切りの直後で Backspace、直前で Delete を押すと、区切りを消さずにキャレットだけが向こう側へ移ります。ブロックの結合・リストや引用の持ち上げはしません
- 消す: 印の「× 解除」ボタンか、右クリックメニューの「改ページを解除」。メニューは右クリックしたブロック自身・それを囲む入れ物・すぐ後ろの区切りだけを解除できます
- 区切りを持つブロックを含む範囲を削除・貼り付けで置き換えても、区切りは残ります

判定 (置ける場所・持ち上げ・隣接) は `features/text-editing/application/manual-break-rules.ts` にあります。

#### 自動の改ページ (Word と同じ最小送り)

手動指定の無い改ページは、ブロックの種類を問わず**溢れた行だけ**を次のページ (段組みでは次の段、最後の段なら次のページ) へ送ります。問題・枠付き問題文・全幅エリア・引用・箱・リスト・コードのどれも、収まらないという理由でブロックごと送ることはしません。入れ子の深さに関係なく、行と行の間で分割して、続きを次のページの先頭から描きます。

- 分割の単位は 1 行です。行内の数式・囲み文字・問題番号のように、その行に重なって描かれるものは行と一緒に動きます。空段落やコードの空行も 1 行です。区切り線など分割できない要素はそのまま送ります
- 孤立行の制御はしません。問題番号・箱のタイトル・見出しも普通の 1 行で、ページの最下行に 1 行だけ残ることがあります
- 見える縁を持つ入れ物 (箱の枠・コードの背景・問題文の枠) は、開き側の縁を最初の行と、閉じ側の縁を最後の行と同じページに置きます。切れ目の縁は開きます (1 ページ目は下辺なし、次のページは上辺なし)
- `areaLayout.*.minHeightMm` の空白 (書き込み欄) も分割し、収まらない分を次のページの先頭から続けます
- ページより背の高い 1 行は、ページの頭に置いてはみ出させます (内容を消したり縮めたりしません)
- 段落間の余白は、自動で送った先のページ頭では詰めます
- 段組みのページで全幅のエリアが来たら、そのページの段組み部分 (解答欄の空白も含む) を左右の段の高さが揃うように詰め直し、その直下から全幅のエリアを始めます。全幅のエリアの後の段組みは、どの段も同じ高さから始めます

編集画面と印刷/PDF は同じページキャンバスを使うので、分割位置は常に一致します (PDF は確定した紙面を 1 ページずつ切り出すだけです)。

### Section

```ts
interface SectionNode extends BaseNode {
  type: "section";
  title: string;
  align?: "left" | "center" | "right" | "justify";
  lineHeight?: string; // 0.8〜3 の単位なし倍率
}
```

`section` は教材内の大きな区切りです。本文テキストは `title` に直接持ち、`children` は持ちません。問題番号や章タイトルなど、構造上の見出しとして使います。

### Heading

```ts
interface HeadingNode extends BaseNode {
  type: "heading";
  level: 1 | 2 | 3;
  children: InlineNode[];
  align?: "left" | "center" | "right" | "justify";
  lineHeight?: string; // 0.8〜3 の単位なし倍率
}
```

`heading` は本文フロー内の見出しです。`children` には通常テキストとインライン数式を混在できます。

### Paragraph

```ts
interface ParagraphNode extends BaseNode {
  type: "paragraph";
  children: InlineNode[];
  align?: "left" | "center" | "right" | "justify";
  lineHeight?: string; // 0.8〜3 の単位なし倍率
  fixedLine?: FixedLine; // 固定行 (下記)
}
```

`paragraph` は本文の標準ブロックです。説明文、設問文、補足、式変形の1行表示などは原則として `paragraph` に入れます。本文中の数式は `mathInline` を使います。

表示式のように中央配置したい場合も、本文フローに置くなら `paragraph.align: "center"` と単一の `mathInline` で表します。

```json
{
  "type": "paragraph",
  "id": "paragraph_formula",
  "align": "center",
  "children": [
    {
      "type": "mathInline",
      "id": "math_formula",
      "tex": "y = x^2 - 5x + 6",
      "display": "inline",
      "semanticRole": "equation"
    }
  ]
}
```

#### 固定行 (`fixedLine`)

行の位置を計算済みの紙面を、測って合わせる処理なしで計算どおりの位置に置くための指定です。1 つの段落が、行ごとに「どの文字から始まるか」と「基準線をどこに置くか」を持ちます。段落を行ごとに分けません。

```ts
interface FixedLine {
  length: number; // 固定したときの段落の中身の長さ
  lines: Array<{
    start: number;      // 行の最初の文字の位置。1 行目は 0、増えていき、length より小さい
    page: number;       // 0 始まりのページ
    column?: number;    // 0 始まりの段。1 段組では省く
    baselinePx: number; // その段の本文上端から行の基準線まで (CSS px、ズーム非依存、1/1024px に丸める)
  }>;
}
```

位置 (`start` と `length`) は、文字を 1 字 (コードポイント) で 1、数式を 1 つで 1 と数えます。本文に改行 (`\n`) を足さずに、行の始まりを位置で持ちます。

- **改行**: 固定している間は、2 行目以降の `start` の位置で改行して描きます (編集画面は装飾の改行、静的な紙面と PDF は同じ位置の `<br>`)。保存される本文は変わりません。1 行が段の幅に入りきらなければ、その行の中では普通に折り返し、次の固定行はその下ではなく指定の位置に置きます。
- **置き方**: 各行の基準線を、`page` ページ・`column` 段の本文上端から `baselinePx` を目安に置きます。実際の基準線は、印刷 (PDF) で文字が載る整数 px (ページを隙間なく積んだ座標) のうち最も近い位置で、編集画面も同じ位置に置きます。指定からのずれは 0.5px 以内です。位置はページ割りのエンジン (`features/rendering/core/pagination` の `placeFlow`) が決めます。中身 (背の高い数式など) は位置を押し下げず、収まるかも見ません。指定のページ・段を前の行がもう過ぎていたら、その行は普通の行として流します。背の高い数式で 2 つの行の描画がつながったときは、後の行は前の行と一緒に動きます。
- 固定行の後ろの、固定の無い行と段落は、直前の行の後ろへ自然な流れで続きます。
- 編集で固定が外れて流れた行が次の問題の固定行に届いたら、次の問題は中の並びを保ったまま、まとめて下へ送られます。ページからはみ出す行は次のページへ送ります。元の紙面どうしの重なりは直しません。
- 固定行の段落に固定した図形 (`anchor.type = "block"`、`line` なし) の `dy` は、段落の上端ではなく 1 行目の固定した基準線 (本文上端 + `baselinePx`、整数 px へ寄せる前の値) からの距離です。
- **編集で外れる**: 本文を直すと、同じ問題の中で最初に変わった位置から下の固定が外れ、普通に折り返します (`releaseEditedFixedLines`)。変わった段落では、変わった位置より前で終わる行の固定だけを残し、`length` を直した後の中身の長さに付け直します (行末に書き足しただけなら、その行も固定のまま)。段落の揃え・行間を変えたら、その段落の固定はすべて外れます。その後ろの段落の固定はすべて外れます。前の行とほかの問題の行は動きません。元に戻すと固定も戻ります。
- **読み込み**: 形が壊れた値 (1 行目が 0 でない、`start` が増えない・`length` 以上、数でない) は固定ごと落とし、普通の段落に戻します。`length` が今の中身の長さと合わない固定も落とします (`settleFixedLines`、`parseSigmaDocument` の中)。
- **同時編集**: 三者マージは項目ごとに合わさるので、片方が本文を直して固定を外し (または一部の行だけ残し)、もう片方が固定を保ったときは、直した側の固定が残ります。両方が本文を直したときや、固定を外さずに本文だけを変えた書き込みでは、合わさった本文の長さが `length` と合わなくなり、読み込み (保存の前の検査を含む) で固定が外れます。どの場合も、中身と合わない固定や、行の一部が中身からはみ出した形は残りません (`src/lib/sigma-doc-fixed-line.test.ts`)。同じ長さのまま文字だけを置き換えた書き込みでは固定は残り、同じ位置で改行します。
- 固定行がある教材は 2.1 以上で保存します (「版の決め方」)。`fixedLine` を持たない教材の版・表示・保存は変わりません。

変換の出力の例 (内容は架空):

```json
{
  "type": "paragraph",
  "id": "p_q1_body",
  "children": [
    { "type": "text", "text": "次の方程式を解け。ただし、" },
    { "type": "mathInline", "id": "m1", "tex": "x>0", "display": "inline" },
    { "type": "text", "text": " とする。解はすべて求めよ。" }
  ],
  "fixedLine": {
    "length": 28,
    "lines": [
      { "start": 0, "page": 0, "baselinePx": 118.5 },
      { "start": 15, "page": 0, "baselinePx": 145.75 }
    ]
  }
}
```

### List

```ts
type OrderedListMarkerStyle =
  | "decimal" | "paren"
  | "parenLowerAlpha" | "parenUpperAlpha"
  | "parenLowerRoman" | "parenUpperRoman"
  | "circled";

interface ListNode extends BaseNode {
  type: "list";
  listType: "bullet" | "ordered";
  start?: number;
  markerStyle?: OrderedListMarkerStyle;
  indentEm?: number;
  items: ListItemNode[];
}

interface ListItemNode {
  type: "listItem";
  id: string;
  children: InlineNode[];
  align?: TextAlign;
  continuations?: Array<ParagraphNode | HeadingNode>;
  nested?: ListNode[];
  nestedAfter?: number[];
}
```

`list` は箇条書きと番号付きリストの本文ブロックです。`items` は1件以上必要です。各 `listItem` は独立した `id` を持ち、コメント、選択、将来のアンカー対象として扱えます。

`children` は項目の先頭段落、`align` はその段落の文字揃えです。同じマーカーの下に続く本文は `continuations` に通常の段落または見出しとして保持するため、段落ごとに異なる文字揃えを指定できます。入れ子リストは `nested` に `ListNode[]` として保持します。

`nestedAfter` は続きの本文と入れ子リストの順番です。`nested[i]` は `continuations` の先頭から `nestedAfter[i]` 個の後に描きます (「次のいずれかにいる。」+ 箇条書き + 「ことを示せ。」のように、入れ子リストの後にも項目の字下げのまま本文を続けられます)。欄が無い・足りない入れ子リストは、すべての続きの後に描きます (この欄ができる前の並び)。範囲を超える値は続きの数に、前の入れ子より小さい値は前の入れ子と同じ位置に揃えて読み、0 以上の整数の配列でない値は読み込み時に欄ごと落ちます。保存では、すべての入れ子リストが続きの後にあるときは書きません (古い文書・古いアプリと同じ形)。読む側は `listItemBody`、書く側は `listItemBodyFields` (`features/document/model/blocks.ts`) を通します。この欄を知らないアプリが共有教材の項目を書き換えても、欄は残るか、落ちて続きが入れ子の前に戻るかのどちらかで、本文が消えたり重なったりはしません。

Tiptapの `bulletList` / `orderedList` / `listItem` は編集用の内部表現であり、保存時はこのSigmaDoc構造へ変換します。

`markerStyle` は `listType: "ordered"` の番号マーカーの見せ方だけを表します。未指定は `"decimal"`（`1.`）、`"paren"` は `(1)`、`"parenLowerAlpha"` / `"parenUpperAlpha"` は `(a)` / `(A)`、`"parenLowerRoman"` / `"parenUpperRoman"` は `(i)` / `(I)`、`"circled"` は `①` 形式です。Unicode の丸数字は `㊿` (50) までなので、`"circled"` の 51 以降は丸の無い数字 (`51`) で描きます (書式なしテキストへの書き出しも同じ)。未知の値は読み込み時に `"decimal"` へ落ちます。構造は通常の番号付きリストのままなので、`listType === "ordered"` を見ている処理はそのまま動きます。マーカーの描画は `apps/desktop/src/app/document-surface.css` の `@counter-style` 1箇所だけが出典で、編集画面・印刷・PDF・埋め込みビューアすべてがそこを読みます。`"bullet"` では無視されます。

`indentEm` はリストの字下げで、項目の文字が始まる位置をリストの左端からの字数 (em) で表します。マーカーはこの線の左にぶら下がります。0〜8 の 0.25 刻みで、未指定はマーカー形式ごとの既定（マーカーの左端が本文の左端に揃う幅。箇条書き 1、`1.` 1.25、`(1)`・`(a)` 1.75、`(A)`・`(i)` 2、`(I)` 2.25）です。入れ子のリストはそれぞれ親項目の文字の線から測った自分の値を持ちます。範囲外の値は読み込み時に未指定へ落ちます。

```json
{
  "type": "list",
  "id": "list_steps",
  "listType": "ordered",
  "start": 1,
  "items": [
    {
      "type": "listItem",
      "id": "li_substitute",
      "children": [
        { "type": "mathInline", "id": "math_substitute", "tex": "x=1", "display": "inline" },
        { "type": "text", "text": " を代入する。" }
      ],
      "nested": [
        {
          "type": "list",
          "id": "list_notes",
          "listType": "bullet",
          "items": [
            {
              "type": "listItem",
              "id": "li_note",
              "children": [{ "type": "text", "text": "途中式を残す。" }]
            }
          ]
        }
      ]
    }
  ]
}
```

### Quote

```ts
interface QuoteBlockNode extends BaseNode {
  type: "quote";
  blocks: QuoteChildBlock[]; // 1つ以上
}
```

`quote` は引用ブロックで、本文ブロックを一段引き込んで見せる入れ物です (HTML の `blockquote` と
同じ位置づけ)。中には見出し・段落・リスト・コード・区切り線を置けます。入れ子の引用と、段組・
囲み枠は入れていません — 引用の中でページ割りの単位をもう一段作る意味がないためです。

**縦棒はブロック 1 つに 1 本引きます。** 段落ごとに引くと、チャンク境界・改ページウィジェット・
段組の絶対配置が間に入った瞬間に繋ぎ目が割れます。

`blocks` は空にできません。空の入れ物は編集面のスキーマ (content 式が `+`) でも作れないので、
保存側でも同じ形を強制しています。

### Code Block

```ts
interface CodeBlockNode extends BaseNode {
  type: "codeBlock";
  children: InlineNode[];
  language?: string; // 未指定 = 自動判定
}
```

`codeBlock` は **改行を含む 1 つの** テキストブロックです。段落の連なりではないので、中の行間は
常に一定で、箱も 1 つです。改行は本文の他の場所と同じ規約で text run の中の `\n` として持ちます
(編集面では `hardBreak`)。

文字単位の書式は `children` の run が持つので、コードの中でもフォント・大きさ・色を変えられます。
明示指定した run の色は構文の色より優先されます。

`language` は色分けにだけ使う値で、highlight.js の登録名です
(`features/rendering/adapters/code-highlight.ts` の一覧)。**色そのものは保存しません** —
トークンは本文と言語から毎回引き直す派生値で、これにより編集中の ProseMirror・静的描画・
印刷/PDF・埋め込みビューアが同じ関数から同じ色を出します。読めない言語は自動判定へ落とします。

自動判定の候補は選べる一覧より狭くしてあります。全部を候補にすると外れるためで、実測では
`function add(a, b) { … }` が CSS と判定されました。詳細と閾値は同ファイルのコメントにあります。

編集面では Enter が改行、末尾の空行でもう一度 Enter を押すとブロックの外へ出ます (`Mod+Enter`
でも出られます)。

### Divider

```ts
interface DividerNode extends BaseNode {
  type: "divider";
}
```

`divider` は水平の区切り線で、中身を持たない唯一の本文ブロックです。`content` 直下・段組セクション
(`layoutSection`)・囲み枠 (`boxBlock`)・問題エリア・引用・**リスト項目の続き**
(`ListItemContinuationNode`) に置けます。ヘッダー/フッターには置けません
(上の `RichBlock` の注記を参照)。

`ListItemContinuationNode` は文章を持たない種別を含むので、項目の中身を読む側は
`listItemContinuationInlineNodes()` を通してください。`children` を直接触ると、区切り線を
1 つ足しただけでその経路が落ちます。

### Layout Section

```ts
interface LayoutSectionNode extends BaseNode {
  type: "layoutSection";
  layout: {
    columnCount: number;
    columnGapMm?: number;
  };
  children: LayoutSectionChildBlock[];
}
```

`layoutSection` は、本文の途中だけを段組みにするためのブロックです。`children` は段落・見出し・リストなどの本文ブロックを論理順で保持し、段ごとの配列には分けません。編集画面・印刷画面が `layout.columnCount` と `layout.columnGapMm` から段への流し込みを派生させます。

- `layout.columnCount` は `1..4` の整数です。UIでは通常2〜4段を作成します。
- `layout.columnGapMm` は段間です。未指定の場合は文書全体の `pageLayout.flow.columnGapMm` に揃えます。
- `layoutSection` はレイアウト目的の範囲指定であり、演習の意味を持つ `problem` の代替ではありません。

### Box Block

```ts
interface BoxBlockNode extends BaseNode {
  type: "boxBlock";
  styleId: string;
  title?: InlineNode[];
  subtitle?: InlineNode[]; // 2つ目のタイトル。titleSplit を持つ枠だけが描く
  blocks: BoxBlockChildBlock[];
  frame?: BoxFrameSpec;
}

type BoxBlockChildBlock = SectionNode | HeadingNode | ParagraphNode | ListNode | BoxBlockNode | LayoutSectionNode;
```

`boxBlock` は本文フロー内の箱です。`itembox`、`tcolorbox`、`doublebox`、`shadebox`、`leftbar`、`cornerbox` のような単純なTeX風の箱は、overlay shapeではなくこのノードに保存します。

- `styleId`: built-inまたはユーザー定義の箱スタイルID。現行built-inは `src/lib/box-blocks.ts` の `BUILTIN_BOX_STYLES` を正とします。
- `title`: 箱タイトル。通常の `InlineNode[]` なので本文と同じく `mathInline` を含められます。
- `blocks`: 箱の本文。`paragraph`、`heading`、`list`、入れ子 `boxBlock`、箱内 `layoutSection` を保持できます。
- `frame`: その箱を最低限再現するための描画スナップショット。`styleId` が見つからない場合やstyleが変わった場合でも、既存文書を表示できるようにします。

箱の描画は `BoxFrameSpec` からCSS変数と `data-box-*` 属性を作って行います。TeXやTikZを任意実行しません。
箱内の `layoutSection` はTeXで `itembox` 内へ `multicols` を置く構成に相当し、複数段内の `pagination.break: true` は改段として扱います。箱直下の子の `pagination.break: true` は、breakable な箱の中の `\newpage` と同じく、その子の前で箱を分割して次のページ (段組みのページでは次の段) へ続けます。

```ts
interface BoxFrameSpec {
  borderWidthPx?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  backgroundColor?: string;
  titleBackgroundColor?: string;
  titleColor?: string;
  titleAlign?: TextAlign;
  titleFontWeight?: "normal" | "bold";
  titleFontFamily?: string;
  titleFontSizePx?: number;
  titleLineHeight?: string;
  bodyColor?: string;
  bodyAlign?: TextAlign;
  bodyFontFamily?: string;
  bodyFontSizePx?: number;
  bodyLineHeight?: string;
  cornerStyle?: "sharp" | "round";
  radiusPx?: number;
  marginPx?: { left: number; right: number; top?: number; bottom?: number }; // 枠の外の空き。左右は段の端から (段より狭い枠)、上下は前後のブロックから (省略時10px)
  paddingPx?: BoxSpacingPx;
  decorations?: BoxDecorationSpec[];
  custom?: CustomFrame; // 自作の枠の絵。styleId が "custom" のときだけ描く (下記)
}

type BoxDecorationSpec =
  | { type: "cornerSquares"; sizePx: number; color: string }
  | { type: "doubleRule"; offsetPx: number; widthPx?: number; color?: string }
  | { type: "titleDoubleRule"; ruleWidthPx?: number; ruleColor?: string; guideColor?: string }
  | { type: "titleBand"; heightPx?: number; backgroundColor?: string; ruleWidthPx?: number; ruleColor?: string }
  | { type: "titleSplit"; subtitleShare?: number; gapPx?: number; order?: "subtitleFirst" | "titleFirst"; subtitleBackgroundColor?: string; subtitleColor?: string; subtitleAlign?: "l" | "c" | "r" }
  | { type: "titleTab"; heightPx?: number; radiusPx?: number; offsetXPx?: number; paddingPx?: BoxSpacingPx; backgroundColor?: string }
  | { type: "titlePlate"; borderColor?: string; radiusPx?: number; paddingPx?: BoxSpacingPx }
  | { type: "leftBar"; widthPx: number; color: string }
  | { type: "shadow"; offsetXPx: number; offsetYPx: number; blurPx?: number; spreadPx?: number; color: string }
  | { type: "horizontalRules"; widthPx?: number; color?: string }
  | { type: "notebookRules"; ... };
```

`notebookRules` はノート罫、左綴じ罫、リングなどのCSSで安全に再現できるパラメータを持ちます。詳細なフィールドは `src/types/sigma-doc.ts` を正とします。

箱にも、問題の枠と同じ**自作の枠** (`styleId: "custom"` + `frame.custom`、型は問題と共通の `CustomFrame`) を使えます。絵の作り方・正規形・9分割の描画・ページをまたぐときの扱いは問題の自作枠 (後述) と同じで、違いは次の点です。

- **絵が決めるもの**: 罫 (太さ = `borderPx`)・余白 (全辺 `paddingPx`)・角。`decorations`・地色・罫の色は使わず、中は透明です。タイトルは枠の内側の先頭行に入り、位置 (`titlePosition`)・文字色・太さ・フォントは箱の設定のままです。サブタイトル欄は持ちません。
- **古い版との互換**: 自作の枠へ替えても、それまでの `frame` の値 (罫・装飾) は残して `custom` を足します。自作の枠を知らない版で開くと、その値で元の箱として描かれます。組み込みのスタイルへ戻しても `custom` は残り、戻したときに絵が消えません (問題の枠と同じ)。
- **描画**: 編集面も紙面も箱を丸ごと描いてページ境界で切り抜くので、閉じた絵 (`--custom-frame-image-closed`) を使います。編集面はこれだけを `style` 属性に渡します (`boxFrameStyleAttribute`。`url(...)` は `isCustomFrameImageValue` の形だけを通す)。寸法は編集・印刷とも px です。
- **棚**: 問題と箱で1つです (`lib/frame-library.ts`)。棚の枠は `/` コマンドの候補にも出て、その枠の箱を直接挿せます。

タイトルに地色を敷く装飾は2種類あります。`titleBand` は枠幅いっぱいの帯で、`ruleWidthPx` を持たせると帯と本文のあいだに罫を引きます。`titleSplit` は帯を2欄に割り、`boxBlock.subtitle` (2つ目のタイトル) を描きます。欄の幅の比 (`subtitleShare`)・隙間・左右の順を自由に変えられます。`titleTab` は枠の左上へ差し込む見出しタブで、**枠の内側**に収めます (上へはみ出させると、ブロックを絶対配置で積む印刷経路が出っ張りを勘定できず、前のブロックへ重なるため)。

### Problem

```ts
interface ProblemNode extends BaseNode {
  type: "problem";
  tags: string[];
  lead: ProblemAreaBlock[];
  prompt: ProblemAreaBlock[];
  answer?: AnswerDefinition;
  solution: ProblemAreaBlock[];
  hints: ProblemAreaBlock[];
  areaLayout?: Partial<Record<"lead" | "prompt" | "solution" | "hints", ProblemAreaLayout>>;
  numbering?: ProblemNumbering;
  fontFamily?: string;
  frame?: ProblemFrame;
}

interface ProblemAreaLayout {
  minHeightMm?: number;
  paddingPx?: { top: number; right: number; bottom: number; left: number };
  marginTopPx?: number;
  marginBottomPx?: number;
  widthMm?: number;
  rightOverhangPx?: number;
  offsetXPx?: number;
  columnSpan?: "column" | "full";
  /** 導入文 (`lead`) だけが使う。導入文の行を出さない。 */
  hidden?: boolean;
}

interface ProblemNumbering {
  enabled?: boolean;
  fontSize?: number;
  value?: number;
  fontFamily?: string;
  fontWeight?: number;
  format?: "decimal" | "fullwidth";
  fullwidthSingleDigit?: boolean;
  widthPx?: number;
  heightPx?: number;
  gapPx?: number;
  borderWidthPx?: number;
  borderRadiusPx?: number;
  borderStyle?: "solid" | "double" | "none";
  outlineWidthPx?: number;
  outlineOffsetPx?: number;
  textAlign?: "center" | "start";
  textOffsetXPx?: number;
  textOffsetYPx?: number;
  offsetXPx?: number;
  offsetYPx?: number;
}

interface ProblemFrame {
  enabled?: boolean;
  /** `fancybox`(標準) / `doublebox` / `cornerbox`(角付き) / `custom`。`custom` は `custom` に絵があるときだけ有効で、無ければ標準に戻る。 */
  styleId?: string;
  custom?: CustomFrame;
  borderWidthPx?: number;
  borderRadiusPx?: number;
}

/** ユーザーが自分で描いた枠。SVG 1枚を9分割 (CSS `border-image`) して使う。問題と箱で共通 (旧名 `ProblemCustomFrame` は別名)。 */
interface CustomFrame {
  svg: string;        // viewBox 付きSVG。`normalizeFrameSvg` を通した正規形 (下記)
  width: number;      // viewBox の幅・高さ (SVG単位)
  height: number;
  slice: number;      // 四隅1枚の大きさ (SVG単位)。2 * slice < min(width, height)
  borderPx: number;   // 隅1枚を描く太さ (CSS px、4〜48)
  paddingPx: number;  // 枠と文章のあいだ (CSS px、4〜48)
  tikz?: { source: string; environment: TikzEnvironment }; // 再編集用。描画には使わない
}
```

`problem` は演習としての意味を持つブロックです。単なる本文の囲みやレイアウト目的では使いません。

- `lead`: 問題番号の右隣から始まる導入文。`heading`、`paragraph`、`list`、`layoutSection`、`boxBlock`
- `prompt`: 問題文。`heading`、`paragraph`、`list`、`layoutSection`、`boxBlock`
- `answer`: 採点や解答表示用の短い正答
- `hints`: コメント。`heading`、`paragraph`、`list`、`layoutSection`、`boxBlock`
- `solution`: 解答。`heading`、`paragraph`、`list`、`layoutSection`、`boxBlock`
- `areaLayout`: 導入文・問題文・コメント・解答エリアの表示用レイアウト
- `fontFamily`: 問題の文字の書体 (CSS の font-family)。導入文・問題文・コメント・解答のうち、書体を指定していない文字と番号に効きます。文字に付けた書体と `numbering.fontFamily` がこれより優先し、未指定なら教材の既定の書体です。紙面・プレビュー・PDF・ビューアは `getProblemFontStyle` が置く `--problem-font-family` を共通に使い、ツールバーの書体表示と打ち始めの書体も、問題の中ではこれを既定として扱います
- `numbering`: 問題番号の表示設定。未指定または `enabled: true` は本文順の連番を表示し、`enabled: false` はその問題を採番対象から外す。`fontSize` は番号表示の文字サイズ(pt)、`value` は任意の指定番号。`format: "fullwidth"` と `fullwidthSingleDigit: true` を併用すると、1～9は全角、10以降は半角になる。旧版でも問題を開けるように従来の `format` を使い、試作版の値 `fullwidthSingleDigit` は読み込み時にこの形へ変換する。 `textAlign: "start"` の場合、`textOffsetXPx` は枠の内側左端からの距離になる
- `frame`: 問題文側の枠線設定。`enabled: true` のときだけ問題文に枠線を表示する。`styleId` は問題枠styleの識別子として使える

`lead`、`solution`、`hint` は独立したtop-level blockではありません。必ず対象の `problem` の内側に置きます。

編集画面と印刷では、`problem` は `lead`、`prompt`、`hints`、`solution` を本文中の連続したエリアとして展開します。エディタ上ではエリア境界を示す紙面外のサイド注とガイド線を表示しますが、このガイドと自動の「問題」「コメント」「解答」ラベルは本文データやPDFには出力しません。紙面に見出しを出したい場合は、ユーザーが各エリア内の本文として書きます。導入文エリアはふだん常に編集可能で、使わない場合は空欄のままにします。問題設定で導入文の行をオフにする (`areaLayout.lead.hidden: true`) と、導入文の文字を削除して行ごと畳み、番号は問題文の先頭に付きます。文字・数式・図などが残っているあいだは、設定があっても畳みません。空のコメント、解答エリアは編集画面でも既定では表示せず、追加操作で表示します。問題番号はラベルではなく、表示対象の問題に対して本文順で `1`、`2` のように導出し、番号の右隣に導入文を置きます。番号は未指定なら直前の表示番号 + 1、`numbering.value` があればその番号を使い、後続の自動番号は指定番号 + 1 から続けます。`frame.enabled` が `true` の場合のみ、問題文に枠線を表示し、導入文、コメント、解答には枠線を表示しません。

問題文の枠線は、標準・二重・角付きに加えて、ユーザーが自分で描いた枠 (`styleId: "custom"`) を選べます。絵の作り方は SVG の貼り付け / ファイル読み込み、TikZ (SVGへ変換して保存)、AI (SVGを描かせる) の3つで、どれも最後は `custom.svg` の1枚に行き着きます。TikZ や HTML を任意実行・埋め込みしないのは箱 (`boxBlock`) と同じ方針です。

- **自作の枠の一覧**: 作った枠は `localStorage` の一覧 (`lib/frame-library.ts`、箱と共通) に溜まり、どの教材のどの問題・箱にも選べます。問題や箱は使った枠の**コピー**を自分のデータに持つので、ファイルは単独で開け、一覧の編集・削除は使用済みの問題・箱を変えません。
- **作る道具は問題と箱で共通**: 枠エディタ (`components/editor/CustomFrameEditor.tsx`)、見本 (`lib/frame-presets.ts`)、AIと描くチャット (`features/ai-edit` の `frame-chat*`。会話は「教材 × 対象 (問題 or 箱)」ごと、閉じても続き、終わると対象に合わせたお知らせが出る) を両方の設定ダイアログが使います。違うのは「できた絵をどのブロックへ載せるか」だけです。
- **正規形**: `svg` は `normalizeFrameSvg` (`features/document/custom-frame.ts`) を通した文字列だけを保存します。単一の `<svg>` 要素で、名前空間・`width`/`height`・`viewBox` を持ち、`<script>`・`<foreignObject>`・イベント属性・`#` 以外の `href`・外部 `url()` を含みません。正規形でない値は読み込みスキーマが拒否します。AIツールの `frame.custom` は `normalizeProblemFrameInput` が正規化して保存します。
- **描画**: 四隅は形を保ち、四辺は問題の大きさに合わせて必ず引き伸ばされるので、絵は四隅 `slice × slice` の中に飾りを収め、辺は端から端までの単純な線にします。寸法と画像はインラインのカスタムプロパティ (`--custom-frame-*`) で渡し、編集画面は px、印刷経路は mm で同じ絵を同じ物理サイズに描きます (`lib/custom-frame.ts` の `getCustomFrameStyle`)。
- **段・ページをまたぐ枠**: 断片ごとに別の要素が描かれ、枠が閉じるのは問題全体の最初と最後の辺だけです。開いた辺側は、絵の上下の帯を `viewBox` で切り落とした画像 (`cropCustomFrameSvg`) を使い、側辺が途切れず続きます。
- **描画側の防御**: 保存値は信頼せず、描画時に `resolveCustomFrameMetrics` が範囲外・非数の値を既定値へ置き換えます (スタイル属性を文字列連結で書き出す経路があるため)。


`areaLayout.*.minHeightMm` は、そのエリアの最小高さです。内容が増えた場合は内容の高さが優先され、手動で広げた高さは最小高さとして保持されます。

`paddingPx` は上下左右の内側余白 (0〜256 CSS px)、`marginTopPx` / `marginBottomPx` は領域の前後の間隔 (0〜400 CSS px) です。明示した余白に編集用のヒット領域の余白を加算しません。`widthMm` は領域の幅で、配置先の段幅を上限とします。`rightOverhangPx` (0〜256 CSS px) を明示した場合は、その分だけ右端への張り出しを上限に加えます。原本に保存された行末の張り出しを保持するための寸法であり、文字サイズや段の開始位置は変えません。未指定の項目は従来の見た目を保ちます。いずれも同じPageCanvasの計測に入り、PDF専用の改ページ処理は追加しません。

番号の `fontFamily` / `fontWeight`、`format` (通常数字 / 全角数字)、`widthPx` / `heightPx`、`gapPx`、枠の線種・太さ・角丸、`offsetXPx` / `offsetYPx` は番号欄の表示設定です。番号の値と採番規則は変えません。寸法はCSS pxで、未指定なら従来の番号欄を使います。`frame.borderWidthPx` (0〜24) と `borderRadiusPx` (0〜128) は問題枠の太さ・角丸を指定します。

これらの追加属性を扱う配布版を公開する前に、MISS R21に従い共有サーバーの文書スキーマを同じコミットへ同期・配備します。

導入文の行は、番号の箱が行より高いとき (番号を大きくしたとき) は箱の縦の中央に置きます。下げるのは表示上の移動 (translate) だけで、エリアの高さとページ割りは変わりません。

`areaLayout.lead.hidden` は導入文の行を出さない設定です。未指定または `false` は従来どおり導入文を常に描きます。`true` でも、導入文に空の段落以外のブロックがあるあいだは描きます (問題設定でオフにすると導入文を空にするので、AI編集などで後から書かれた場合の備えです)。

`areaLayout.*.columnSpan` は、文書全体が段組みのときのエリア幅です。未指定または `"column"` は通常の段内配置、`"full"` は本文幅いっぱいの全幅配置です。

問題エリア内の一部だけを段組みにする場合は、対象ブロックを各エリア内の `layoutSection` にまとめます。段組みは `layoutSection.layout.columnCount` と `layoutSection.layout.columnGapMm` から派生し、問題エリア全体の `areaLayout` には段数を保存しません。

問題エリア内の枠は `boxBlock` として保持し、本文フロー上の枠ID、リッチテキストのタイトル、枠内ブロック、`BoxFrameSpec` をトップレベルの枠と同じ構造で保存します。

```ts
interface AnswerDefinition {
  type: "math" | "text";
  expected: string;
}
```

## Inline Nodes

```ts
type InlineNode = TextInlineNode | MathInlineNode;
```

### Text

```ts
interface TextInlineNode {
  type: "text";
  text: string;
  marks?: ("bold" | "italic" | "underline" | "boxed")[];
  color?: string;
  fontFamily?: string;
  fontSize?: number;
  letterSpacingPx?: number;
  fontKerning?: "auto" | "normal" | "none";
  baselineShiftPx?: number;
  boxedPaddingY?: number;
  boxedVariant?: "frame" | "oval" | "shade";
  boxedTone?: "gray" | "blue" | "green" | "red" | "yellow";
  boxedRoundness?: number;
}
```

通常の文字列です。`fontSize` はpt単位の正の数だけを受け付けます。`letterSpacingPx` は文字ごとの追加送りをCSS px単位で保持する有限数で、負値と0も指定できます。未指定では通常のフォントの文字送りを使います。`fontKerning` は文字ペアの自動字詰めを制御します（`auto`・`normal`・`none`）。未指定ではブラウザーの通常動作を維持します。`baselineShiftPx` は基線の移動量をCSS px単位で保持する有限数で、正値で上、負値で下へ移動します。字体・文字サイズは変更せず、編集とヘッダー・フッターでも保持します。色やフォントは必要な場合だけ保存します。`boxed` は文字の囲みを表し、`boxedPaddingY` で上下余白を調整します。`boxedVariant` は囲みの形、`boxedTone` は囲みの色調です。

囲みの角は尖っていて、丸めるのは `boxedVariant: "oval"` (角丸) と `"shade"` だけです。`boxedRoundness` は角丸の丸め具合で、既定の丸み (0.9em) に対する割合を0〜100 (%) で持ちます。省略時は100 (既定の丸み) で、角丸以外の囲みは読みません。描画時に100へ丸めるので、schemaは0以上だけを確かめます。この属性を知らない古い版は読み込み時に捨てて、既定の丸みで描きます。

### Math Inline

```ts
interface MathInlineNode {
  type: "mathInline";
  id: string;
  tex: string;
  display: "inline";
  marks?: ("boxed")[];
  boxedPaddingY?: number;
  boxedVariant?: "frame" | "oval" | "shade";
  boxedTone?: "gray" | "blue" | "green" | "red" | "yellow";
  boxedRoundness?: number;
  semanticRole?: "expression" | "equation" | "variable";
  altText?: string;
}
```

本文フロー中の数式は必ず `mathInline` です。`display` は現行schemaでは `"inline"` 固定です。大きな式を本文中で中央表示したい場合も、`paragraph.align: "center"` と `mathInline` を使います。

`tex` はMathLive/KaTeXで扱うTeX断片です。`getDocumentIssues` とAI編集の検証では `mathlive` の `validateLatex` を使って未許可コマンドや構文エラーを検出します。

数式そのものを囲む場合は、`mathInline` に `marks: ["boxed"]` を付けます。囲みの形・色調・角丸の丸め具合は `boxedVariant` / `boxedTone` / `boxedRoundness` で調整できます。太字・斜体・下線などの文字装飾は数式には保存せず、必要な見た目はTeXか専用の数式表示設定として扱います。

現行schemaには `mathBox` という本文ブロックも専用shapeもありません。通常の教材本文は `mathInline` に置きます。軸名、点ラベル、注釈、曲線の式ラベルなど、紙面上で動かせる必要があるグラフ文字は `graph2dShape` のSVG内部に描かず、グラフにshape anchorされた `text` shape として置きます。

## Page Layout

`pageLayout` は用紙、余白、段組み、ヘッダー/フッター、オーバーレイを保持します。

```ts
type PageSizePreset = "A4" | "A3" | "B5" | "B4" | "custom" | "whiteboard";
type PageOrientation = "portrait" | "landscape";

interface PageLayout {
  preset: PageSizePreset;
  orientation: PageOrientation;
  pageSize: { widthMm: number; heightMm: number };
  marginsMm: { top: number; right: number; bottom: number; left: number };
  flow: {
    type: "columns";
    columnCount: number;
    columnGapMm: number;
    columnRule?: { style: "none" | "solid" | "dashed" | "dotted" | "double"; widthPx: number; color: string };
    pageColumnRules?: { page: number; rule: ColumnRule }[];
  };
  header?: PageRunningRegion;
  footer?: PageRunningRegion;
  overlay?: PageOverlay;
  pageNumberStart?: number;
}
```

`normalizePageLayout` の既定値は次の通りです。

`flow.columnRule` は全ページ共通の段間の線です。`flow.pageColumnRules` は1始まりのページ番号ごとの上書きで、指定のないページは共通設定を使います。`style: "none"` でそのページの線を消せます。ページ上の右クリックはそのページだけを変え、ページ設定の線の変更は上書きを解除して全ページに適用します。

| field | default |
| --- | --- |
| `preset` | `"A4"` |
| `orientation` | `"portrait"` |
| `pageSize` | A4縦 `210mm x 297mm` |
| `marginsMm` | top/bottom `18mm`, left/right `17mm` |
| `flow.type` | `"columns"` |
| `flow.columnCount` | `1` |
| `flow.columnGapMm` | `8` |
| `header.enabled` | `false` |
| `footer.enabled` | `false` |
| `pageNumberStart` | `1` (持たない) |

標準プリセットは次のJIS系サイズです。

| preset | portrait size |
| --- | --- |
| `A4` | `210mm x 297mm` |
| `A3` | `297mm x 420mm` |
| `B5` | `182mm x 257mm` |
| `B4` | `257mm x 364mm` |

`landscape` は幅と高さを入れ替えた向きとして扱います。`custom` と `whiteboard` では、正の `pageSize.widthMm` / `pageSize.heightMm` を保存値として使います。`A4` などのpresetでは `pageSize` に別値が入っていても、presetとorientationから正規化されます。

`whiteboard` は無限キャンバス（ホワイトボード）用のプリセットです。編集領域の大きさには `pageSize` を使わず、互換性のため正の値を保持します。本文 `content` は必ず空配列とし、通常図形、表、グラフなどの全要素を `pageLayout.overlay` の絶対座標に配置します。本文・ページ anchor は持たず、グラフ所有ラベルなどの shape-to-shape anchor だけを許可します。正規化時は入力値に関わらず余白をすべて0、段数を1、段間を0にし、ヘッダーとフッターを未設定にします。印刷・PDF書き出し時は保存データを変更せず、可視オブジェクトの外接矩形に余白を加えた1枚のカスタム用紙へ変換します。

### Margins And Flow

余白は `marginsMm` にmmで保存します。UI上の「左7割だけ書ける」などの比率プリセットは、保存時には左右余白mmへ変換します。

`pageLayout.flow` の段組みは文書全体に適用します。本文の一部だけを段組みにする場合は、対象段落を `layoutSection` に入れます。

- `flow.type` は正規化後 `"columns"` 固定
- `flow.columnCount` は `1..4` の整数
- `flow.columnGapMm` は0以上
- 本文幅、本文高さ、段幅、段間pxは `getPageMetrics` から派生
- 段ごとの本文配列やページごとの本文配列は保存しない

## Running Regions

ヘッダーとフッターは本文ブロックではなく、ページ装飾として `pageLayout.header` / `pageLayout.footer` に保存します。

```ts
interface PageRunningRegion {
  enabled: boolean;
  heightMm: number;
  offsetMm: number;
  showOnFirstPage: boolean;
  showOnLaterPages?: boolean;
  hiddenPages?: number[];
  shownPages?: number[];
  pageContents?: { page: number; blocks: RichBlock[] }[];
  blocks: RichBlock[];
  overlay?: PageOverlay;
}
```

各フィールドの意味は次の通りです。

| field | role |
| --- | --- |
| `enabled` | 出力時に表示するか |
| `heightMm` | ヘッダー/フッター領域の高さ。0以上 (0は帯が場所を取らない。中身ははみ出して描く) |
| `offsetMm` | 用紙端から領域までの距離 |
| `showOnFirstPage` | 1ページ目に表示するか |
| `showOnLaterPages` | 2ページ目以降を既定で表示するか。省略は表示する。`false` で「先頭ページのみ」(全ページぶんの印は持たず、ページが増えてもあとのページへ効く) |
| `hiddenPages` | 2ページ目以降を既定で表示する (`showOnLaterPages` が省略または `true`) とき、表示しないページ番号 (2以上・昇順・重複なし)。空なら持たない |
| `shownPages` | 2ページ目以降を既定で表示しない (`showOnLaterPages: false`) とき、表示するページ番号 |
| `pageContents` | ページ専用の文字。`page` (1始まり) のページだけ、`blocks` の代わりにこの文字を出す。同じ番号は1つだけ。図形・画像 (`overlay`) はページごとには変えず共通 |
| `blocks` | 繰り返し表示する本文 (ページ専用の文字を持たないページに出す共通の文字)。`heading` / `paragraph` / `list` |
| `overlay` | running region内で繰り返す図形、画像、自由配置テキスト |

ページ番号 (`hiddenPages` / `shownPages` / `pageContents` の `page`) は組版の結果で決まるページの位置の番号です。本文が増減してページが送られると、例外やページ専用の文字も同じ番号のページへ移ります (ブロックには結び付けません)。1ページ目はいつも `showOnFirstPage` が決め、一覧に1が書かれていても `showOnFirstPage` へ寄せて読みます。使わない側の一覧は読み込み時に捨てます。

左/中央/右のスロットは正規データに持ちません。配置は `blocks[].align` と `overlay` で表します。

ページ番号やタイトルは通常のテキスト内トークンとして保存します。

- `{title}`: `metadata.title`
- `{page}`: 現在ページ番号 (`pageLayout.pageNumberStart` から数える)
- `{total}`: 総ページ数 (最後のページに出る番号と同じ)

`pageLayout.pageNumberStart` は `{page}` を数え始める番号で、0以上9999以下の整数です。省略は `1` で、既定のときは持たないので、番号を変えていない教材の保存内容は変わりません。範囲外・小数・数値でない値は読み込み時に既定へ戻します (教材は開けます)。表紙を0ページにしたいときは `0` にします。5ページ(組版上)で `0` なら、ページは0〜4と出て、最後のページの `{page}/{total}` は「4/4」です (`{total}` = ページ数 + 開始番号 − 1。`features/document/application/running-region-fields.ts` の `getRunningRegionPageNumbers`)。変わるのはこの2つの差し込みの値だけで、`showOnFirstPage` / `showOnLaterPages` / `hiddenPages` / `shownPages` / `pageContents` のページ番号、ページ移動、PDFのページ位置は組版上のページ(1始まり)のままです。ホワイトボードはヘッダー/フッターを持たないので、この値も持ちません。新しい教材へ引き継ぐ用紙設定にも含めません。

現行データでは `header.content.left` / `center` / `right` のようなスロット構造は持ちません。配置は `blocks[].align` と `overlay` で表します。

有効なrunning regionは `ensurePageLayout` / `expandMarginsForRunningRegions` によって本文余白を広げます。たとえば `header.enabled` がtrueで `offsetMm + heightMm` が現在の上余白より大きい場合、`marginsMm.top` はその値まで拡張されます。

編集画面は、余白と帯をこの規則より先に揃えて保存します。ページ設定で上余白を帯より狭くすると帯を余白の中へ縮め (`setPageMarginMm`)、帯を広げると余白を押し広げます (`setRunningRegionGeometryMm`)。帯の高さは利用者が決めた値を保ち、文字を足して中身が増えたときだけ伸ばします (`fitRunningRegionToEditedContent`)。

## Overlay

図形、画像、グラフ、表、自由配置テキストは `pageLayout.overlay` に保存します。

```ts
interface PageOverlay {
  overlaySnapshot?: OverlaySnapshot;
  updatedAt?: string;
}

interface OverlaySnapshot {
  version: 1;
  shapes: OverlayShape[];
  assets: Record<string, OverlayAsset>;
  extensions?: Record<string, JsonValue>;
}
```

`overlaySnapshot` がoverlayの唯一の正本です。表示・印刷・書き出し用のSVGは常にsnapshotから再生成し、直列化したSVG文字列を文書に保存することはありません。`overlaySnapshot` を持たないoverlayはimport・正規化時に丸ごと破棄します。

将来の追加情報は、ドットまたはハイフンを含む名前空間キー（例: `vendor.feature`）で `extensions` に保存します。値は有限数を含むJSON値だけです。shape・asset・propsに未定義フィールドを足して保持することはせず、読み込み時に正規フィールドだけへ再構築します。旧shape/assetの `meta` は `sigma.legacy.metadata` へ移行します。shape型そのものを変更する場合は `OverlaySnapshot.version` と明示的なmigrationを追加します。

ページのしおりは `extensions` の `sigma.bookmarks` に保存します。1行が1枚のページで、ページ番号は書きません。

```json
"sigma.bookmarks": {
  "<pageSectionのid>": { "blocks": ["<ブロックid>", "…"] },
  "<ブロックid>": { "blocks": ["<ブロックid>", "…"] },
  "<ブロックid>+2": { "blocks": ["<ブロックid>"], "after": 2 }
}
```

| 行のキー | 指すページ |
| --- | --- |
| `pageSection` のid | その区間の最初のページ。`blocks` は、区間が結合されて無くなったときの控え |
| ブロックのid | 本文が続くページ。`blocks` (そのページで始まるブロック。最大5つ) のいちばん多くがあるページ |
| ブロックのid + `+n` | どのブロックも始まらないページ。そのブロックが始まるページの `after` 枚後ろ |

- 指すページが無くなった行は、画面に出さずに残します。取り消しや他の端末の操作でページが戻ることがあるためです。文書の写しを作るときだけ落とします。
- 行が無くなったら、`sigma.bookmarks` のキーごと消します。行に `id` という欄は作りません（共有のモデルが、本文の要素の `id` として扱います）。
- 共有の教材では行ごとに合わさり、2人が別々のページに付けたしおりは両方残ります。例外は最初の1行で、しおりが1つも無い教材に2人が同時に付けると、片方だけが残ります。
- 読み書きは `apps/desktop/src/lib/page-bookmarks.ts` を通します。知らない `extensions` を保つ版なら、読み飛ばして保存し直しても消えません。`version` は変えません。

`pageLayout.overlay` はドキュメント全体で1つの連続したオーバーレイです。ページごとの `overlays` mapは正規schemaではありません。複数ページにまたがる場合も、`shapes[]` の `y` 座標が連続キャンバス上の位置を表します。

座標はCSS px相当の数値です。用紙サイズごとのpxは `mmToPx(mm) = mm * 96 / 25.4` で計算します。ページ間には `PAGE_GAP_PX = 36` の視覚ギャップがあります。

例としてA4縦では、おおよそ次の範囲になります。

| page | y range |
| --- | --- |
| 1 | `0..1123` |
| 2 | `1159..2282` |
| 3 | `2318..3441` |

用紙サイズや向きが変わる場合は、固定のA4値ではなく `getPageMetrics(layout).page.heightPx + PAGE_GAP_PX` を使ってページオフセットを求めます。

### Common Shape Fields

すべてのshapeは共通フィールドを持ちます。

```ts
interface OverlayBaseShape<Type extends string, Props> {
  id: string;
  type: Type;
  x: number;
  y: number;
  rotation?: number;
  parentId?: string;
  groupId?: string;
  stackLayer?: "foreground" | "background";
  locked?: boolean;
  hidden?: boolean;
  opacity?: number;
  anchor?: OverlayAnchor;
  props: Props;
}
```

| field | role |
| --- | --- |
| `id` | shape ID。空文字不可 |
| `type` | shape種別 |
| `x`, `y` | 連続キャンバス上のshape原点 |
| `rotation` | 回転角。省略可 |
| `parentId` | 親group shapeのID。省略可 |
| `groupId` | 入力専用のグループ目印。見つかった場合は `group` shape + `parentId` へ正規化されます。新規保存では使いません |
| `stackLayer` | `"background"` は本文背面、`"foreground"` は本文前面。省略時は前景扱い |
| `locked` | 編集ロック。省略可 |
| `hidden` | 非表示。省略可 |
| `opacity` | `0..1`。shape全体の透明度 |
| `anchor` | ページ固定または本文ブロック追従 |
| `props` | shape種別ごとのデータ |

`x`、`y`、`rotation` は有限の数値である必要があります。`opacity` は0以上1以下です。`parentId` は同じ `overlaySnapshot.shapes[]` 内にある `type: "group"` のshapeを指します。存在しない親、groupではない親、循環参照は読み込み時の正規化で解除されます。

グループの表示・出力では、`hidden`、`locked`、`opacity` が子孫shapeに継承されます。`group` shapeそのものは編集用の階層・boundsを表すだけで、印刷/SVGには描画されません。

### Anchors

```ts
type OverlayAnchor =
  | { type: "block"; blockId: string; dy: number; dx?: number; line?: OverlayLineAnchor }
  | { type: "shape"; shapeId: string; dx: number; dy: number; rx?: number; ry?: number }
  | { type: "page" };

interface OverlayLineAnchor {
  index: number;
  dy: number;
}
```

アンカーがないshape、または `{ "type": "page" }` のshapeはページ絶対座標で扱います。`x` と `y` がそのまま連続キャンバス上の位置です。

`block` アンカーのshapeは本文ブロックに追従します。

- `blockId`: 追従する本文ブロックID
- `dy`: ブロック上端からshape原点までの縦オフセット
- `dx`: ブロック左端からshape原点までの横オフセット
- `line`: ブロック内の表示行に追従するための補助情報。`index` は実測された行番号、`dy` は行上端からshape原点までの縦オフセット

表示時は、対応ブロックの測定位置があれば `x = block.left + dx`、`y = block.top + dy` に解決します。`line` があり、対応する表示行も測定できる場合は `y = line.top + line.dy` を優先します。`dx` と `line` は簡潔なtool入力を受けるためoptionalですが、編集時に補完されます。アンカー先ブロックが見つからない場合は保存済みの `x` / `y` にフォールバックします。

`blockId` が `problem.lead`、`problem.prompt`、`problem.hints`、`problem.solution` 内のrich blockを指す場合、そのshapeは該当する問題エリア所属として扱います。専用の `scope` / `owner` fieldは持ちません。例えば解答冊子では `solution` 内rich blockにanchorされたshapeを表示し、生徒版では `solution` や `hints` 内rich blockにanchorされたshapeを非表示にします。`shape` アンカーの子shapeは親shapeの所属と表示可否を継承します。`page` アンカーまたはanchorなしのshapeは文書共通です。

`shape` アンカーのshapeは別のoverlay shapeに追従します。

- `shapeId`: 追従する親shape ID
- `dx` / `dy`: 親shape基準点からshape原点までのオフセット
- `rx` / `ry`: 任意。親shape bounds内の基準点を通常 `0..1` の比率で表します。省略時は親shapeの `x` / `y` が基準点です

表示時は、親shapeが見つかれば `x = parent.x + dx`、`y = parent.y + dy` に解決します。`rx` / `ry` がある場合は `parent bounds` 上の比率位置を基準にするため、親shapeのリサイズにも追従できます。親shapeが見つからない場合は保存済みの `x` / `y` にフォールバックします。親shapeを削除した場合、shapeアンカーでぶら下がる子shapeも一緒に削除します。

本文上部に挿入・削除が起きても図形を問題文や説明文に追従させたい場合は、`block` アンカーを使います。ページ上の固定位置に置きたい背景や装飾は `page` アンカーまたはアンカー省略で表します。

## Overlay Assets

画像shapeは `OverlayAsset` を参照します。

```ts
interface OverlayAsset {
  id: string;
  type: "image";
  props: {
    w: number;
    h: number;
    name: string;
    isAnimated: false;
    mimeType: string | null;
    src: string;
    fileSize: number;
    storage?: OverlayStorageAssetRef;
  };
}

interface OverlayStorageAssetRef {
  kind: "remote-asset";
  storageKey: string;
  assetId: string;
}
```

`overlaySnapshot.assets` はasset IDをキーにした辞書です。`image` shapeの `props.assetId` はこの辞書内のassetを参照します。標準のデスクトップ教材では `src` にdata URLを保持できます。

具体的なbucket名、table名、署名URL、provider側metadataはSigmaDoc JSONに永続保存しません。

## Overlay Shape Reference

現行の `OverlayShape` の種類を示します。

| type | use |
| --- | --- |
| `group` | 複数shapeをまとめる編集用コンテナ |
| `geo` | 矩形、楕円、三角形、ひし形、正5〜12角形、block arrow |
| `arc` | 円弧、楕円弧、扇形 |
| `arrow` | 始点/終点を持つ矢印 |
| `line` | 折れ線、曲線、フリーハンド、ハイライト系 |
| `text` | 自由配置のリッチテキスト |
| `image` | 画像asset |
| `callout` | 吹き出し |
| `graph2dShape` | 2Dグラフ |
| `graph3dShape` | 立体 |
| `chartShape` | データグラフ |
| `chemicalStructureShape` | 化学構造式（読み取りと表示に対応。挿入は後続の変更で対応） |
| `tableShape` | 表、増減表 |

### Chemical Structure Shape

`props.w` と `props.h` は用紙上での表示寸法です。`props.spec` の
[`ChemicalStructureSpec`](../apps/desktop/src/features/document/model/chemical-structure.ts)
は版1で、原寸の左上を原点とし、右・下を正とする CSS px で位置を持ちます。
拡大縮小は外枠にだけ適用します。部品は図の中で一意な `key` を持ち、
図の外からは図の `id` と部品の `key` の組で指します。共有時に文書全体の実体と
扱われる `id` を部品には使いません。版1に欄を追加するときは省略可能にし、未知の欄も保存します。

### Group Shape

```ts
type OverlayGroupShape = OverlayBaseShape<"group", {
  w: number;
  h: number;
  name?: string;
}>;
```

`group` は複数shapeの編集単位です。子shapeは共通フィールドの `parentId` に親groupの `id` を持ちます。`props.w` と `props.h` は子孫の選択範囲から再計算されるboundsで、group自体の見た目を保存するための値ではありません。

正規化では次を行います。

- `groupId` を持つ複数shapeを、正規データの `group` shape と `parentId` へ正規化する
- 親の不存在、親子循環、group以外を親にした参照を解除する
- 子が1つ以下になったgroupを解除する
- group boundsを子shapeから再計算し、groupと子孫が連続するstack順へ並べる

### Geo Shape

```ts
type OverlayGeoShape = OverlayBaseShape<"geo", {
  w: number;
  h: number;
  geo: "rectangle" | "ellipse" | "triangle" | "diamond" | "pentagon" | "regularPolygon" | "blockArrow" | "pyramid" | "prism" | "sphere";
  polygonSides?: 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  baseSides?: 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  solidPoints?: { x: number; y: number }[];
  solidEdgeDash?: ("solid" | "dashed" | "dotted")[];
  solidEdgeSize?: ("xs" | "s" | "m" | "l" | "xl")[];
  apexX?: number;
  headLengthRatio?: number;
  shaftRatio?: number;
  radius?: number;
  fill: "none" | "solid";
  color: string;
  fillColor?: string;
  strokeOpacity?: number;
  fillOpacity?: number;
  labelColor: string;
  dash: "solid" | "dashed" | "dotted";
  size: "xs" | "s" | "m" | "l" | "xl";
  label?: string;
}>;
```

`size` は線の太さで、`xs`(極細)・`s`・`m`・`l`・`xl` がそれぞれ 0.75 / 1.25 / 2 / 3 / 5 px です。`w` と `h` は必須です。`fill` は `"none"` または `"solid"` です。`strokeOpacity` と `fillOpacity` は指定する場合 `0..1` です。`blockArrow` は太い矢印型の図形で、`headLengthRatio` と `shaftRatio` で頭部と軸の比率を調整できます。`radius` は角丸矩形用の半径です。

`pyramid`(角錐)・`prism`(角柱)・`sphere`(球)は立体図形で、教材の作図と同じく、見えない辺を破線にした針金細工として描きます。`pyramid` と `prism` は底面の辺の数 `baseSides`(3〜12)が必須です。面ではなく**頂点と辺**が正本です。

- 頂点と辺の並びは `geo` と `baseSides` だけで決まります。`pyramid` の頂点は底面の頂点(`0..n-1`)→ 頂点(`n`)、辺は底面の辺(`n`本)→ 頂点への辺(`n`本)です。`prism` の頂点は下底(`0..n-1`)→ 上底(`n..2n-1`)、辺は下底 → 上底 → 側面の辺(各`n`本)です。`sphere` の辺は 輪郭 → 赤道の手前 → 赤道の奥の3本です。
- `solidPoints` は頂点の位置(図形ローカル座標)です。**省略すると、`w` と `h` に合わせた既定の見え方**(斜め上から見下ろした正射影。奥の頂点につながる辺が隠れる)になります。頂点を動かした立体だけが持ちます。長さが立体の頂点数と合わない値は無視して既定の見え方に戻します。持つ場合、`w` と `h` は頂点の外接矩形にぴったり接します。
- `solidEdgeDash` は辺ごとの線種です。添字は辺の並びと同じで、指定のない辺や範囲外の添字は `dash` を使います。新しく挿入した立体は、見えない辺を `"dashed"` にした配列を持ちます。
- `solidEdgeSize` は辺ごとの線の太さです。添字と、指定のない辺・範囲外の添字が `size` を使う規則は `solidEdgeDash` と同じです。直線の辺も、球の輪郭・赤道の曲線も、1本ずつ太さを持てます。立体全体の `size` を変える操作は、辺ごとの太さを捨てて全部の辺をそろえます。
- `fill` が `"solid"` のとき、角錐・角柱は頂点の凸包、球は輪郭の楕円を塗ります。

### Arc Shape

```ts
type OverlayArcShape = OverlayBaseShape<"arc", {
  kind?: "arc" | "sector";
  r: number;
  rx?: number;
  ry?: number;
  startAngle: number;
  endAngle: number;
  arrowheadStart?: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  arrowheadEnd?: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  color: string;
  strokeOpacity?: number;
  dash: "solid" | "dashed" | "dotted";
  size: "xs" | "s" | "m" | "l" | "xl";
}>;
```

端点装飾は `arrow`(開いた矢印)・`triangle`(塗りつぶし三角)・`openArrow`(開き角の大きい矢印)・`thinArrow`(細い矢印)・`diamond`(ひし形)・`dot`(丸)・`bar`(バー)で、いずれも線幅に比例して拡大します。

`r` は正の数です。`rx` / `ry` がある場合は楕円弧として扱えます。`kind: "sector"` は扇形です。角度は数値で保存します。`arrowheadStart` / `arrowheadEnd` は開いた円弧の端点にだけ表示します。

### Arrow Shape

```ts
type OverlayArrowShape = OverlayBaseShape<"arrow", {
  start: { x: number; y: number };
  end: { x: number; y: number };
  arrowheadStart?: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  arrowheadEnd: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  fill: "none";
  color: string;
  strokeOpacity?: number;
  labelColor: string;
  dash: "solid" | "dashed" | "dotted";
  size: "xs" | "s" | "m" | "l" | "xl";
  label?: string;
}>;
```

`start` と `end` はshape原点から見たローカル座標です。`fill` は `"none"` 固定です。

### Line Shape

```ts
type OverlayLineShape = OverlayBaseShape<"line", {
  kind?: "polyline" | "curve" | "freehand";
  points: { x: number; y: number }[];
  closed: boolean;
  arrowheadStart?: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  arrowheadEnd?: "none" | "arrow" | "triangle" | "openArrow" | "thinArrow" | "diamond" | "dot" | "bar";
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  color: string;
  strokeOpacity?: number;
  labelColor?: string;
  dash: "solid" | "dashed" | "dotted";
  size: "xs" | "s" | "m" | "l" | "xl";
  label?: string;
}>;
```

`points` は1点以上が必須です。`kind` が省略された場合は通常の折れ線相当として扱います。`closed` がtrueの場合は終点から始点へ閉じたpathとして扱えます。塗りつぶしは閉じた線やハイライト系の表現に使います。

### Text Shape

```ts
type OverlayTextShape = OverlayBaseShape<"text", {
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  strokeColor?: string;
  strokeOpacity?: number;
  dash?: "solid" | "dashed" | "dotted";
  strokeWidth?: "xs" | "s" | "m" | "l" | "xl";
  w: number;
  h: number;
  blocks: OverlayTextBlock[];
  color: string;
  fontSize?: number;
  size: "xs" | "s" | "m" | "l" | "xl";
}>;
```

`text` shapeは自由配置の注釈用です。通常の説明文、問題文、解答、見出しをoverlay textに逃がさないでください。それらは本文の `heading` / `paragraph` / `problem` に保存します。
`fill` と枠線は省略時には透明です。枠線の `strokeColor` / `strokeWidth` は文字の `color` / `size` と独立し、折り返し幅・文字の実測高さを変えません。枠線は `dash` を指定すると表示し、`strokeOpacity: 0` で非表示にできます。
`w` は著者が決める幅で、テキストはこの幅で折り返します。図形をリサイズしても変わるのは `w` だけで、フォントサイズは変わりません。`w` が文字の幅にちょうど合っている箱 (iPad で作った箱) だけは、画面で文字を打つ・消す・大きさや書体を変えると、文字に合わせて `w` も変わります。見分ける印は保存せず、幅だけで判断します (`features/drawing/text-box-width.ts`)。`h` は折り返した内容の実測高さを保持する派生キャッシュで、直接編集しません。

```ts
type OverlayTextBlock = RichBlock; // 本文と同じ heading | paragraph | list
```

図中テキストの中身は本文のブロックそのものです (`heading` / `paragraph` / `list`)。文字・インライン数式・装飾は本文と同じ `InlineNode` で保持し、ブロックは本文と同じく `id` 必須です。Tiptapの `doc` / `content` / `attrs` / object形式の`marks` / `hardBreak` は編集時にadapterが生成する派生表現であり、overlay snapshotには保存しません。文字列内の改行は `TextInlineNode.text` の `\n` で保持します。

### Image Shape

```ts
type OverlayImageShape = OverlayBaseShape<"image", {
  assetId: string;
  w: number;
  h: number;
  tikz?: {
    source: string;
    environment: { packages: string; libraries: string; preamble: string };
  };
  crop?: {
    topLeft: { x: number; y: number };
    bottomRight: { x: number; y: number };
  };
}>;
```

`assetId` は `overlaySnapshot.assets` のキーを参照します。`crop` は元画像内の表示範囲を `0..1` の正規化座標で表します。省略時は画像assetの比率を保ったまま、shape枠を満たす中央cover cropとして表示します。

TikZ画像は `props.tikz` に元のコードと生成時の環境を保持します。`packages` は `\usepackage` の宣言、`libraries` はカンマ区切りのTikZライブラリ名、`preamble` は独自コマンド・環境などの宣言です。コードは最大100,000文字、環境の各欄は最大20,000文字です。`metadata.tikzEnvironment` は同じ環境型で、新規画像の既定値として教材ごとに保存します。既存画像の環境は個別に保持します。標準の矢印ライブラリ `arrows.meta` は生成時に常に読み込み、`Latex` や `Stealth` を環境設定なしで利用できます。保存されたコード・環境は書き換えません。

Electronの内蔵TikZJaxで生成したSVGはフォントを埋め込み、通常の画像assetとして保存します。閲覧・印刷時の再コンパイルやネット接続は不要です。内蔵パッケージを利用し、任意の外部TeXパッケージのインストールは行いません。日本語などのUnicodeラベルは未対応で、画像を挿入せず編集画面にエラーを表示します。編集の適用は画像assetとソースを同じ履歴で更新し、置換後の未使用assetを除去します。

本文と複数のTikZ環境を含むTeXの貼り付けでは、本文・数式・リスト・問題を既存のTeX importerで変換し、図ごとに独立した画像を生成します。プリアンブルのパッケージ・ライブラリ・定義を各画像の環境に保持します。文書全体は最大2,097,152文字で、画像ごとのコード・環境の上限は従来どおりです。

画像は元の順序で挿入した空段落（リスト内では項目または継続段落）へblock anchorで接続します。挿入時に `spaceAfterPx` で余白を確保し、既存のページ配置を使います。画像の移動・リサイズで本文を自動的に組み直す仕組みは追加しません。本文と画像assetは1回の履歴操作で挿入し、生成中のキャンセル・教材切り替え・編集権限喪失時には反映しません。

変換は直列で実行し、失敗した図は環境を添えた編集可能なTeXコードとして残して、後続の図を処理します。閉じ忘れたTikZ環境で区切りを特定できない場合は、貼り付けたソース全体をコードとして保持します。独自の外側環境やTeXの任意のページ組版を再現する機能ではありません。

### Callout Shape

```ts
type OverlayCalloutShape = OverlayBaseShape<"callout", {
  w: number;
  h: number;
  radius: number;
  tail: {
    baseStart: { x: number; y: number };
    baseEnd: { x: number; y: number };
    tip: { x: number; y: number };
  };
  blocks: OverlayTextBlock[];
  color: string;
  fontSize?: number;
  size: "xs" | "s" | "m" | "l" | "xl";
}>;
```

吹き出しは、本文矩形、リッチテキスト、口を単一shapeに保存します。`w` / `h` は本文矩形のサイズ、`radius` は角丸半径(px)です。`tail.baseStart` と `tail.baseEnd` は本文矩形の外周をそれぞれ独立して移動でき、別々の辺にも配置できます。`tail.tip` は自由座標です。3点はいずれも本文矩形左上を原点とする相対座標です。エディタで`tail.tip`をドラッグすると、現在の口幅を保ったまま頂点に最も近い外周位置へ麓2点を移し、角の近くでは別々の辺へ分けます。吹き出し本文はoverlay textと同じsemantic rich text構造を使うため、インライン数式と文字装飾を保持できます。

## Graph Shape

グラフは `graph2dShape` としてoverlayに保存します。本文ブロックには保存しません。関数グラフを手作業の線や矢印で近似するのではなく、`props.spec.curves[].expr` に関数式を持たせます。

```ts
type OverlayGraphShape = OverlayBaseShape<"graph2dShape", {
  w: number;
  h: number;
  boundsMode?: "plot";
  spec: Graph2DSpec;
  // x軸、y軸、原点ラベルをtext shapeとして挿入した場合の参照。
  axisLabelTextShapeIds?: Partial<Record<"x" | "y" | "origin", string>>;
  // 点ラベル、注釈ラベルをtext shapeとして挿入した場合の参照。
  pointLabelTextShapeIdsByPointId?: Record<string, string>;
  annotationTextShapeIdsByAnnotationId?: Record<string, string>;
  // 曲線式ラベルを近くの text shape として挿入した場合の参照。
  labelTextShapeIds?: string[];
  labelTextShapeIdsByCurveId?: Record<string, string>;
}>;
```

```ts
interface Graph2DSpec {
  kind: "cartesian" | "numberLine";
  title: string;
  width: number;
  height: number;
  viewBox: GraphViewBox;
  graphViewBox?: GraphViewBox;
  axes: GraphAxes;
  curves: GraphCurve[];
  points?: GraphPoint[];
  annotations?: GraphAnnotation[];
  fills?: GraphFillRegion[];
  // 現行UIでは曲線の式ラベルはgraph内凡例ではなく、近くのtext shapeとして挿入する。
  showFormulaLabels?: boolean;
}
```

`boundsMode: "plot"` のグラフでは、shapeの `x` / `y` と `props.w` / `props.h` が軸や曲線を描くプロット範囲です。目盛り文字などに必要なSVG余白はこの範囲の外側へ描画し、選択・整列・回転・リサイズの図形範囲には含めません。`spec.width` / `spec.height` は余白を含むレンダリング基準サイズです。`boundsMode` がない旧データは読み込み時に同じ見た目を保ったままプロット範囲基準へ正規化します。

`axisLabelTextShapeIds` は、x軸、y軸、原点ラベル用の text shape を参照します。新規グラフの既定ラベルは `GraphAxes` の固定表示ではなく、`x` / `y` / `\mathrm{O}` の text shape として作られ、`anchor: { type: "shape", shapeId: graphId, ... }` でグラフ本体に追従します。

`pointLabelTextShapeIdsByPointId` と `annotationTextShapeIdsByAnnotationId` は、`GraphPoint.label` / `GraphAnnotation.text` から作った text shape を参照します。座標値や注釈本文はtool入力で受け取れますが、text shapeを作成した時点でspec側のラベル本文は空にし、参照先text shapeだけを保存正本にします。

`labelTextShapeIdsByCurveId` は、グラフ本体の外側または図中へ挿入した曲線式ラベル用の text shape を参照します。ラベル本文は参照先text shapeだけが保存正本です。`GraphAxes` の `xLabel` / `yLabel` / `originLabel` もtool入力では受け取れますが、materialize後は空にします。`update_graph` は更新直前に既存text shapeの本文を一時的な入力specへ投影し、更新後に再びspec側を空にするため、text shapeだけで編集した本文が古いspec値へ戻ることはありません。

### Graph ViewBox

```ts
interface GraphViewBox {
  xMin: string;
  xMax: string;
  yMin: string;
  yMax: string;
}
```

範囲値は文字列です。`"-2*pi"` や `"sqrt(2)"` のような式を保持できるように、数値ではなく文字列にしています。

### Graph Axes

```ts
interface GraphAxes {
  grid: boolean;
  showX?: boolean;
  showY?: boolean;
  showTicks?: boolean;
  xLabel?: string;
  yLabel?: string;
  originLabel?: string;
  xTickStep?: string;
  yTickStep?: string;
  xTickMode?: "number" | "pi";
  yTickMode?: "number" | "pi";
}
```

`grid` は必須です。その他は表示オプションです。tick stepも文字列で、`"1"`、`"0.5"`、`"pi"` などを保存できます。`xLabel` / `yLabel` / `originLabel` はAI/tool入力用に読みますが、新規挿入では graph-owned text shape の初期本文へ移され、グラフ内部SVGには描画しません。

### Graph Curves

```ts
interface GraphCurve {
  id: string;
  expr: string;
  yExpr?: string;
  exprTex?: string;
  yExprTex?: string;
  label?: string;
  color: string;
  mode?: "yOfX" | "xOfY" | "parametric" | "implicit";
  dash?: "solid" | "dashed" | "dotted";
  strokeWidth?: number;
  domain?: {
    min?: string;
    max?: string;
  };
  samples?: number;
}
```

`expr` は評価用の式文字列で、グラフ描画の正本です。`exprTex` / `yExprTex` はユーザーが数式入力 (MathLive) で入力した TeX の投影で、表示・再編集に使います。TeX から評価式への正規化は `src/lib/graph-tex.ts` (`texToGraphExpression`) が担い、TeX が無い既存データでは `graphExpressionToTex` で表示用 TeX を導出します。通常の関数は `mode: "yOfX"` または省略で `y = f(x)` として扱います。横向きの関係を描く場合は `mode: "xOfY"` を使います。媒介変数表示は `mode: "parametric"` とし、`expr` に `x=f(t)`、`yExpr` に `y=g(t)` を保存します。陰関数は `mode: "implicit"` とし、`F(x,y)=0` として評価できる式を `expr` に保存します。任意右辺の等式は `左辺-右辺` に正規化します（例: `x^2 - 4*x + y^2 - 22`）。元の入力等式は `exprTex` や `label` に保持できます。`domain` は曲線ごとの表示範囲で、媒介変数表示では `t` の範囲、陰関数では x 方向の描画範囲です。

### Graph Points, Annotations, Fills

```ts
interface GraphPoint {
  id: string;
  x: string;
  y: string;
  xTex?: string;
  yTex?: string;
  label?: string;
  color?: string;
  fill?: "solid" | "none";
  radius?: number;
  showXProjection?: boolean;
  showYProjection?: boolean;
}

interface GraphAnnotation {
  id: string;
  x: string;
  y: string;
  text: string;
}

interface GraphFillRegion {
  id: string;
  x: string;
  y: string;
  color?: string;
  opacity?: number;
  pattern?: "solid" | "diagonal" | "diagonalBack" | "cross" | "horizontal" | "vertical" | "dots";
}
```

点や塗りつぶしの座標も評価用の式文字列です。`xTex` / `yTex` は座標の数式入力 (`(x, y)` 形式) で入力した TeX の投影で、分数・平方根・πなどの入力表示を保持します。`fills` はグラフ内の指定点をもとに閉領域を塗るためのデータです。`pattern` は未指定なら `"solid"` として扱い、斜線・格子・横線・縦線・点々などの塗り分けを保存します。`opacity` は指定する場合 `0..1` です。

## Table Shape

表と増減表は本文ブロックではなく `tableShape` としてoverlayに保存します。

```ts
type OverlayTableShape = OverlayBaseShape<"tableShape", {
  w: number;
  h: number;
  table: SigmaTableSpec;
}>;
```

```ts
interface SigmaTableSpec {
  version: 1;
  kind: "plain" | "variation";
  columns: SigmaTableColumn[];
  rows: SigmaTableRow[];
  cells: SigmaTableCell[];
  grid: SigmaTableGridStyle;
  defaultCellStyle: SigmaTableCellStyle;
}
```

`plain` は通常表、`variation` は増減表です。列と行は1件以上が必須で、IDはそれぞれの配列内で重複不可です。セルは `rowId` と `columnId` で行列を参照します。

### Table Tracks

```ts
type SigmaTableTrackSize =
  | { mode: "auto"; min?: number; max?: number }
  | { mode: "fixed"; value: number }
  | { mode: "fr"; value: number; min?: number; max?: number };
```

列幅・行高はセルではなく `columns[].width` / `rows[].height` に保存します。

- `auto`: 内容と `min` / `max` に合わせる
- `fixed`: ユーザー操作後の固定px
- `fr`: 表全体サイズに対する比率配分

`fixed.value` と `fr.value` は正の数です。`min` / `max` は指定する場合正の数です。

### Table Columns And Rows

```ts
interface SigmaTableColumn {
  id: string;
  width: SigmaTableTrackSize;
  role?: "label" | "point" | "interval" | "value";
}

interface SigmaTableRow {
  id: string;
  height: SigmaTableTrackSize;
  role?: "header" | "body" | "variable" | "derivative" | "variation" | "note";
}
```

`role` は表の意味づけです。増減表では `label`、`point`、`interval`、`variable`、`derivative`、`variation` などを使って編集UIや表示を補助します。

### Table Cells

```ts
interface SigmaTableCell {
  id: string;
  rowId: string;
  columnId: string;
  rowSpan?: number;
  colSpan?: number;
  content: SigmaTableCellContent[];
  style?: Partial<SigmaTableCellStyle>;
}

type SigmaTableCellContent =
  | SigmaTableCellParagraph
  | SigmaTableTrend;
```

`rowSpan` と `colSpan` は指定する場合、正の整数です。`content` は配列で、段落と増減矢印を入れられます。

```ts
interface SigmaTableCellParagraph {
  type: "paragraph";
  id: string;
  children: InlineNode[];
  align?: "left" | "center" | "right" | "justify";
}

interface SigmaTableTrend {
  type: "trend";
  id: string;
  direction: "up" | "down" | "flat";
  label?: InlineNode[];
}
```

セル内段落の `children` は本文と同じ `InlineNode[]` です。通常文字列と `mathInline` を混在できます。

### Table Styles

```ts
interface SigmaTableGridStyle {
  borderColor: string;
  borderWidth: number;
  borderStyle?: "solid" | "dashed" | "dotted" | "double";
  showOuterBorder?: boolean;
  showInnerBorders?: boolean;
  lineOverrides?: SigmaTableGridLineOverride[];
}

type SigmaTableGridLineOverride =
  | { axis: "vertical"; edge: "left" | "right"; style: SigmaTableGridLineStyle }
  | { axis: "vertical"; beforeColumnId: string; style: SigmaTableGridLineStyle }
  | { axis: "horizontal"; edge: "top" | "bottom"; style: SigmaTableGridLineStyle }
  | { axis: "horizontal"; beforeRowId: string; style: SigmaTableGridLineStyle };

interface SigmaTableGridLineStyle {
  visible?: boolean;
  borderColor?: string;
  borderWidth?: number;
  borderStyle?: "solid" | "dashed" | "dotted" | "double";
}

interface SigmaTableCellStyle {
  align?: "left" | "center" | "right" | "justify";
  verticalAlign?: "top" | "middle" | "bottom";
  paddingX?: number;
  paddingY?: number;
  color?: string;
  backgroundColor?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: "normal" | "bold";
}
```

`borderWidth`、`paddingX`、`paddingY` は0以上です。`fontSize` はpt単位の正の数です。セルの `style` は `defaultCellStyle` を部分的に上書きします。

`lineOverrides` は表全体の罫線設定に対する格子線単位の上書きです。縦線は左右外枠または `beforeColumnId`、横線は上下外枠または `beforeRowId` で指定します。`style` の未指定項目は `grid.borderColor` / `grid.borderWidth` / `grid.borderStyle` と `showOuterBorder` / `showInnerBorders` から継承します。`visible` が指定された線では、その線だけ表示/非表示を優先します。

## Validation And Normalization

`parseSigmaDocument(input)` は次を行います。

- `version` が `"2.0"`、`"2.1"` または `"2.2"` であることを確認する
- `docId`、`metadata`、`content`、`outputProfiles` を検証する
- `pageLayout` を `PageLayoutSchema` で検証し、`normalizePageLayout` と `expandMarginsForRunningRegions` を通す
- 段落の `fixedLine` の形を確かめ、中身の長さと合わない固定を外す (`settleFixedLines`、「固定行」)
- `requiredSigmaDocVersion` で版を決める (「版の決め方」)。必要な版と入力の版のうち新しい方を保つ
- `pageLayout` が欠けている場合も既定値で補完する
- 問題の `lead` が欠けている場合は空配列に補完し、schema外の `kind` / `difficulty` / `points` は保持しない
- `boxBlock.blocks` は1件以上必要で、箱内の `layoutSection` や入れ子 `boxBlock` も本文ID検査の対象になる

`pageLayout` では少なくとも次を検証します。

- 用紙幅・高さは正の数
- 余白は0以上
- 左右余白の合計は用紙幅未満
- 上下余白は本文高さを少なくとも `MIN_PAGE_BODY_HEIGHT_MM = 30` mm残す
- 段数は `1..4` の整数
- 段間は0以上
- 段間の合計は本文幅未満

`whiteboard` では余白・段組みに関する検証を行わず、互換性のため保持する `pageSize.widthMm` / `pageSize.heightMm` が正の数であることだけを検証します。また、文書全体の検証で `content` が空配列であり、overlay shape に本文・ページ anchor がないことを必須とします。

`overlaySnapshot` は `isValidOverlaySnapshot` で検証します。通常の厳格検証では、不正なshapeやassetが1件でも含まれると `PageOverlaySchema` の検証に失敗します。ファイル読み込み時は `recoverOverlaySnapshot` がshape/assetを1件ずつ検証し、不正な要素だけを診断付きで除外します。復旧後のsnapshotも厳格schemaを通ることが必須です。

`getDocumentIssues(document)` は追加の文書品質チェックです。

- 本文ブロックID、問題内rich block ID、箱内block ID、`mathInline` ID、コメント/リアクションIDの重複
- `mathInline.tex` のMathLive検証エラー
- 空ID

## Authoring Rules

SigmaDocを手で書く、AIで生成する、外部形式から変換するときは次を守ります。

- 教材本文は `content` に置く。
- 説明、導入文、問題文、解答、見出しをoverlay textにしない。
- 単純な枠付き本文やTeX風の箱は `boxBlock` にし、overlay図形として貼らない。
- 本文中の数式は `mathInline` にする。
- 図形、画像、グラフ、表は `pageLayout.overlay.overlaySnapshot.shapes[]` に置く。
- グラフは `graph2dShape` の `spec.curves[].expr` で表し、線や矢印の集合で近似しない。
- 表と増減表は `tableShape` で表し、本文内の擬似テキスト表にしない。
- 本文に追従すべき図形は `anchor: { type: "block", blockId, dx, dy }` を使う。
- すべての本文ノード、mathInline、shape、graph curve/point/annotation/fill、table row/column/cell/contentには安定したIDを付ける。
- overlayは `overlaySnapshot` だけを正本とする。直列化済みのSVG文字列は保存せず、渡しても破棄される。

## TeX Import

`.tex` ファイルは `src/lib/tex-import.ts` でSigmaDocへ一方向変換します。TeX全文を正本として保存せず、変換後の本文・問題・数式をSigmaDocノードとして検証してからワークスペースへ追加します。

現在の importer は次を扱います。

- `\title` を `metadata.title` へ移す。
- `\newcommand` / `\renewcommand` / `\providecommand` の0〜9引数マクロを、宣言を本文から分離してから展開する。省略時引数・未使用引数に対応し、`providecommand` は既存の定義を上書きしない。循環・展開量超過・不正な定義・引数不足は文書を返す前にエラーにする。
- `\section` を `section`、`\subsection` / `\subsubsection` を `heading` へ変換する。
- 段落本文を `paragraph`、`$...$`、`\(...\)`、`\[...\]`、`equation` / `align` などを `mathInline` へ変換する。
- `problem` / `exercise` / `question` 環境を `problem` ノードへ変換し、内部の `solution`、`hint`、`answer` を対応エリアへ分ける。
- `\rulecenter{問題...}` を `problem` ノードの区切り、`\ovalbox{解答}` を解答エリアの開始として扱う。
- `\anaume{...}` / `\sanaume{...}` は囲み付きテキスト、`\maru1` / `\maru{1}` は丸数字、`\footnote{...}` は注記テキストへ変換する。
- `enumerate` / `itemize` は `list` として取り込む。`label=(\arabic*)` と `start=` を `markerStyle` / `start` に移す。`\item[(3)]` などの数字ラベルも本文へ重複挿入せず、連続番号は一つのリスト、飛び番号は別リストにする。数字以外の明示ラベルと `description` のラベルは各 `listItem.children` の先頭に残す。
- 小問内の複数段落・別行数式は `listItem.continuations`、入れ子リストは `nested` に保持する。本文中の別行数式は中央揃えの独立段落にする。単独の `$...$` はインラインのままとする。
- 単独の `aligned` / `gathered` / `cases` / 各種matrix環境も数式として保持する。数式内の `\item` や `\solution` を文書構造として解釈しない。
- `quote` / `center` / `itembox` は本文ブロックへ展開する。`itembox` 内のリストも残す。囲みテキストと内部の数式は同じ `boxed` mark を保持する。
- `tikzpicture` / `tikzcd` / `tabular` など未対応環境は `codeBlock`（`language: "latex"`）として保持する。図・表へ描画したことにはしない。小問内では、リストモデルが扱える通常段落へソースを残す。
- `\includegraphics{...}` は、現在のTeX importerでは隣接画像ファイルの解決をまだ行わないため、`［画像: filename］` のプレースホルダとして保持する。

処理は `tex-import/scanner.ts`（エスケープ・入れ子・区切り）、`macros.ts`（定義の分離・展開上限）、`math.ts`（数式境界）、`list-options.ts`（番号指定）、`tex-import.ts`（SigmaDoc組み立て）に分ける。これらの中間表現は保存しない。既存のファイル取り込みと公開Editorの変換APIは同じ実装を使う。

受験数学研究所の[投稿仕様](https://jukenmath.net/submit)を2026-09-10に確認し、上記のマクロ・小問・数式構文に対応した。サイトの問題文／解答のように別フィールドを持つ場合は `importTexProblem({ title, prompt, solution, hints, preamble, tags })` を使う。マクロ定義は同一問題の全フィールドで共有し、問題文を `prompt`、解説を `solution`、ヒントを `hints` へ明示的に分ける。空の問題文はエラーにする。返す文書IDは変換ごとに新しく作り、完成文書を `parseSigmaDocument` で検証する。

完全なLaTeX処理系ではない。マクロ定義は問題全体の共有表として読み取るため、グループ局所スコープや本文途中の再定義による表示切替には対応しない。任意のenumitemラベル書式、入れ子リストの後の文章との厳密な順序、複雑なレイアウト、図版の描画、表組み、外部ファイル参照、ページ設定は完全再現しない。通常のマクロ展開後の未対応環境ソースを残し、SigmaDocエディタ上で整える前提とする。

## Quick Checklist

新しいSigmaDoc JSONを保存またはimportする前に確認すること。

1. `version` は `"2.0"`、`"2.1"` または `"2.2"` か。
2. `docId` は空でないか。
3. `outputProfiles` に `student`、`teacher`、`answerBook` があるか。
4. 本文は `content`、図形類は `pageLayout.overlay` に分かれているか。
5. `pageLayout` を省略していないか。省略する場合も正規化後の既定値を理解しているか。
6. `overlaySnapshot.version` は `1` か。
7. `shapes[]` と `assets` の参照関係は壊れていないか。
8. block追従が必要なshapeに `anchor.type: "block"` があるか。
9. TeXは本文フローなら `mathInline` に入っているか。
10. TeX風の箱をoverlay shapeではなく `boxBlock` にしているか。
11. import前に `parseSigmaDocument` で検証できるか。
