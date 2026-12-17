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
- **共有教材の編集 (`open-shared`・`edit-sync`・`edit-offline`)。** 使い捨てのデータで前提を満たす手段は、まだこのスキルに無い。共有サーバーの代わりに手元で動く検証用サーバーを立てる e2e がある: `pnpm --filter @sigma-studio/desktop run test:e2e:electron tests/electron/shared-split-pane-save.spec.ts` (オフラインで編集して、つながったときに一度だけ送る)、`tests/electron/shared-lazy-open.spec.ts`、`tests/electron/shared-version-history.spec.ts`、`tests/electron/pocket-shared-table.spec.ts`。スクリーンショットと記録は `apps/desktop/test-results/` に出る。これは利用者の操作を通した確認ではなく、回帰の検査として報告する。
- **Web 版 (`web-shared`)。** `pnpm run electron:build`、`pnpm run web:build` のあと `pnpm run test:e2e:web`。実際の Worker の実行環境・ブラウザ・Electron を、手元の検証用サーバーにつないで相互の編集・再読み込み・閲覧者の権限を確かめる。本番の Google ログインや本番の教材での相互編集は証明しない。
- **接続前後のすれ違い (`edit-offline`・`web-shared`)。** `pnpm run web:build` のあと `pnpm run test:e2e:web:reconnect`（`test:e2e:web` にも含む）。A がオフラインで書いて終了、B が別の段落を Web で編集。A の再起動後、サーバーが受理した応答だけを1回落とし、同じ操作 ID で再送する。B の接続成立をその後まで保留し、操作なしで両段落がそろうことを確かめる。Chromium の実画面・IndexedDB、デスクトップのセッションとディスク上の記録、検証サーバーが書いたデータ、再起動・再読み込みを比較する。認証・接続のタイミング・共有サーバーはローカルのテスト用。本番 Worker、Electron のウィンドウや PDF の確認ではない。

## Gotchas

- 共有の確認で本物の共有サーバーを使うと、本物のアカウントと教材に書き込む。了承なしにしない。
- 共有教材の編集は、保存データ (`sv saved`) に加えて、この PC の記録 (`profile/collaboration-v1/`) にも入る。`sv saved` だけでは「サーバーへ送った」ことの証拠にならない。
- Linux で共有のログイン情報を保存するには Secret Service (gnome-keyring) が要る。CI の「Electron persistence and IPC smoke」はそのために `gnome-keyring` と `dbus-run-session` を使っている。
- 手元の検証用サーバーは、上の e2e がそれぞれ中に持っている (共有の仕組みの TypeScript の型と処理を直接使う)。`sigma-verify.mjs` は素の Node で動くので、そのままでは読み込めない。このスキルで共有教材を操作できるようにするには、検証用サーバーを独立して起動できる形に切り出す必要がある (未対応)。
