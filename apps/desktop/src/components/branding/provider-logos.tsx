import { useId } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Terminal } from "lucide-react";

import { SIGMA_MARK_PATH } from "./SigmaMark";

interface ProviderMarkProps {
  size?: number;
  className?: string;
}

function markStyle(size: number): CSSProperties {
  return { width: size, height: size, display: "block", flex: "0 0 auto" };
}

const OPENAI_MARK_D =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";

const CLAUDE_MARK_D =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

export function OpenAiMark({ size = 18, className }: ProviderMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={markStyle(size)}
    >
      <path d={OPENAI_MARK_D} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

export function ClaudeMark({ size = 16, className }: ProviderMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={markStyle(size)}
    >
      <path d={CLAUDE_MARK_D} fill="#D97757" fillRule="evenodd" />
    </svg>
  );
}

const ANTIGRAVITY_MARK_D =
  "M19.69 20.46c1.02.77 2.55.26 1.15-1.15C16.64 15.24 17.53 4.05 12.32 4.05S8 15.24 3.8 19.31c-1.53 1.53.13 1.91 1.15 1.15 3.95-2.67 3.69-7.38 7.38-7.38s3.43 4.71 7.38 7.38z";

// These gradients are identical for every instance of their respective mark,
// so deterministic ids avoid hydration mismatches when the desktop-only AI UI
// changes the surrounding component tree between SSR and hydration.
const ANTIGRAVITY_GRADIENT_ID = "sigma-antigravity-mark-gradient";
const GEMINI_GRADIENT_ID = "sigma-gemini-mark-gradient";

const GEMINI_MARK_D =
  "M20.71 10.72c-1.85-.8-3.47-1.89-4.86-3.28-1.39-1.39-2.48-3.01-3.28-4.86-.31-.71-.55-1.44-.74-2.19A.59.59 0 0 0 11.29 0a.59.59 0 0 0-.53.39c-.19.75-.44 1.48-.74 2.19-.8 1.85-1.89 3.47-3.28 4.86-1.39 1.39-3.01 2.48-4.86 3.28-.71.31-1.44.55-2.19.74a.59.59 0 0 0-.39.53c0 .27.16.5.39.53.75.19 1.48.44 2.19.74 1.85.8 3.47 1.89 4.86 3.28 1.39 1.39 2.48 3.01 3.28 4.86.31.71.55 1.44.74 2.19.06.23.28.39.53.39s.47-.16.53-.39c.19-.75.44-1.48.74-2.19.8-1.85 1.89-3.47 3.28-4.86 1.39-1.39 3.01-2.48 4.86-3.28.71-.31 1.44-.55 2.19-.74.23-.06.39-.28.39-.53a.59.59 0 0 0-.39-.53c-.75-.19-1.48-.44-2.19-.74z";

export function AntigravityMark({ size = 16, className }: ProviderMarkProps) {
  // グラデーションの id はロゴごとに変える。同じ id を共有すると、先に置かれたロゴが
  // 表示されていない場所 (閉じたタブなど) にあるとき、後のロゴの塗りまで消える。
  const gradientId = `${ANTIGRAVITY_GRADIENT_ID}-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={markStyle(size)}
    >
      <defs>
        <linearGradient id={gradientId} x1="4.2" y1="20.8" x2="20.6" y2="4.6" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#34A853" />
          <stop offset="0.34" stopColor="#FBBC04" />
          <stop offset="0.67" stopColor="#EA4335" />
          <stop offset="1" stopColor="#4285F4" />
        </linearGradient>
      </defs>
      <path d={ANTIGRAVITY_MARK_D} fill={`url(#${gradientId})`} />
    </svg>
  );
}

export function GeminiMark({ size = 16, className }: ProviderMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={markStyle(size)}
    >
      <defs>
        <linearGradient id={GEMINI_GRADIENT_ID} x1="4.2" y1="17.7" x2="19.3" y2="5" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#4893FC" />
          <stop offset="0.27" stopColor="#4893FC" />
          <stop offset="0.78" stopColor="#969DFF" />
          <stop offset="1" stopColor="#BD99FE" />
        </linearGradient>
      </defs>
      <path d={GEMINI_MARK_D} fill={`url(#${GEMINI_GRADIENT_ID})`} transform="translate(0.7)" />
    </svg>
  );
}

// AIプロバイダからロゴ要素を描く共通ヘルパー。外部AIの提案にはターミナルの印を使う。
// chatgpt はロゴ上 OpenAI 扱い。コンポーネント参照ではなく要素を直接返す
// (レンダー中にコンポーネントを都度生成すると react-hooks/static-components に抵触するため)。
/** 内蔵AI (SIGMA AI) の印。アプリアイコンと同じ Σ を、タイル無しの単色で描く。 */
export function SigmaAiMark({ size = 16, className }: ProviderMarkProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="180 179 649 643" className={className} aria-hidden="true">
      <path d={SIGMA_MARK_PATH} fill="currentColor" />
    </svg>
  );
}

export function renderProviderMark(
  provider: "claude" | "chatgpt" | "antigravity" | "sigma" | "external",
  props?: ProviderMarkProps,
): ReactElement {
  switch (provider) {
    case "external":
      return <Terminal {...props} aria-hidden="true" />;
    case "sigma":
      return <SigmaAiMark {...props} />;
    case "claude":
      return <ClaudeMark {...props} />;
    case "antigravity":
      return <AntigravityMark {...props} />;
    case "chatgpt":
      return <OpenAiMark {...props} />;
  }
}

/**
 * Some runtimes (notably Antigravity) expose models from several companies.
 * Pick the mark from the selected model family instead of assuming every
 * Antigravity model is Gemini. Unknown names deliberately fall back to the
 * runtime/provider mark.
 */
export function renderModelMark(
  model: string,
  provider: "claude" | "chatgpt" | "antigravity" | "sigma",
  props?: ProviderMarkProps,
): ReactElement {
  // 内蔵AIは中で使うモデルの会社ではなく、SIGMA AI として見せる。
  if (provider === "sigma") {
    return <SigmaAiMark {...props} />;
  }
  const normalized = model.trim().toLowerCase();
  if (normalized.includes("gemini")) {
    return <GeminiMark {...props} />;
  }
  if (
    normalized.includes("claude") ||
    /^(fable|opus|sonnet|haiku)(\b|$)/.test(normalized)
  ) {
    return <ClaudeMark {...props} />;
  }
  if (
    normalized.includes("openai") ||
    normalized.includes("codex") ||
    normalized.startsWith("gpt") ||
    /^o\d/.test(normalized)
  ) {
    return <OpenAiMark {...props} />;
  }
  return renderProviderMark(provider, props);
}
