import "katex/dist/katex.min.css";
import "mathlive/static.css";
import "@fontsource/m-plus-1p/400.css";
import "@fontsource/m-plus-1p/500.css";
import "@fontsource/m-plus-1p/700.css";
import "@fontsource/noto-sans-symbols/symbols-400.css";
import "@fontsource/noto-serif-jp/japanese-400.css";
import "@fontsource/noto-serif-jp/japanese-500.css";
import "@fontsource/noto-serif-jp/japanese-700.css";
import "@fontsource/stix-two-math/latin-400.css";
import "./globals.css";

import type { Metadata } from "next";

import { SharedLinkHandler } from "@/components/workspace/SharedLinkHandler";
import { AppDocumentLanguage } from "@/components/AppDocumentLanguage";
import { LinkConfirmationDialog } from "@/components/LinkConfirmationDialog";
import { DiagnosticsReporting } from "@/components/DiagnosticsReporting";

import { buildContentSecurityPolicyMeta } from "./content-security-policy";

export const metadata: Metadata = {
  title: "Sigma Studio",
  description: "SigmaDoc JSONを正本にする数学教材Webエディタ",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // CSP は静的 export (デスクトップ) にだけ焼き込む。`next dev` の HMR は `eval` と `ws:` を
  // 要求するので、開発サーバでは出さない。配送手段の選定理由は content-security-policy.ts。
  const csp = buildContentSecurityPolicyMeta(process.env.NEXT_PUBLIC_TARGET);
  return (
    <html lang="ja">
      {csp ? (
        <head>
          <meta content={csp.content} httpEquiv={csp.httpEquiv} />
        </head>
      ) : null}
      <body>
        <AppDocumentLanguage />
        <SharedLinkHandler />
        <LinkConfirmationDialog />
        <DiagnosticsReporting />
        {children}
      </body>
    </html>
  );
}
