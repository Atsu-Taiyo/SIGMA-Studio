import type { CSSProperties, ReactNode } from "react";
import { TURN_A_MS, TurnA } from "@/components/StartupSplash";
import { Drawing, Line, NoteLogo, Pen, Sigma, TIP } from "./NoteMark";
import { penMotion } from "./pen-motion";

/**
 * The logo of sigma note is written by its own pen: the pen writes the Σ in one go and takes its place beside it, and the yellow line
 * is drawn under both. When the app starts (`turnA`) ∀ is there before, and goes as the pen comes. Otherwise the pen comes after `afterMs`.
 * Where less motion is asked for the whole logo is there by then (`--logo-still`). In both cases the end of its own motion tells when.
 */
export function PenReveal({ turnA = false, afterMs = 0 }: { turnA?: boolean; afterMs?: number }) {
  const beginMs = turnA ? TURN_A_MS - 120 : afterMs;
  const { css, logo, reveal, line, strokes, pen } = penMotion(beginMs);
  return <div className="startup-splash-stage" style={{ "--logo-in": logo, "--logo-still": `note-still ${afterMs}ms` } as CSSProperties}>
    <style href={`note-reveal-${beginMs}`} precedence="startup-splash">{css}</style>
    {turnA && <TurnA goesAt={beginMs} goneAt={beginMs + 170}/>}
    <div className="startup-splash-logo-frame">
      <NoteLogo/>
      <div className="note-reveal" style={{ animation: reveal }}>
        <span>
          <Window {...line}><Line/></Window>
          {strokes.map(stroke => <Window key={stroke.d} {...stroke}><Sigma d={stroke.d}/></Window>)}
        </span>
        <span style={{ animation: pen, transformOrigin: TIP.map(at => `${at / 10.24}%`).join(" ") }}><Drawing><Pen rim="var(--background)"/></Drawing></span>
      </div>
    </div>
  </div>;
}

/** What is seen of a drawing within an edge which moves over it (`pen-motion.ts`). */
function Window({ edge, there, back, children }: { edge: string; there: string; back: string; children: ReactNode }) {
  return <span style={{ clipPath: edge, animation: there }}><span style={{ animation: back }}><Drawing>{children}</Drawing></span></span>;
}
