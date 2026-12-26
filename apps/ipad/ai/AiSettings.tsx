import { createContext, useContext, useEffect, useState } from "react";
import { ChoiceGroup } from "@/components/ui/ChoiceGroup";
import { ICONS } from "@/components/ui/icons";
import { SettingsRow, SettingsSection } from "@/components/ui/settings";
import { TextArea } from "@/components/ui/TextField";
import { AiUsageWindows } from "@/features/ai-edit/view/AiUsageWindows";
import { AI_PROVIDER_LABELS } from "@/lib/ai/ai-providers";
import type { AiAccountUsage } from "@/lib/ai/ai-usage";
import { useT } from "@/lib/i18n/react";
import type { AccountState } from "../shared/native";
import { LoadingPart } from "../Loading";
import { readAccess, type Access } from "./ask";
import { instructionLimit, useAiPreferences, type AiPreferences } from "./preferences";

export const AiAccount = createContext<AccountState>({ configured: false, user: null });

export function AiSettings() {
  const account = useContext(AiAccount);
  return <AccountSettings key={account.user?.actorId} account={account}/>;
}

function AccountSettings({ account }: { account: AccountState }) {
  const [state, set] = useState<{ access: Access; usage?: AiAccountUsage }>({ access: { state: "checking" } });
  const [value, change] = useAiPreferences(account.user?.actorId);
  const t = useT("workspace");
  useEffect(() => {
    let active = true;
    let usage: AiAccountUsage | undefined;
    void readAccess(account, undefined, result => { usage = result; }).then(access => {
      if (active) set({ access, usage });
    });
    return () => { active = false; };
  }, [account]);
  const { access, usage } = state, problem = access.state === "blocked" && access.problem !== "limit" && access.problem;
  return <LoadingPart on={access.state === "checking"} words="確認中…">{problem ? <section role="status">{t(`ipadAi.${problem}`)}</section> : <section className="note-ai">
    <SettingsSection title="今週の使用量">
      {usage ? <AiUsageWindows usage={usage}/> : <span role="status">{t("ipadAi.limitNoReset")}</span>}
      <SettingsRow label="モデル" control={AI_PROVIDER_LABELS.sigma}/>
    </SettingsSection>
    <SettingsSection title="図・表・数式の挿入">
      <ChoiceGroup<AiPreferences["insert"]> aria-label="挿入方法" columns={3} value={value.insert} onChange={insert => change({ insert })}
        options={[{ value: "never", icon: ICONS.aiReadOnly.picture, label: "回答のみ" }, { value: "confirm", icon: ICONS.aiAsks.picture, label: "確認して挿入" }, { value: "auto", icon: ICONS.aiAlone.picture, label: "自動で挿入" }]}/>
    </SettingsSection>
    <SettingsSection title="読ませる範囲">
      <ChoiceGroup aria-label="読ませる範囲" columns={2} value={value.history ? "history" : "selection"}
        onChange={mode => change({ history: mode === "history" })}
        options={[{ value: "selection", icon: ICONS.aiSeesSelection.picture, label: "選択範囲と今回の質問" }, { value: "history", icon: ICONS.aiSeesTalk.picture, label: "この会話も含める" }]}/>
    </SettingsSection>
    <SettingsSection title="答えの書き方">
      <TextArea aria-label="答えの書き方" rows={5} maxLength={instructionLimit} value={value.instructions}
        placeholder="途中式を省かずに書いて" onChange={event => change({ instructions: event.target.value })}/>
    </SettingsSection>
  </section>}</LoadingPart>;
}
