import { useEffect, useState } from "react";
import { ArrowUp, Check, Copy, Share, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import { AiChatTextInput } from "@/components/editor/AiChatTextInput";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { ImportProgress } from "./import";

interface Selection {id:string; image:string; available:boolean}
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

function Question({selection,close}:{selection:Selection;close:()=>void}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(()=>{
    const receive = (event:Event)=>{
      const result=(event as CustomEvent<{id:string;answer:string}>).detail;
      if(result.id===selection.id) {
        setPending(false);
        setAnswer(result.answer);
        setCopied(false);
      }
    };
    window.addEventListener("sigma-answer",receive);
    return ()=>window.removeEventListener("sigma-answer",receive);
  },[selection.id]);
  const send = (operation:"answer"|"share"|"copy")=>{
    if (pending) return;
    if (operation==="answer") {setPending(true); setAnswer("");}
    if (operation==="copy") setCopied(true);
    sendToTablet({action:"questionAction", operation, id:selection.id, question:operation==="copy" ? answer :
      text.trim() || "この部分をわかりやすく解説してください。"});
  };
  return <ModalFrame open size="md" surfaceClassName="tablet-question" onDismiss={close}>
    <ModalHeader title="AIに質問" description="画像に写っている範囲だけを使います" onClose={close}/>
    <ModalBody>
      <Stack gap="lg">
        <img tabIndex={-1} data-modal-initial-focus src={selection.image} alt="質問の対象となる選択範囲"/>
        {answer && <div className="tablet-answer" role="status">
          <p>{answer}</p>
          <Button tone="ghost" onClick={()=>send("copy")}>{copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? "コピーしました" : "回答をコピー"}</Button>
        </div>}
        <div className="tablet-composer">
          <AiChatTextInput aria-label="質問を入力" rows={2} placeholder="この部分について質問する…" value={text}
            onChange={e=>setText(e.currentTarget.value)}
            onKeyDown={e=>{if(e.key==="Enter" && e.metaKey && !e.nativeEvent.isComposing && selection.available)send("answer");}}/>
          <div className="tablet-prompts">
            {["解き方を教えて","ヒントだけほしい","要点をまとめて"].map(prompt=>
              <Button key={prompt} tone="secondary" aria-pressed={text===prompt} onClick={()=>setText(prompt)}>{prompt}</Button>)}
          </div>
        </div>
        {pending && <div role="status">このiPadで回答を作成しています…</div>}
        {!selection.available && <small>この端末では、共有先のAIアプリに画像と質問を渡せます。</small>}
        <Inline gap="sm" justify="end">
          <Button tone={selection.available ? "secondary" : "primary"} disabled={pending} onClick={()=>send("share")}>
            <Share size={16}/>AIアプリに共有
          </Button>
          {selection.available && <Button tone="primary" disabled={pending} onClick={()=>send("answer")}>
            {pending ? <Sparkles size={16}/> : <ArrowUp size={16}/>}このiPadで質問
          </Button>}
        </Inline>
      </Stack>
    </ModalBody>
  </ModalFrame>;
}

export function NotebookDialogs() {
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
    {selection && <Question key={selection.id} selection={selection} close={()=>{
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
