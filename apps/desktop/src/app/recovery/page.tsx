import { RendererCrashNotice } from "@/components/RendererCrashNotice";

/** 画面のプロセスが落ちた窓に、main が読み込む案内 (electron/renderer-crash-recovery.ts)。 */
export default function RecoveryPage() {
  return <RendererCrashNotice />;
}
