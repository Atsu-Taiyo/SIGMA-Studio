import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SigmaDocument } from "@/features/document";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/Menu";
import { Shimmer } from "@/components/ui/Shimmer";
import { ChatPromptField } from "@/components/editor/ChatPromptField";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { AiStreamRenderer } from "@/features/ai-edit/view/AiStreamRenderer";
import { AiUserBubble } from "@/features/ai-edit/view/AiUserBubble";
import { formatUsageResetTime } from "@/features/ai-edit/view/ai-usage-format";
import { setBottomSheet } from "@/components/editor/notebook/bottom-room";
import { sendToTablet } from "@/components/editor/notebook/host";
import { useAppLocale, useT } from "@/lib/i18n/react";
import type { AccountState } from "../shared/native";
import { Conversation, readAccess, type Access, type Problem, type Turn } from "./ask";
import { choicesFor } from "./choices";
import { buildInsertion, toolDefinitions, type Built } from "./insert";
import { PartPicture } from "./PartPicture";
import { preferences, useAiPreferences } from "./preferences";
import { askSystem } from "./prompt";

export interface Selection { id: string; image: string; available: boolean }
/** Shown once on this iPad: what is sent, before the first question. */
const NOTICE_KEY = "sigma-ai-picture-notice";
/** これより小さい絵 (長い辺の画素数) は出さない。 */
const PICTURE_MIN = 24;
const INSERTED = "Added to the note by the person.";

function currentNote() {
  const note: { doc?: SigmaDocument } = {};
  window.dispatchEvent(new CustomEvent("sigma-notebook-document", { detail: note }));
  return note.doc;
}

/**
 * Asking SIGMA AI about a lasso selection, beside the page: a panel on the right in landscape, a sheet from the
 * bottom in portrait, so the selected area stays in view. It never blocks the page and closes without a trace.
 */
export function AskPanel({ selection, account, close }: { selection: Selection; account: AccountState; close(): void }) {
  const t = useT("workspace"), nameOf = useIconName();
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
  const panel = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null);
  /** A whiteboard has no body text to paste into. */
  const [board] = useState(() => !!document.querySelector(".editor-canvas .whiteboard-canvas"));
  const [settings] = useAiPreferences(actorId);
  const canInsert = !board && settings.insert !== "never";
  const [origin] = useState(() => currentNote()?.docId);
  const [tools] = useState(() => board ? [] : toolDefinitions());
  const conversation = useMemo(() => actorId
    ? new Conversation({ actorId, selection: selection.id, system: askSystem(locale), tools, changed: render,
      settings: () => {
        const value = preferences(actorId);
        const insert = board ? "never" : value.insert;
        const system = [askSystem(locale, insert !== "never"), value.instructions.trim()].filter(Boolean).join("\n\n");
        return { system, insert, history: value.history };
      } })
    : undefined, [actorId, selection.id, locale, board, tools]);
  /** What the selection seems to hold (read on the iPad): which requests to offer. */
  const [read, setRead] = useState<string>();
  useEffect(() => {
    const heard = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; text: string }>).detail;
      if (detail?.id === selection.id) setRead(detail.text);
    };
    window.addEventListener("sigma-question-text", heard);
    return () => window.removeEventListener("sigma-question-text", heard);
  }, [selection.id]);
  /** The parts each answer made with the tools, made on a copy of the note once the answer is complete. */
  const [built, setBuilt] = useState<Map<Turn, Built | "building">>(new Map());
  const [inserted, setInserted] = useState<Set<Turn>>(new Set());
  const live = useRef<Conversation | undefined>(undefined);
  useEffect(() => {
    live.current = conversation;
    return () => { live.current = undefined; conversation?.close(); };
  }, [conversation]);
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
  useEffect(() => {
    for (const turn of turns) {
      if (turn.role !== "assistant" || !turn.calls?.length || turn.status === "streaming" || built.has(turn)) continue;
      const note = currentNote();
      if (!canInsert || !note || note.docId !== origin) continue;
      setBuilt(map => new Map(map).set(turn, "building"));
      void buildInsertion(note, turn.calls).then(result => {
        if (!conversation || live.current !== conversation) return;
        // The next question tells the model what came of each call.
        turn.results = result.results;
        if (turn.autoInsert && turn.status === "done" && conversation.turns.at(-1) === turn &&
            result.insertion && result.results.every(item => !item.text.startsWith("Not made")) &&
            preferences(actorId).insert === "auto" && currentNote() === note) insert(turn, result, true);
        setBuilt(map => new Map(map).set(turn, result));
      });
    }
  });
  const insert = (turn: Turn, made: Built, automatic = false) => {
    if (!canInsert || currentNote()?.docId !== origin || inserted.has(turn)) return;
    const part = { blocks: made.insertion!.blocks, shapes: made.insertion!.shapes, assets: made.insertion!.assets, inserted: false };
    window.dispatchEvent(new CustomEvent("sigma-notebook-insert", { detail: part }));
    if (!part.inserted) return;
    turn.results = turn.results?.map(result => result.text.startsWith("Not made") ? result : { ...result, text: automatic ? "Added to the note automatically." : INSERTED });
    setInserted(done => new Set(done).add(turn));
  };
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    // A part's picture and formulas take their height only once they are in the page: the end stays in sight until
    // the panel is touched.
    const observer = new ResizeObserver(() => element.scrollTo({ top: element.scrollHeight }));
    const stop = () => observer.disconnect();
    for (const shown of [element, ...element.children]) observer.observe(shown);
    element.addEventListener("pointerdown", stop, { once: true });
    element.addEventListener("wheel", stop, { once: true, passive: true });
    return () => { stop(); element.removeEventListener("pointerdown", stop); element.removeEventListener("wheel", stop); };
  }, [last?.text, turns.length, device, built]);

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

  useLayoutEffect(() => {
    const sheet = window.matchMedia("(orientation:portrait)");
    const tell = () => setBottomSheet(sheet.matches ? window.innerHeight - panel.current!.getBoundingClientRect().top : 0);
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(panel.current!);
    return () => { observer.disconnect(); setBottomSheet(0); };
  }, []);

  return createPortal(<aside ref={panel} className="tablet-ask" role="dialog" aria-modal="false" aria-labelledby="tablet-ask-title">
    <header className="tablet-ask-head">
      <SigmaAiMark size={18}/>
      <h2 id="tablet-ask-title">{t("ipadAi.title")}</h2>
      <Menu>
        <MenuTrigger asChild><IconButton tone="ghost" label={t("ipadAi.more")}><Icon name="more"/></IconButton></MenuTrigger>
        <MenuContent align="end" className="tablet-menu">
          {selection.available && <MenuItem icon={<Icon name="aiOnDevice"/>} onSelect={() => {
            setDevice({ pending: true });
            native("answer", text.trim() || turns.findLast(turn => turn.role === "user")?.text || t("ipadAi.solve"));
          }}>{nameOf("aiOnDevice")}</MenuItem>}
          <MenuItem icon={<Icon name="shareSheet"/>} onSelect={() => native("share", text.trim() || t("ipadAi.solve"))}>{t("ipadAi.share")}</MenuItem>
        </MenuContent>
      </Menu>
      <IconButton tone="ghost" label={t("ipadAi.close")} onClick={close}><Icon name="close"/></IconButton>
    </header>
    <div className="tablet-ask-body" ref={body}>
      {picture && <img className="tablet-ask-selection" src={selection.image} alt={t("ipadAi.selection")} onLoad={event => {
        // 囲んだ範囲が点ほどしかないときは、絵を出しても読めないので出さない。
        const image = event.currentTarget;
        if (Math.max(image.naturalWidth, image.naturalHeight) < PICTURE_MIN) setPicture(false);
      }}/>}
      {turns.map((turn, index) => turn.role === "user"
        ? <AiUserBubble key={index} text={turn.text}/>
        : <section key={index} className="tablet-ask-answer" aria-label={t("ipadAi.answer")} aria-busy={turn.status === "streaming"}>
          {turn.text ? <AiStreamRenderer text={turn.text}/> : !turn.calls?.length && <p role="status" className="tablet-ask-muted"><Shimmer>{t("ipadAi.thinking")}</Shimmer></p>}
          {(turn.building || built.get(turn) === "building") && <p role="status" className="tablet-ask-muted"><Shimmer>{t("ipadAi.building")}</Shimmer></p>}
          {(() => {
            const made = built.get(turn);
            if (!canInsert || !made || made === "building") return null;
            if (!made.insertion) return <p role="status" className="tablet-ask-muted">{t("ipadAi.notMade")}</p>;
            const done = inserted.has(turn);
            return <figure className="tablet-ask-part" aria-label={t("ipadAi.part")}>
              {made.insertion.readings.length > 0 && <figcaption>
                <span>{t("ipadAi.read")}</span>
                {made.insertion.readings.map(reading => <span key={reading} className="tablet-ask-part-reading"><AiStreamRenderer text={`$${reading}$`}/></span>)}
              </figcaption>}
              {made.insertion.shapes.length > 0 && <PartPicture shapes={made.insertion.shapes} assets={made.insertion.assets} label={t("ipadAi.partPicture")}/>}
              {made.insertion.markdown.map((markdown, at) => <div key={at} className="tablet-ask-part-text"><AiStreamRenderer text={markdown}/></div>)}
              <Button tone={done ? "secondary" : "primary"} size="sm" disabled={done} onClick={() => insert(turn, made)}>
                <Icon name={done ? "check" : "insertInBody"} size={14}/>{t(done ? "ipadAi.inserted" : "ipadAi.insert")}
              </Button>
            </figure>;
          })()}
          {turn.status === "interrupted" && <p role="status" className="tablet-ask-muted">{t("ipadAi.interrupted")}</p>}
          {turn.status !== "streaming" && turn.text.trim() && <div className="tablet-ask-actions">
            {canInsert && !turn.calls?.length && <Button tone="secondary" size="sm" onClick={() => {
              window.dispatchEvent(new CustomEvent("sigma-notebook-answer", { detail: { markdown: turn.text } }));
              setPasted(index);
            }}><Icon name={pasted === index ? "check" : "insertInBody"} size={14}/>{t(pasted === index ? "ipadAi.pasted" : "ipadAi.paste")}</Button>}
            <Button tone="ghost" size="sm" onClick={() => { native("copy", turn.text); setCopied(index); }}>
              <Icon name={copied === index ? "check" : "copy"} size={14}/>{t(copied === index ? "ipadAi.copied" : "ipadAi.copy")}
            </Button>
            {turn.status === "interrupted" && index === turns.length - 1 && <Button tone="ghost" size="sm" onClick={() => conversation?.retry()}>
              <Icon name="retry" size={14}/>{t("ipadAi.retry")}</Button>}
          </div>}
        </section>)}
      {device && <section className="tablet-ask-answer" aria-label={t("ipadAi.deviceAnswer")}>
        <h3>{t("ipadAi.deviceAnswer")}</h3>
        {device.pending ? <p role="status" className="tablet-ask-muted"><Shimmer>{t("ipadAi.thinking")}</Shimmer></p> : <p className="tablet-ask-plain">{device.answer}</p>}
      </section>}
      {problem && <div className="tablet-ask-problem" role="status" data-problem={problem.problem}>
        <p>{line(problem)}</p>
        {last?.role === "user" && !busy && !lasting.includes(problem.problem) && problem.problem !== "selectionGone" &&
          <Button tone="secondary" size="sm" onClick={() => conversation?.retry()}><Icon name="retry" size={14}/>{t("ipadAi.retry")}</Button>}
      </div>}
    </div>
    {access.state !== "blocked" || !lasting.includes(access.problem) ? <footer className="tablet-ask-compose">
      {notice && turns.length === 0 && <p className="tablet-ask-muted">{t("ipadAi.notice")}</p>}
      {turns.length === 0 && <div className="tablet-ask-prompts">
        {choicesFor(read, { insert: canInsert }).map(key => <Button key={key} tone="secondary" size="sm" disabled={!canAsk} onClick={() => send(t(`ipadAi.${key}`))}>{t(`ipadAi.${key}`)}</Button>)}
      </div>}
      <ChatPromptField size="touch" value={text} onChange={setText} onSubmit={() => send(text)} onCancel={() => conversation?.stop()} busy={busy} sendDisabled={!canAsk}
        placeholder={t(turns.length ? "ipadAi.followUp" : "ipadAi.placeholder")} ariaLabel={t(turns.length ? "ipadAi.followUp" : "ipadAi.placeholder")}/>
    </footer> : null}
  </aside>, document.body);
}
