import { useEffect, useState } from "react";
import { ExtensionsDialog } from "./Extensions";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { ImportProgress } from "./import";
import type { AccountState } from "./shared/native";
import { AskPanel, type Selection } from "./ai/AskPanel";

type Notice = {title:string; message:string};

function Importing({name,done=0,total}:ImportProgress) {
  const [stopping,stop] = useState(false);
  const cancel = ()=>{ stop(true); window.dispatchEvent(new Event("sigma-import-cancel")); };
  return <ModalFrame open size="sm" onDismiss={()=>{}}>
    <ModalHeader title="読み込んでいます" description={name} onClose={cancel}/>
    <ModalBody><Stack gap="lg">
      <progress className="tablet-progress" aria-label="読み込み" {...(total && {value:done,max:total})}/>
      <Inline justify="between">
        <span role="status">{stopping ? "やめています…" : total ? `${done} / ${total} ページ` : done ? `${done}冊目` : "準備しています…"}</span>
        <Button tone="secondary" disabled={stopping} onClick={cancel}>キャンセル</Button>
      </Inline>
    </Stack></ModalBody>
  </ModalFrame>;
}

export function NotebookDialogs({account}:{account:AccountState}) {
  const [notice, setNotice] = useState<Notice>();
  const [selection, setSelection] = useState<Selection>();
  const [importing, setImporting] = useState<ImportProgress>();
  useEffect(()=>{
    const progress = (e:Event)=>{ const next=(e as CustomEvent<ImportProgress>).detail; setImporting(next.name ? next : undefined); };
    window.addEventListener("sigma-import-progress",progress);
    const notify = (e:Event)=>setNotice((e as CustomEvent<Notice>).detail);
    const ask = (e:Event)=>setSelection((e as CustomEvent<Selection>).detail);
    const reset = ()=>setSelection(undefined);
    window.addEventListener("sigma-notice",notify);
    window.addEventListener("sigma-question",ask);
    window.addEventListener("sigma-open",reset);
    return ()=>{
      window.removeEventListener("sigma-import-progress",progress);
      window.removeEventListener("sigma-notice",notify);
      window.removeEventListener("sigma-question",ask);
      window.removeEventListener("sigma-open",reset);
    };
  },[]);
  return <>
    <ExtensionsDialog/>
    {selection && <AskPanel key={selection.id} selection={selection} account={account} close={()=>{
      sendToTablet({action:"questionAction",operation:"close",id:selection.id});
      setSelection(undefined);
    }}/>}
    {importing && <Importing {...importing}/>}
    {notice && <ModalFrame open size="sm" onDismiss={()=>setNotice(undefined)}>
      <ModalHeader title={notice.title} onClose={()=>setNotice(undefined)}/>
      <ModalBody><Stack gap="lg"><div className="tablet-report">{notice.message}</div>
        <Inline justify="end"><Button tone="primary" onClick={()=>setNotice(undefined)}>閉じる</Button></Inline>
      </Stack></ModalBody>
    </ModalFrame>}
  </>;
}
