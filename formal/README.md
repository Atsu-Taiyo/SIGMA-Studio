# 図の選択中に見えるフレーム

対象は、開いた教材の紙面ですでに絵が見える図を一つ押し、移動せずに離して選択する操作。再選択も、いったん本文または帯のプレビューに戻ってから同じ操作を行う。

| Lean のイベント | アプリで対応する処理 |
| --- | --- |
| `down` | `useOverlayPreviewHandoff` が編集面を有効にする。`PageCanvasEditor` と `running-region-view` がプレビューを同期的に `OverlayCanvasEditorClient` に替える。 |
| `up` | 本文の `completeOverlayPreviewHandoff` または帯の `completeMarqueeHandoff` が点選択を要求する。 |
| `resolve` | `use-external-requests` の `handleSelectPointRequest` がヒットした図を選ぶ。確定した `selectedIds` から図の選択表示と `SelectionBox` が同一の描画で決まる。 |
| `wait` | 選択を変えないフレーム。処理待ちの長さは仮定しない。 |

`mount` の3条件は、空の読み込み面を挟まないこと、既存の絵を置き換えないこと、編集面の原点が表示面と一致すること。3D の古い絵は `ShapeBody` が撮影要求の有無を確認して表示を保つ。帯の原点は `.page-layout-control-sheet` と `.a4-page-sheet` で揃える。`mountStable` はどれかが欠けると押下直後に元の表示を保てないことも示す。

`noFlicker` は任意の有限イベント列の末尾で、絵・位置・選択状態・枠・つまみが選択前か完成後の一式と一致することを証明する。任意の接頭辞を取れるため全フレームに適用できる。`clickCompletes` は押下・解放・要求処理の3イベントで完成することを示す。処理時間の上限は保証しない。

観測時は要求を出す前後の未選択の編集面を `waiting` にまとめる。`sampledTransition` は任意の数の処理を挟む2回の観測が `next` に従うこと、`realizable` は表の各遷移を起こせることを証明する。`selected` の次は `selected` のみ。

## 確認方法

リポジトリのルートで実行する。Lean 以外の証明ライブラリは不要。

```sh
(cd formal && mise exec -- lake build && mise exec -- lake env lean --run Export.lean | diff -u frames.json -)
mise exec -- pnpm --filter @sigma-studio/desktop run electron:prepare
mise exec -- pnpm --filter @sigma-studio/desktop run test:e2e:electron tests/electron/figure-selection-frames.spec.ts
```

表を更新するときは `formal` でビルド後に `mise exec -- lake env lean --run Export.lean > frames.json` を実行する。CI は毎回再生成して差分を検査する。

Electron は各例を独立に開き、押下直前から選択確定後 500 ms まで各 `requestAnimationFrame` で DOM を記録する。図の座標、SVG・数式の内容または画像の読込状態とソース、図種に応じた枠・つまみと位置を調べ、全観測を表と照合する。線は端点と中点、図中文字は回転つまみが対象。ログと切り抜き画像は Playwright のテスト出力に残る。

![静的 Electron でフッターの図を初めて選択した直後](footer.png)

証明はモデルについてのもの。React やフォント、GPU の実装、ディスプレイに実際に出たピクセルまでは検証しない。テストの対象外には、画像の初回取得中、絵がまだ無い3D図の生成、ドラッグ、直接編集、共同編集による同時変更がある。
