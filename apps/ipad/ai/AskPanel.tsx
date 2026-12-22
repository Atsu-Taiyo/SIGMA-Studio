import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ArrowUp, Check, Copy, Cpu, Ellipsis, RotateCcw, Share, Square, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/Menu";
import { AiChatTextInput } from "@/components/editor/AiChatTextInput";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { AiStreamRenderer } from "@/features/ai-edit/view/AiStreamRenderer";
import { formatUsageResetTime } from "@/features/ai-edit/view/ai-usage-format";
import { sendToTablet } from "@/components/editor/notebook/host";
import { useAppLocale, useT } from "@/lib/i18n/react";
import type { AccountState } from "../shared/native";
import { Conversation, readAccess, type Access, type Problem } from "./ask";
import { askSystem } from "./prompt";

export interface Selection { id: string; image: string; available: boolean }
/** Shown once on this iPad: what is sent, before the first question. */
const NOTICE_KEY = "sigma-ai-picture-notice";
/** これより小さい絵 (長い辺の画素数) は出さない。 */
const PICTURE_MIN = 24;
const PROMPTS = ["solve", "hint", "mistakes"] as const;

/**
 * Asking SIGMA AI about a lasso selection, beside the page: a panel on the right in landscape, a sheet from the
 * bottom in portrait, so the selected area stays in view. It never blocks the page and closes without a trace.
 */
export function AskPanel({ selection, account, close }: { selection: Selection; account: AccountState; close(): void }) {
  const t = useT("workspace");
  const locale = useAppLocale();
  const actorId = account.user?.actorId;
  const [access, setAccess] = useState<Access>({ state: "checking" });
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState<number>();
  const [copied, setCopied] = useState<number>();
  const [picture, setPicture] = useState(true);
  const [device, setDevice] = useState<{ pending: boolean; answer?: string }>();
  const [notice] = useState(() => { try { return !localStorage.getItem(NOTICE_KEY); } catch { return true; } });
  const body = useRef<HTMLDivElement>(null);
  /** A whiteboard has no body text to paste into. */
  const [board] = useState(() => !!document.querySelector(".editor-canvas .whiteboard-canvas"));
  const [system] = useState(() => askSystem(locale));
  const conversation = useMemo(() => actorId
    ? new Conversation({ actorId, selection: selection.id, system, changed: render })
    : undefined, [actorId, selection.id, system]);
  useEffect(() => () => conversation?.close(), [conversation]);
  useEffect(() => {
    let live = true;
    setAccess({ state: "checking" });
    void readAccess(account).then(next => { if (live) setAccess(next); });
    return () => { live = false; };
  }, [account]);
  useEffect(() => {
    const answered = (event: Event) => {
      const result = (event as CustomEvent<{ id: string; answer: string }>).detail;
      if (result.id === selection.id) setDevice({ pending: false, answer: result.answer });
    };
    window.addEventListener("sigma-answer", answered);
    return () => window.removeEventListener("sigma-answer", answered);
  }, [selection.id]);
  const turns = conversation?.turns ?? [];
  const last = turns.at(-1);
  useEffect(() => { body.current?.scrollTo({ top: body.current.scrollHeight }); }, [last?.text, turns.length, device]);

  const busy = conversation?.busy ?? false;
  const problem: (Access & { state: "blocked" }) | undefined = conversation?.problem ?? (access.state === "blocked" ? access : undefined);
  const lasting: Problem[] = ["signedOut", "proRequired", "unavailable", "limit"];
  const canAsk = access.state === "ready" && !!conversation && !(problem && lasting.includes(problem.problem));
  const send = (question: string) => {
    if (!canAsk || busy || !question.trim()) return;
    try { localStorage.setItem(NOTICE_KEY, "shown"); } catch { /* It shows once more. */ }
    setText("");
    void conversation!.ask(question);
  };
  const native = (operation: "share" | "copy" | "answer", question: string) =>
    sendToTablet({ action: "questionAction", operation, id: selection.id, question });
  const line = (blocked: Access & { state: "blocked" }) => blocked.problem === "limit"
    ? blocked.resetsAt ? t("ipadAi.limit", { replace: { when: formatUsageResetTime(blocked.resetsAt, locale) } }) : t("ipadAi.limitNoReset")
    : t(`ipadAi.${blocked.problem}`);

  return createPortal(<aside className="tablet-ask" role="dialog" aria-modal="false" aria-labelledby="tablet-ask-title">
    <header className="tablet-ask-head">
      <SigmaAiMark size={20}/>
      <h2 id="tablet-ask-title">{t("ipadAi.title")}</h2>
      <Menu>
        <MenuTrigger asChild><IconButton tone="ghost" label={t("ipadAi.more")}><Ellipsis size={18}/></IconButton></MenuTrigger>
        <MenuContent align="end" className="tablet-menu">
          {selection.available && <MenuItem icon={<Cpu size={16}/>} onSelect={() => {
            setDevice({ pending: true });
            native("answer", text.trim() || turns.findLast(turn => turn.role === "user")?.text || t("ipadAi.solve"));
          }}>{t("ipadAi.device")}</MenuItem>}
          <MenuItem icon={<Share size={16}/>} onSelect={() => native("share", text.trim() || t("ipadAi.solve"))}>{t("ipadAi.share")}</MenuItem>
        </MenuContent>
      </Menu>
      <IconButton tone="ghost" label={t("ipadAi.close")} onClick={close}><X size={18}/></IconButton>
    </header>
    <div className="tablet-ask-body" ref={body}>
      {picture && <img className="tablet-ask-selection" src={selection.image} alt={t("ipadAi.selection")} onLoad={event => {
        // 囲んだ範囲が点ほどしかないときは、絵を出しても読めないので出さない。
        const image = event.currentTarget;
        if (Math.max(image.naturalWidth, image.naturalHeight) < PICTURE_MIN) setPicture(false);
      }}/>}
      {turns.map((turn, index) => turn.role === "user"
        ? <p key={index} className="tablet-ask-question">{turn.text}</p>
        : <section key={index} className="tablet-ask-answer" aria-label={t("ipadAi.answer")} aria-busy={turn.status === "streaming"}>
          {turn.text ? <AiStreamRenderer text={turn.text}/> : <p role="status" className="tablet-ask-muted">{t("ipadAi.thinking")}</p>}
          {turn.status === "interrupted" && <p role="status" className="tablet-ask-muted">{t("ipadAi.interrupted")}</p>}
          {turn.status !== "streaming" && turn.text.trim() && <div className="tablet-ask-actions">
            {!board && <Button tone="secondary" size="sm" onClick={() => {
              window.dispatchEvent(new CustomEvent("sigma-notebook-answer", { detail: { markdown: turn.text } }));
              setPasted(index);
            }}>{pasted === index ? <Check size={16}/> : <ArrowDownToLine size={16}/>}{t(pasted === index ? "ipadAi.pasted" : "ipadAi.paste")}</Button>}
            <Button tone="ghost" size="sm" onClick={() => { native("copy", turn.text); setCopied(index); }}>
              {copied === index ? <Check size={16}/> : <Copy size={16}/>}{t(copied === index ? "ipadAi.copied" : "ipadAi.copy")}
            </Button>
            {turn.status === "interrupted" && index === turns.length - 1 && <Button tone="ghost" size="sm" onClick={() => conversation?.retry()}>
              <RotateCcw size={16}/>{t("ipadAi.retry")}</Button>}
          </div>}
        </section>)}
      {device && <section className="tablet-ask-answer" aria-label={t("ipadAi.deviceAnswer")}>
        <h3>{t("ipadAi.deviceAnswer")}</h3>
        {device.pending ? <p role="status" className="tablet-ask-muted">{t("ipadAi.thinking")}</p> : <p className="tablet-ask-plain">{device.answer}</p>}
      </section>}
      {problem && <div className="tablet-ask-problem" role="status" data-problem={problem.problem}>
        <p>{line(problem)}</p>
        {last?.role === "user" && !busy && !lasting.includes(problem.problem) && problem.problem !== "selectionGone" &&
          <Button tone="secondary" size="sm" onClick={() => conversation?.retry()}><RotateCcw size={16}/>{t("ipadAi.retry")}</Button>}
      </div>}
    </div>
    {access.state !== "blocked" || !lasting.includes(access.problem) ? <footer className="tablet-ask-compose">
      {notice && turns.length === 0 && <p className="tablet-ask-muted">{t("ipadAi.notice")}</p>}
      {turns.length === 0 && <div className="tablet-ask-prompts">
        {PROMPTS.map(key => <Button key={key} tone="secondary" size="sm" disabled={!canAsk} onClick={() => send(t(`ipadAi.${key}`))}>{t(`ipadAi.${key}`)}</Button>)}
      </div>}
      <div className="tablet-ask-input">
        <AiChatTextInput autoGrow rows={1} aria-label={t(turns.length ? "ipadAi.followUp" : "ipadAi.placeholder")}
          placeholder={t(turns.length ? "ipadAi.followUp" : "ipadAi.placeholder")} value={text}
          onChange={event => setText(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(text); } }}/>
        {busy
          ? <IconButton tone="secondary" label={t("ipadAi.stop")} onClick={() => conversation?.stop()}><Square size={14}/></IconButton>
          : <IconButton tone="primary" label={t("ipadAi.send")} disabled={!canAsk || !text.trim()} onClick={() => send(text)}><ArrowUp size={18}/></IconButton>}
      </div>
    </footer> : null}
  </aside>, document.body);
}
