import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { saysSomething } from "@/components/editor/notebook/answers";
import type { AnswerOnPaper, HandwrittenAnswer, NamedProblem } from "@/components/editor/notebook/grading";
import { sendToTablet } from "@/components/editor/notebook/host";
import { Button, IconButton } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icons";
import { Inline } from "@/components/ui/layout";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/Menu";
import { Shimmer } from "@/components/ui/Shimmer";
import { AiStreamRenderer } from "@/features/ai-edit/view/AiStreamRenderer";
import { formatUsageResetTime } from "@/features/ai-edit/view/ai-usage-format";
import { blocksLines } from "@/features/chatgpt-app/material-text";
import { useAppLocale, useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import type { Handwriting } from "../handwriting";
import { AiPanel } from "./AiPanel";
import { askOnce, type Problem } from "./ask";
import { gradingQuestion, gradingRules, markAnswer, STAGES, stageOf, type Finding, type Marking, type Result, type Stage } from "./grade";
import { gradeNotice } from "./preferences";
import { useSigmaAccount } from "./useSigmaAccount";

type Now =
  /** They are asked to which problem it is an answer. */
  | { is: "which" }
  /** They are told what is sent, before the first time. */
  | { is: "notice" }
  | { is: "busy"; stage: Stage | "onceMore" }
  | { is: "marked" }
  | { is: "blocked"; why: string; help?: "signIn" | "again" };

/** What goes with the question: the strokes of all rows, and how many of them each row has. */
const picturesOf = ({ rows, picture }: HandwrittenAnswer) => {
  const writing: Handwriting = { strokes: rows.flatMap(row => row.strokes), rows: rows.map(row => row.strokes.length) };
  return { writing: JSON.stringify(writing), ...(picture && { selection: picture }) };
};
/** The rows to look at again, counted from 0. */
const wrongRows = ({ findings }: Marking) => [...new Set(findings.flatMap(({ row }) => row ? [row - 1] : []))];

/**
 * What SIGMA AI finds in an answer which was written by hand: whether it is right, and in which rows it goes wrong. The
 * paper lies beside it, so that one sees both, corrects it there, and has it graded again.
 */
export function GradePanel({ answer: first, paper, gone }: { answer: HandwrittenAnswer; paper: AnswerOnPaper; gone(): void }) {
  const t = useT("workspace"), common = useT("common"), locale = useAppLocale(), account = useSigmaAccount();
  const [answer, setAnswer] = useState(first), [now, show] = useState<Now>({ is: "busy", stage: "reading" });
  /** What came of it last. It is still there when somebody calls off the next one. */
  const [marked, setMarked] = useState<{ answer: HandwrittenAnswer; marking: Marking }>();
  const stopper = useRef<AbortController>(undefined), said = useRef(false);
  /** Nothing comes any more of what was going on. */
  const anew = () => { stopper.current?.abort(); return (stopper.current = new AbortController()).signal; };

  const blocked = (problem: Problem, resetsAt?: number): Now => {
    switch (problem) {
      case "signedOut": case "expired": return { is: "blocked", why: t(`ipadGrade.${problem}`), help: "signIn" };
      case "proRequired": return { is: "blocked", why: t("ipadGrade.proRequired") };
      case "unavailable": return { is: "blocked", why: t("ipadAi.unavailable") };
      case "limit": return { is: "blocked", why: resetsAt ? t("ipadGrade.limit", { replace: { when: formatUsageResetTime(resetsAt, locale) } }) : t("ipadGrade.limitNoReset") };
      case "offline": case "rateLimited": return { is: "blocked", why: t(`ipadGrade.${problem}`), help: "again" };
      default: return { is: "blocked", why: t("ipadGrade.failed"), help: "again" };
    }
  };
  const look = useStableCallback(async (answer: HandwrittenAnswer, signal: AbortSignal) => {
    const actorId = account.actorId();
    // One who is not signed in is told that first.
    if (!actorId) { show(blocked("signedOut")); return; }
    if (!answer.problem && answer.problems?.length && !said.current) { show({ is: "which" }); return; }
    if (!gradeNotice.seen()) { show({ is: "notice" }); return; }
    const busy = (stage: Stage | "onceMore") => { if (!signal.aborted) show(was => was.is === "busy" && was.stage === stage ? was : { is: "busy", stage }); };
    const stages: Stage[] = [], question = gradingQuestion(answer), about = picturesOf(answer);
    busy("reading");
    const marking = await markAnswer(answer.rows.length, () => {
      const at = stages.push("reading") - 1;
      return askOnce(question, { actorId, about, system: gradingRules(locale), long: true }, signal, text => {
        stages[at] = stageOf(text);
        // Two look at once: what is said is how far both are.
        if (at < 2) busy(STAGES[Math.min(...stages.map(stage => STAGES.indexOf(stage)))]);
      });
    }, () => busy("onceMore"));
    if (signal.aborted) return;
    // The account it was asked with has gone meanwhile.
    if (!marking) { show(blocked("expired")); return; }
    if ("state" in marking) { show(blocked(marking.problem, marking.resetsAt)); return; }
    setMarked({ answer, marking });
    show({ is: "marked" });
    const wrong = wrongRows(marking);
    paper.mark(answer, wrong);
    if (wrong.length) paper.show(answer, wrong[0]);
  });
  const begin = useStableCallback((answer: HandwrittenAnswer) => { void look(answer, anew()); });
  /** As it is written now. `to`: they have said to which problem it is an answer. */
  const again = async (to?: NamedProblem | "none") => {
    const signal = anew();
    if (to) said.current = true;
    paper.mark(answer, []);
    show({ is: "busy", stage: "reading" });
    const next = await paper.again(to);
    if (signal.aborted) return;
    if (typeof next === "string") { show({ is: "blocked", why: next, help: "again" }); return; }
    setAnswer(next);
    await look(next, signal);
  };
  const signIn = async () => {
    const why = await account.signIn();
    if (why === "failed") show({ is: "blocked", why: t("ipadShared.signInFailed"), help: "signIn" });
    else if (!why) begin(answer);
  };

  const latest = useRef({ answer, paper });
  useLayoutEffect(() => { latest.current = { answer, paper }; });
  // Once for each answer: `useGrader` gives every one a panel of its own.
  useEffect(() => {
    begin(first);
    return () => {
      stopper.current?.abort();
      const { answer, paper } = latest.current;
      paper.mark(answer, []);
      if (answer.picture) sendToTablet({ action: "questionAction", operation: "close", id: answer.picture });
    };
  }, []);

  const close = () => paper.makeRoom(() => flushSync(gone));
  const cancel = () => {
    anew();
    if (!marked) { close(); return; }
    show({ is: "marked" });
    paper.mark(marked.answer, wrongRows(marked.marking));
  };

  const { problem, problems } = answer, solution = now.is === "marked" && saysSomething(problem?.node.solution) && blocksLines(problem!.node.solution).join("\n");
  const cancelButton = <Button tone="secondary" onClick={cancel}>{common("actions.cancel")}</Button>;
  const againButton = <Button tone={now.is === "marked" && marked?.marking.result === "correct" ? "secondary" : "primary"} onClick={() => void again()}><Icon name="retry" size={14}/>{t("ipadGrade.again")}</Button>;
  const footer = now.is === "busy" || now.is === "which" ? cancelButton
    : now.is === "notice" ? <>{cancelButton}<Button tone="primary" onClick={() => { gradeNotice.keep(); begin(answer); }}>{t("ipadGrade.start")}</Button></>
    : now.is === "marked" || now.help === "again" ? againButton
    : now.help === "signIn" ? <Button tone="primary" onClick={() => void signIn()}>{t("ipadShared.signIn")}</Button> : undefined;

  return <AiPanel beside title={problem ? t("ipadGrade.title", { replace: { name: problem.name } }) : t("ipadGrade.titlePlain")} close={close}
    menu={!!problems?.length && now.is !== "which" && <Menu>
      <MenuTrigger asChild><IconButton tone="ghost" label={t("ipadAi.more")}><Icon name="more"/></IconButton></MenuTrigger>
      <MenuContent align="end" className="tablet-menu">
        <MenuItem icon={<Icon name="problem"/>} onSelect={() => { anew(); show({ is: "which" }); }}>{t("ipadGrade.change")}</MenuItem>
      </MenuContent>
    </Menu>}
    footer={footer && <Inline justify="end" gap="sm">{footer}</Inline>}>
    {/* It stays while what it says changes, so that it is read out. */}
    <div role="status" className="tablet-grade-said">
      {now.is === "busy" && <p className="tablet-ask-muted"><Shimmer>{t(`ipadGrade.${now.stage}`)}</Shimmer></p>}
      {now.is === "notice" && <p className="tablet-ask-muted">{t("ipadGrade.notice")}</p>}
      {now.is === "blocked" && <div className="tablet-ask-problem"><p>{now.why}</p></div>}
      {now.is === "which" && <p className="tablet-grade-question">{t("ipadGrade.which")}</p>}
      {now.is === "marked" && <Verdict marking={marked!.marking}/>}
    </div>
    {now.is === "which" && <ul className="tablet-grade-problems">
      {problems!.map(one => <li key={one.node.id}><Button tone="ghost" aria-pressed={one.node.id === problem?.node.id} onClick={() => void again(one)}>
        <strong>{one.name}</strong><AiStreamRenderer text={blocksLines([...one.node.lead, ...one.node.prompt])[0] ?? ""}/>
      </Button></li>)}
      <li><Button tone="ghost" onClick={() => void again("none")}>{t("ipadGrade.other")}</Button></li>
    </ul>}
    {now.is === "marked" && <>
      {marked!.marking.findings.length > 0 && <ol className="tablet-grade-findings">{marked!.marking.findings.map((finding, i) =>
        <FindingItem key={i} finding={finding} text={finding.row ? marked!.marking.rows[finding.row - 1].text : ""} show={() => paper.show(marked!.answer, finding.row! - 1)}/>)}</ol>}
      <div className="tablet-grade-more">
        <ReadRows marking={marked!.marking}/>
        {solution && <Disclosure label={t("ipadGrade.solution")} summary={t("ipadGrade.solution")}><AiStreamRenderer text={solution}/></Disclosure>}
      </div>
    </>}
  </AiPanel>;
}

const VERDICTS: Record<Result, IconName> = { correct: "gradeCorrect", gap: "gradeGap", wrong: "gradeWrong", unfinished: "gradeUnfinished", unreadable: "notFound" };

/** Whether it is right, in a few words, and how far it is. */
function Verdict({ marking: { result, summary, rows, findings, unsure, problem } }: { marking: Marking }) {
  const t = useT("workspace"), wrong = result === "wrong" && findings[0]?.row, unread = result === "unreadable" && rows.findIndex(({ state }) => state === "UNREADABLE") + 1;
  return <>
    <h3 className="tablet-grade-verdict" data-result={result}><Icon name={VERDICTS[result]} size={18}/>
      <span>{wrong ? t("ipadGrade.wrongAt", { replace: { row: wrong } }) : unread ? t("ipadGrade.unreadableAt", { replace: { row: unread } }) : t(`ipadGrade.${result}`)}</span></h3>
    <AiStreamRenderer text={summary}/>
    {unsure && <p className="tablet-ask-muted">{t("ipadGrade.unsure")}</p>}
    {problem && <div className="tablet-ask-muted"><span>{t("ipadGrade.problem")}</span><AiStreamRenderer text={problem}/></div>}
  </>;
}

/** One thing to put right: in which row, what is the matter there, and how to go on. The right formula is only shown when somebody asks for it. */
function FindingItem({ finding: { row, kind, what, why, hint, fix }, text, show }: { finding: Finding; text: string; show(): void }) {
  const t = useT("workspace");
  return <li>
    <Inline gap="sm">
      {row ? <Button size="sm" className="tablet-grade-at" onClick={show}>{t("ipadGrade.row", { replace: { row } })}</Button> : <strong>{t("ipadGrade.whole")}</strong>}
      <span className="tablet-ask-muted">{t(`ipadGrade.kinds.${kind}`)}</span>
    </Inline>
    {text && <AiStreamRenderer className="tablet-grade-row" text={text}/>}
    <AiStreamRenderer text={what}/>
    {why && <AiStreamRenderer text={why}/>}
    {hint && <div className="tablet-grade-hint"><strong>{t("ipadGrade.hint")}</strong><AiStreamRenderer text={hint}/></div>}
    {fix && <Disclosure label={t("ipadGrade.fix")} summary={t("ipadGrade.fix")}><AiStreamRenderer className="tablet-grade-row" text={fix}/></Disclosure>}
  </li>;
}

const STATES = { OK: "gradeCorrect", NG: "gradeWrong", CARRIED: "gradeGap" } as const satisfies Record<string, IconName>;
/** Each row as it was read, so that one sees where that went wrong. */
function ReadRows({ marking: { rows, result } }: { marking: Marking }) {
  const t = useT("workspace");
  return <Disclosure label={t("ipadGrade.rows")} summary={t("ipadGrade.rows")} defaultOpen={result === "unreadable" && rows.some(({ text }) => text)}>
    <ol className="tablet-grade-rows">{rows.map(({ text, state }, i) => <li key={i} data-state={state}>
      <AiStreamRenderer text={text}/>
      {state && <small>{state in STATES && <Icon name={STATES[state as keyof typeof STATES]} size={14}/>}{t(`ipadGrade.rowStates.${state}`)}</small>}
    </li>)}</ol>
  </Disclosure>;
}
