# 公開スキルから作る公式スキル

公式スキル `sigma-hs-math-answers`（高校数学の解答・答案）は、公開リポジトリ [Atsu-Taiyo/high-school-skills](https://github.com/Atsu-Taiyo/high-school-skills)（MIT）の `skills/high-school-math-answers/SKILL.md` に、SIGMA 用の差分を当てて作る。公開版が正本で、SIGMA は差分だけを持つ。

| 置き場所 | 中身 |
|---|---|
| `upstream.json` | 写した元のリポジトリとコミット、写したファイルごとの Git の blob id |
| `high-school-skills/` | 写したファイル。そのコミットのものと1バイトも変えない（`LICENSE` も一緒に写す） |
| `patches/sigma-hs-math-answers.patch` | SIGMA 用の差分（unified diff） |
| `../official-skills/sigma-hs-math-answers/SKILL.md` | 写しに差分を当てた結果。アプリが同梱し、4つのAIへ渡すのはこれ |

写すのは `SKILL.md` だけ。公開版の `references/` と `scripts/hs_check.py` は写さない。アプリのAIは公式スキルの本文 (SKILL.md) しか読めず、内蔵AIにはシェルも無いので、検査の代わりに間違えやすい規則を差分の「書いた後の点検」の表に入れてある。

## SIGMA 用の差分

- frontmatter の `name` と `description`（`official-skill-definitions.ts` の定義と同じ文）
- 検査のスクリプト（`hs_check.py`）と `references/` を読む指示を外し、その代わりに「書いた後の点検」の表を置く
- 「出力形式」を「SIGMA Studio で書く」に置き換える: `edit_problem` の `solution`（問題の外の本文は `insert_content` の `blocks`）へ同じ配列で入れる、`$…$` だけが数式になり Markdown は効かない、別行の式・式番号・ドル記号・太字の「答」の書き方、SIGMA で描けない命令、作風・既存の教材の書き方を優先する
- 図は svg-figures の代わりに `sigma-svg-figure`（`insert_svg_image`）と `sigma-graph-editing`（`insert_graph`）
- 用語と範囲の誤りの修正（「多項式」を「整式」に直させない、行列の積は数学Cにある、など）。公開版の [PR #4](https://github.com/Atsu-Taiyo/high-school-skills/pull/4) が入る前の写しなので、差分で先に直してある。文は PR #4 にそろえた。出典の表は同じ PR の `references/term-sources.md`。用語の規則を足すときは、一次資料で誤りと示せるものに限る
- 証明の型（帰納法・背理法）は `references/answer-style.md` を読めないので、型を1項目で本文に書く

「SIGMA Studio で書く」の例とコードは、`apps/desktop/mcp/sigma-doc-mcp-official-skill-examples.test.ts` が実際の `edit_problem` / `insert_content` に通して、できる教材を確かめる。節にコードを足したら、そのテストの `HS_WRITING_GUIDE` に確かめ方を足す（足さないとテストが落ちる）。

## 公開版を更新したとき

```sh
node scripts/sync-upstream-skills.mjs update                       # 既定のブランチの最新を取り込む（GitHub から clone する）
node scripts/sync-upstream-skills.mjs update --ref <commit>        # コミットを指定する
node scripts/sync-upstream-skills.mjs update --from ~/path/to/clone  # 手元の clone を使う（fetch しない）
```

`update` は、前の写し・新しい公開版・今の SIGMA 版で三方向マージし、写し・`upstream.json`・同梱の SKILL.md・差分を書き直す。新しい中身はまずメモリと一時フォルダで作り、`check` と同じ検査（blob id の一致を含む）を通ってから、変わったファイルだけを書く。検査に落ちたら何も書かないので、そのまま再試行できる。書き込みは「全部か、何も変えないか」で、作業ツリーを書くのは `commitFiles` だけ。

- `update` は始める前に、書くかもしれないファイル（写し・差分・同梱の SKILL.md・`upstream.json`）が git にコミット済みで変更がない（作業ツリーもインデックスもコミットと同じ）こと、そのファイルと親フォルダに書き込めることを確かめる。満たさなければ何も書かずに理由を出して終了コード1。前の `update` の結果はコミットしてから次を流す。
- 新しい中身をそれぞれ同じフォルダの一時ファイルに書いて fsync し、全部書けてから rename で入れ替える。途中で1つでも失敗したら、入れ替えた分を元の中身に戻し、一時ファイルを消して、理由つきで終了コード1になる。
- 元に戻すこともできなかったとき（ディスクの空きが尽きたなど）は、戻すための `git -C <リポジトリ> restore -- <ファイル>` をそのまま出す。始める前にコミット済みで変更がないことを確かめているので、そのコマンドで必ず `update` の前の状態に戻る。
- どの場合も、原因を直せば同じ `update` をやり直せる。

公開版のファイルが CRLF で保存されていると、写し（LF）の blob id が公開版と合わなくなるため、理由を出して断る。公開版の `references/` や `scripts/` の変更も一覧に出すので、「書いた後の点検」の表を直す必要がないか見る。

- 競合したら、`official-skills/sigma-hs-math-answers/SKILL.md` に `<<<<<<< SIGMA` の印が残る。直してから `node scripts/sync-upstream-skills.mjs write-patch` で差分を書き直す。
- `description` を変えたら、`official-skill-definitions.ts` の定義と表示用の辞書（`desktop.resource.officialSkills.hsMathAnswers`）もそろえる。

最後に `pnpm --filter @sigma-studio/desktop exec vitest run electron/official-skills.test.ts mcp/sigma-doc-mcp-official-skill-examples.test.ts` を通す。

## SIGMA 版だけを直すとき

`official-skills/sigma-hs-math-answers/SKILL.md` を直してから `node scripts/sync-upstream-skills.mjs write-patch`。写し（`high-school-skills/`）は直さない。公開版も直したほうがよいものは、公開リポジトリへ別に出す。

## 検査

`node scripts/sync-upstream-skills.mjs check`（CI では `pnpm run test:scripts` の `scripts/sync-upstream-skills.test.mjs`）が、ネットワークを使わずに次を確かめる。

- 写しの各ファイルの blob id が `upstream.json` と一致する（写しを手で直していない）。手元で公開版と突き合わせるなら `git -C <clone> ls-tree <commit> <path>` の id と比べる
- 差分が写しにそのまま当たり、結果が同梱の SKILL.md と一致する
- リポジトリの `THIRD_PARTY_NOTICES.md` が、写しの `LICENSE` を今のまま載せている（公開版の `LICENSE` が変わったら、`update` が知らせる）

改行は、読むときにすべて LF にそろえ（`readText`。ライセンスの照合とテストの比較も同じ関数を通す）、書き出しも LF にする。`core.autocrlf=true` のチェックアウト（CRLF）でも、check・write-patch・update とテストは LF のときと同じ結果になる。
