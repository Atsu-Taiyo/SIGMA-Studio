import { useEffect, useState } from "react";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { AccountState } from "./shared/native";
import { AskPanel, type Selection } from "./ai/AskPanel";

type Notice = {title:string; message:string};

export function NotebookDialogs({account}:{account:AccountState}) {
  const [notice, setNotice] = useState<Notice>();
  const [selection, setSelection] = useState<Selection>();
  useEffect(()=>{
    const notify = (e:Event)=>setNotice((e as CustomEvent<Notice>).detail);
    const ask = (e:Event)=>{
      const detail = (e as CustomEvent<Selection & { purpose?: string }>).detail;
      // A picture which was taken for something else is not asked about (`use-grading.tsx`).
      if (!detail.purpose) setSelection(detail);
    };
    const reset = ()=>setSelection(undefined);
    window.addEventListener("sigma-notice",notify);
    window.addEventListener("sigma-question",ask);
    window.addEventListener("sigma-open",reset);
    return ()=>{
      window.removeEventListener("sigma-notice",notify);
      window.removeEventListener("sigma-question",ask);
      window.removeEventListener("sigma-open",reset);
    };
  },[]);
  return <>
    {selection && <AskPanel key={selection.id} selection={selection} account={account} close={()=>{
      sendToTablet({action:"questionAction",operation:"close",id:selection.id});
      setSelection(undefined);
    }}/>}
    {notice && <ModalFrame open size="sm" onDismiss={()=>setNotice(undefined)}>
      <ModalHeader title={notice.title} onClose={()=>setNotice(undefined)}/>
      <ModalBody><div className="tablet-report">{notice.message}</div></ModalBody>
    </ModalFrame>}
  </>;
}
