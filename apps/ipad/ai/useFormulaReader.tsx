import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FormulaRead, FormulaReader, NotRead } from "@/components/editor/notebook/handwriting";
import { Button } from "@/components/ui/Button";
import { useIconName } from "@/components/ui/Icon";
import { Inline } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { formatUsageResetTime } from "@/features/ai-edit/view/ai-usage-format";
import { useAppLocale, useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import type { Handwriting } from "../handwriting";
import { codeOf } from "../shared/material";
import { callNative, type AccountState } from "../shared/native";
import { AiAccount } from "./AiSettings";
import { askOnce } from "./ask";
import { COPIES, COPY_THIS, formulaIn } from "./formula";
import { pictureNotice } from "./preferences";

/**
 * Lets an open note read its handwriting as formulas, with SIGMA AI: the app makes a picture of the strokes and sends it
 * (`SigmaAIRelay.swift`), and the TeX comes back. `dialog` belongs on the screen with it: it asks before the first
 * picture is sent. Where the app does not reach SIGMA AI, nothing reads.
 */
export function useFormulaReader(): { formulas?: FormulaReader; dialog: ReactNode } {
  const account = useContext(AiAccount), t = useT("workspace"), common = useT("common"), nameOf = useIconName(), locale = useAppLocale();
  /** Who is signed in. After a sign-in from here it is known before the page around has heard of it. */
  const known = useRef(account);
  useLayoutEffect(() => { known.current = account; }, [account]);

  const [asked, ask] = useState<{ answer(may: boolean): void }>();
  useEffect(() => () => asked?.answer(false), [asked]);
  const allowed = useStableCallback(async () => {
    // One who is not signed in is told that first.
    if (!known.current.user || pictureNotice.seen()) return true;
    const may = await new Promise<boolean>(answer => ask({ answer }));
    ask(undefined);
    if (may) pictureNotice.keep();
    return may;
  });

  /** They have to sign in, and can do so from here. */
  const signIn = (problem: string): NotRead => ({ problem, help: { label: t("ipadShared.signIn"), async act() {
    try { known.current = await callNative<AccountState>("signIn"); }
    catch (error) { return signIn(codeOf(error) === "AUTH_CANCELLED" ? problem : t("ipadShared.signInFailed")); }
  } } });
  const read = useStableCallback(async (strokes: Handwriting["strokes"], stop: AbortSignal): Promise<FormulaRead | undefined> => {
    const actorId = known.current.user?.actorId, writing: Handwriting = { strokes };
    if (!actorId) return signIn(t("ipadFormula.signedOut"));
    const got = await askOnce(COPY_THIS, { actorId, about: { writing: JSON.stringify(writing) }, system: COPIES }, stop);
    if (!got) return undefined;
    if ("answer" in got) {
      const tex = formulaIn(got.answer);
      return tex ? { tex } : { unreadable: true };
    }
    switch (got.problem) {
      case "expired": return signIn(t("ipadFormula.expired"));
      case "proRequired": return { problem: t("ipadFormula.proRequired"), final: true };
      case "limit": return { final: true, problem: got.resetsAt ? t("ipadFormula.limit", { replace: { when: formatUsageResetTime(got.resetsAt, locale) } }) : t("ipadFormula.limitNoReset") };
      case "offline": case "rateLimited": return { problem: t(`ipadFormula.${got.problem}`) };
      default: return { problem: undefined };
    }
  });
  const formulas = useMemo(() => ({ allowed, read }), [allowed, read]);

  return { formulas: account.ai ? formulas : undefined, dialog: asked && <ModalFrame open size="sm" onDismiss={() => asked.answer(false)}>
    <ModalHeader title={nameOf("toMath")} description={t("ipadFormula.description")} onClose={() => asked.answer(false)}/>
    <ModalBody><Inline justify="end" gap="sm">
      <Button tone="secondary" onClick={() => asked.answer(false)}>{common("actions.cancel")}</Button>
      <Button tone="primary" data-modal-initial-focus onClick={() => asked.answer(true)}>{t("ipadFormula.yes")}</Button>
    </Inline></ModalBody>
  </ModalFrame> };
}
