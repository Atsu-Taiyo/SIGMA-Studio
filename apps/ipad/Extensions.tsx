import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/settings";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import type { LocalFontBridge } from "@/lib/local-font-contracts";
import { callNative, sharedChannel } from "./shared/native";

interface Row {
  id: string;
  name: string;
  enabled: boolean;
  version?: string;
  installed: boolean;
  update: boolean;
  repair?: boolean;
}
interface Face { id: string; name: string; hash: string; format: string; enabled: boolean }
interface Listing { rows: Row[]; fonts: Face[]; failed: boolean }
type Request = { operation: string; id?: string; name?: string; data?: string };

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
let current: Listing = { rows: [], fonts: [], failed: false };
const snapshot = () => current;
const notify = () => listeners.forEach(fn => fn());
const url = (font: Face) => `sigma-app-font://${font.hash}/face.${font.format}`;
const family = (font: Face) => font.id.startsWith("plugin-") ? `"Sigma Plugin Font ${font.hash}"` : `"Sigma Custom Font ${font.id}"`;

const bridge: LocalFontBridge = {
  subscribe,
  list: async () => ({
    ok: true, systemFonts: null,
    fonts: current.fonts.filter(font => font.enabled).map(font => ({
      id: font.id, fileName: font.hash, displayName: font.name, cssFamily: family(font), url: url(font), importedAt: "",
    })),
  }),
  resources: () => current.fonts,
};

let revision = 0;
let pending = Promise.resolve();
function refresh(request: Request) {
  const expected = revision;
  const work = pending.then(() => expected === revision ? receive(request) : undefined);
  pending = work.catch(() => {});
  return work;
}
async function receive(request: Request) {
  const mine = revision;
  try {
    const listing = await callNative<Listing>("fonts", request);
    if (mine !== revision || !listing?.fonts) return;
    if (request.operation === "poll" && !listing.failed) {
      if (!current.failed && JSON.stringify(listing.fonts) === JSON.stringify(current.fonts) &&
          JSON.stringify(listing.rows) === JSON.stringify(current.rows)) return;
    }
    current = listing;
    notify();
  } catch (error) {
    if (mine === revision && (error as Error).message !== "FONT_BUSY") forgetDistributed();
    throw error;
  }
}

function forgetDistributed() {
  ++revision;
  current = { rows: current.rows.filter(row => !row.version), fonts: current.fonts.filter(font => !font.id.startsWith("plugin-")), failed: false };
  notify();
}

// Install before the editor mounts. The native host owns the grant and rechecks every read.
if (sharedChannel()) {
  Object.assign(window, { sigmaLocalFonts: bridge });
  const reload = () => { void refresh({ operation: "list" }).catch(() => {}); };
  window.addEventListener("sigma-font-account", event => {
    forgetDistributed();
    if ((event as CustomEvent).detail?.reload) reload();
  });
  window.addEventListener("sigma-font-refresh", reload);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reload(); });
  window.setInterval(() => {
    if (!document.hidden && (current.failed || current.rows.some(row => row.version))) void refresh({ operation: document.querySelector(".tablet-extensions") ? "check" : "poll" }).catch(() => {});
  }, 55_000);
  reload();
}

async function localFile(file: File, id: string) {
  if (file.size > 64 * 1024 * 1024 || !/\.(ttf|otf|woff2?)$/i.test(file.name)) throw Error("FORMAT");
  await new FontFace("Sigma Preview", await file.arrayBuffer()).load();
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  return refresh({ operation: "add", id, name: file.name, data });
}

// PC imports use random IDs, so only the owner can identify the file for a missing face.
function referencedFonts() {
  const ids = new Set<string>();
  for (const element of document.querySelectorAll<HTMLElement>(".editor-canvas [style]")) {
    const id = element.style.fontFamily.match(/Sigma Custom Font (font_[a-f0-9]{16})/)?.[1];
    if (id) ids.add(id);
  }
  return [...ids];
}

export function ExtensionsPanel() {
  const { rows, failed, fonts } = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [missing] = useState(referencedFonts);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<() => Promise<void>>();
  const [removing, setRemoving] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const target = useRef("");
  const choose = (id = "") => { target.current = id; input.current?.click(); };
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setRetry(undefined);
    try { await job(); }
    catch { setRetry(() => job); }
    finally { setBusy(false); }
  };
  const perform = (operation: string, id?: string) => void run(() => refresh({ operation, id }));
  useEffect(() => { void run(() => refresh({ operation: "check" })); }, []);
  return <Stack gap="md" className="tablet-extensions">
    <input hidden ref={input} type="file" accept=".ttf,.otf,.woff,.woff2" onChange={event => {
      const file = event.target.files?.[0], id = target.current;
      event.target.value = "";
      if (file) void run(() => localFile(file, id));
    }}/>
    <Inline justify="between">
      <Button tone="secondary" disabled={busy} onClick={() => choose()}><Plus size={18}/>フォントを追加</Button>
      <Button tone="ghost" disabled={busy} aria-label="一覧を読み直す" onClick={() => perform("check")} iconOnly><RefreshCw size={18}/></Button>
    </Inline>
    {busy ? <span role="status">処理中…</span> : (retry || failed) && <Inline justify="between">
      <span role="alert">{retry ? "操作に失敗しました" : "配布書体を確認できません"}</span>
      <Button tone="ghost" onClick={() => retry ? void run(retry) : perform("check")}>やり直す</Button>
    </Inline>}
    {missing.filter(id => !rows.some(row => row.id === id)).map(id => <Inline key={id} justify="between">
      <span>未登録の書体 · {id.slice(-6)}</span>
      <Button tone="secondary" disabled={busy} onClick={() => choose(id)}>ファイルを選択</Button>
    </Inline>)}
    {rows.map(row => {
      const font = fonts.find(face => face.id === row.id);
      const action = !row.version ? "差し替え" : !row.installed ? "入れる"
        : row.update ? "更新" : row.repair ? "入れ直す" : null;
      return <div key={row.id} className="tablet-font" role="group" aria-label={row.name}>
        <div><strong>{row.name}</strong>
          {row.version ? <span>フォント · {row.version}</span> :
            font && <span style={{ fontFamily: family(font) }}>あいう ABC 123</span>}
        </div>
        <Inline gap="xs">
          {removing === row.id ? <>
            <Button tone="ghost" onClick={() => setRemoving("")}>戻る</Button>
            <Button tone="secondary" disabled={busy} onClick={() => { setRemoving(""); perform("remove", row.id); }}>削除する</Button>
          </> : <>
            {action && <Button tone="secondary" disabled={busy}
              onClick={() => row.version ? perform("install", row.id) : choose(row.id)}>{action}</Button>}
            {row.installed && <>
              <label className="tablet-font-switch">
                <Switch label={row.name} checked={row.enabled} disabled={busy}
                  onCheckedChange={enabled => perform(enabled ? "enable" : "disable", row.id)}/>
              </label>
              <Button tone="ghost" iconOnly disabled={busy} aria-label={row.name + "を削除"} onClick={() => setRemoving(row.id)}><Trash2 size={18}/></Button>
            </>}
          </>}
        </Inline>
      </div>;
    })}
  </Stack>;
}

export function ExtensionsDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("sigma-extensions", show);
    return () => window.removeEventListener("sigma-extensions", show);
  }, []);
  return open && <ModalFrame open size="md" className="tablet-extension-modal" onDismiss={() => setOpen(false)}>
    <ModalHeader title="拡張機能" onClose={() => setOpen(false)}/>
    <ModalBody><ExtensionsPanel/></ModalBody>
  </ModalFrame>;
}
