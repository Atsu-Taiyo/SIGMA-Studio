# 共有教材を開いて編集する

利用者は招待リンクや共有中のワークスペースから共有教材を開き、ほかのメンバーと同じ教材を編集する。編集はこの PC の記録に先に入り、共有サーバーにつながると一度だけ送られる。通信が切れても編集は止まらず、閲覧者は編集できない。Web 版 (共有教材専用の画面) でも同じ教材を開いて編集できる。

## Sub-features

- `share-unconfigured` 共有の接続先が無いアプリでは、「共有」を押すと「このアプリでは共有が設定されていません。」と出る。
- `open-shared` 共有中の教材を一覧やタブから開くと、本文が表示されて編集できる。
- `edit-sync` 共有教材の編集が共有サーバーへ送られ、ほかの端末の版に入る。
- `edit-offline` サーバーにつながらない間の編集はこの PC に残り、つながったときに一度だけ送られる (再起動をまたいでも)。
- `viewer-readonly` 閲覧者の権限では編集できない。
- `web-shared` Web 版で同じ共有教材を開き、編集が Electron 版と行き来する。

## How to get to it (user POV)

- 右上の「共有」ボタン (共有の設定・招待)。
- ワークスペース画面の「招待に参加」(招待リンク)、共有中のワークスペース・フォルダの一覧。
- 招待リンク `sigma-studio://...` を OS から開く。
- Web 版: 公開先の Web 画面に Google でログインし、一覧から開く。

## Driving it with sigma-verify

Preconditions:

- 共有の確認には、共有サーバーとログイン済みのアカウントが要る。`sv launch` は接続先を空にして起動するので、そのままでは `share-unconfigured` しか確かめられない。
- 本物の共有サーバーにつなぐ場合は、オーナーの了承を得たうえで、`SIGMA_VERIFY_COLLABORATION_URL`・`SIGMA_VERIFY_SUPABASE_URL`・`SIGMA_VERIFY_SUPABASE_ANON_KEY` を環境に入れて `sv launch --show` し、ログインは利用者本人が行う。本物の共有教材を検証に使わない。

- **接続先が無いとき (`share-unconfigured`)。** `sv launch --run shared --fresh`、`sv click --role button --name 共有 --exact`。ダイアログ「「無題の教材」を共有」に「このアプリでは共有が設定されていません。」が出る。`sv snapshot --within 'role=dialog >> nth=-1' --out shared/01-unconfigured.aria.yml`。
- **共有教材の編集 (`open-shared`・`edit-sync`・`edit-offline`)。** `sv launch` で二つの実画面を同じ通信相手に接続する手段はまだ無い。共有サーバーの代わりに手元で動く検証用サーバーを立てる e2e がある: `pnpm --filter @sigma-studio/desktop run test:e2e:electron tests/electron/shared-split-pane-save.spec.ts` (オフラインで編集して、つながったときに一度だけ送る)、`tests/electron/shared-lazy-open.spec.ts`、`tests/electron/shared-version-history.spec.ts`、`tests/electron/pocket-shared-table.spec.ts`。スクリーンショットと記録は `apps/desktop/test-results/` に出る。これは利用者の操作を通した確認ではなく、回帰の検査として報告する。
- **Web 版 (`web-shared`)。** `pnpm run electron:build`、`pnpm run web:build` のあと `pnpm run test:e2e:web`。実際の Worker の実行環境・ブラウザ・Electron を、手元の検証用サーバーにつないで相互の編集・再読み込み・閲覧者の権限を確かめる。本番の Google ログインや本番の教材での相互編集は証明しない。
- **接続前後のすれ違い (`edit-offline`・`web-shared`)。** `pnpm run web:build` のあと `pnpm run test:e2e:web:reconnect`（`test:e2e:web` にも含む）。A がオフラインで書いて終了、B が別の段落を Web で編集。A の再起動後、サーバーが受理した応答だけを1回落とし、同じ操作 ID で再送する。B の接続成立をその後まで保留し、操作なしで両段落がそろうことを確かめる。Chromium の実画面・IndexedDB、デスクトップのセッションとディスク上の記録、検証サーバーが書いたデータ、再起動・再読み込みを比較する。認証・接続のタイミング・共有サーバーはローカルのテスト用。本番 Worker、Electron のウィンドウや PDF の確認ではない。
- **版が変わったあとの、送れていない編集 (`web-shared`)。** 上と同じ `pnpm run test:e2e:web:reconnect` に入っている。Web で送れない間に書き、ほかの人が版を戻す。ページを閉じて開き直したときと、開いたままのときの両方で、新しい版が開き、書いた文字が「ファイルに保存」のファイルに入り、サーバーへは送られないことを確かめる。容量不足のときの表示は `apps/desktop/src/features/collaboration/browser/SharedWebApp.test.tsx` で確かめる。

### ローカルの二つのセッションで復旧を検査する (`open-shared`・`edit-sync`・`edit-offline`)

実サービスの設定やログインは不要。`sv launch` とは別の回帰検査で、リポジトリ直下から実行する。

```sh
pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/shared-recovery.test.ts
# 例: A が編集 → B が編集 → A が再起動。A の保存応答が消えた場合だけ再生する
pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/shared-recovery.test.ts -t ABR-lost-response
```

- 各ケースは `127.0.0.1` の空きポートで通信相手を起動し、run と相手の一致を確認する。利用者、教材、保存先は使い捨て。A の切断中の編集と再起動 (A→R)、B の別段落の編集 (B) の3通りの順序に、通常・応答欠落・拒否・B が旧版へ戻す場合を組み合わせる。各ケースの通信障害は一種類だけ。
- `apps/desktop/test-results/shared-recovery/<run>.json` に模型の予測 (`model`) と実測を分けて残す。`steps` は両側の表示用データ・状態、通信相手の本文、セッションを閉じてディスクから読み直した内容。`ids` と `decisions` で、応答の再送 (`replayed`) が二重採用でないことを確かめる。`restores` は復元操作。拒否・世代違いでは未送信の本文を残した写しも照合する。最後に実測の記録へ二重採用または世代違いを挿入し、判定が失敗することを確かめる。
- 実際の renderer セッション、main のセッション、保存記録、手元の HTTP 通信相手を通る。送信時点はテストが指定する。Electron 同士の実画面・OS プロセスの異常終了・WebSocket・Web↔Electron・本番サービスは未確認として別に記す。

## Gotchas

- 共有の確認で本物の共有サーバーを使うと、本物のアカウントと教材に書き込む。了承なしにしない。
- 共有教材の編集は、保存データ (`sv saved`) に加えて、この PC の記録 (`profile/collaboration-v1/`) にも入る。`sv saved` だけでは「サーバーへ送った」ことの証拠にならない。
- Linux で共有のログイン情報を保存するには Secret Service (gnome-keyring) が要る。CI の「Electron persistence and IPC smoke」はそのために `gnome-keyring` と `dbus-run-session` を使っている。
- 上のセッション検査と拒否の回帰検査は `apps/desktop/tests/helpers/shared-recovery-server.ts` を共用する。実画面の e2e はまだそれぞれ検証用サーバーを内蔵する (共有の仕組みの TypeScript の型と処理を直接使う)。`sigma-verify.mjs` は素の Node で動くので、そのままでは読み込めない。このスキルで共有教材を操作できるようにするには、検証用サーバーを独立して起動できる形に切り出す必要がある (未対応)。
