"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Stack } from "@/components/ui/layout";
import { SettingsRow, SettingsStatus } from "@/components/ui/settings";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { Translate } from "@/lib/i18n";
import { useT } from "@/lib/i18n/react";
import type { DesktopCliUpdateAPI, DesktopCliUpdateResult } from "@/types/desktop";

import styles from "./ProviderCliUpdate.module.css";

type CliProvider = "codex" | "claude" | "gemini";

type CliUpdateMessage = {
  kind: "success" | "error" | "info";
  text: string;
};

/**
 * AI の CLI の版と「最新にする」。押すと main が CLI 自身の `update` を走らせる
 * (`electron/cli-update.ts`)。CLI が見つかっていないときは出さない (導入の案内が先)。
 */
export function ProviderCliUpdate({
  id,
  name,
  provider,
  available,
  binPath,
  disabled = false,
}: {
  id: string;
  /** 画面に出す CLI の名前 (Claude Code / Codex CLI / Antigravity CLI)。 */
  name: string;
  /** desktopAPI のどの口か。関数そのものは受け取らない (effect の依存が毎回変わらないように)。 */
  provider: CliProvider;
  available: boolean;
  /** いま使っている bin。変わったら版を読み直す。 */
  binPath: string;
  disabled?: boolean;
}) {
  const t = useT("settings");
  // どの bin を読んだ値かも持つ。bin が変わったら、読み直しが返るまで「確認中」に見せる。
  const versionKey = `${provider}:${binPath}`;
  const [readVersion, setReadVersion] = useState<{ key: string; value: string | null } | null>(null);
  // undefined は読み取り中、null は読めなかった。
  const version = readVersion?.key === versionKey ? readVersion.value : undefined;
  const [updating, setUpdating] = useState(false);
  const [message, setMessage] = useState<CliUpdateMessage | null>(null);
  const [output, setOutput] = useState("");
  const api = getCliUpdateApi(provider);

  useEffect(() => {
    const getVersion = getCliUpdateApi(provider)?.getVersion;
    if (!available || !getVersion) {
      return;
    }
    let cancelled = false;
    getVersion().then(
      (value) => {
        if (!cancelled) setReadVersion({ key: versionKey, value });
      },
      () => {
        if (!cancelled) setReadVersion({ key: versionKey, value: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [available, provider, versionKey]);

  if (!available || !api?.getVersion || !api.updateCli) {
    return null;
  }
  const updateCli = api.updateCli;

  const runUpdate = async () => {
    setUpdating(true);
    setMessage(null);
    setOutput("");
    try {
      const result = await updateCli();
      if (result.currentVersion) {
        setReadVersion({ key: versionKey, value: result.currentVersion });
      }
      setMessage(describeCliUpdateResult(result, name, t));
      setOutput(result.ok ? "" : result.output);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : t("provider.message.cliUpdateFailed", { name }) });
    } finally {
      setUpdating(false);
    }
  };

  return (
    <Stack gap="sm">
      <SettingsRow
        id={id}
        label={t("provider.cliVersion", { name })}
        description={version === undefined ? t("provider.cliVersionChecking") : version ?? t("provider.cliVersionUnknown")}
        control={(
          <Button tone="secondary" onClick={() => void runUpdate()} disabled={disabled || updating}>
            <RefreshCw size={14} />
            {updating ? t("provider.updatingCli") : t("provider.updateCli")}
          </Button>
        )}
      />
      {message && (
        <SettingsStatus tone={message.kind}>{message.text}</SettingsStatus>
      )}
      {output && (
        <Disclosure label={t("provider.cliUpdateOutput")} summary={t("provider.cliUpdateOutput")}>
          <pre className={styles.output}>{output}</pre>
        </Disclosure>
      )}
    </Stack>
  );
}

function getCliUpdateApi(provider: CliProvider): DesktopCliUpdateAPI | undefined {
  return getDesktopBridge()?.[provider];
}

export function describeCliUpdateResult(
  result: DesktopCliUpdateResult,
  name: string,
  t: Translate<"settings">,
): CliUpdateMessage {
  if (!result.ok) {
    return { kind: "error", text: result.error ?? t("provider.message.cliUpdateFailed", { name }) };
  }
  if (result.updated && result.previousVersion && result.currentVersion) {
    return {
      kind: "success",
      text: t("provider.message.cliUpdated", { name, from: result.previousVersion, to: result.currentVersion }),
    };
  }
  if (result.currentVersion) {
    return { kind: "success", text: t("provider.message.cliUpToDate", { name, version: result.currentVersion }) };
  }
  return { kind: "success", text: t("provider.message.cliUpdateFinished", { name }) };
}
