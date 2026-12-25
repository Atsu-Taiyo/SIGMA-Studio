import type { ReactNode } from "react";

/** The Σ of the app icon, or a stroke of it (`pen-motion.ts`). */
export function Sigma({ d = "M779 316 C783 278 777 265 750 264 C656 259 505 277 389 302 C451 374 511 429 572 473 C603 496 600 530 570 550 C496 598 414 666 356 726 C489 699 637 687 739 687 Q784 687 829 700 Q848 706 828 713 C648 729 420 776 269 822 C217 838 178 789 211 741 C270 656 372 565 463 501 C418 457 340 383 281 309 C252 272 265 228 315 218 C480 187 623 181 765 187 C838 190 861 233 812 320 C794 350 777 345 779 316 Z" }: { d?: string }) {
  return <path transform="translate(-70 -90) scale(1.026 1.167)" d={d}/>;
}
/** Where the pen beside it has its tip. */
export const TIP = [801, 688] as const;
/** The pen. With a `rim` of the color of the ground it is seen on its own ink too. */
export function Pen({ rim }: { rim?: string }) {
  return <g transform={`translate(${TIP.join(" ")}) rotate(15) scale(0.856 0.88)`}>
    {rim && <path fill={rim} d="M0 0 C-30 -44 -71 -142 -72 -222 L-77 -461 A77 77 0 0 1 77 -461 L72 -222 C71 -142 30 -44 0 0 Z"/>}
    <path d="M0 0 C-19 -46 -54 -142 -55 -222 L-60 -461 A60 60 0 0 1 60 -461 L55 -222 C54 -142 19 -46 0 0 Z"/>
  </g>;
}
/** The yellow line under both. */
export function Line() {
  return <path fill="#FFDA45" transform="translate(-56 739.737) scale(1.1274725274725275 1.084) translate(-45 -688)" d="M212 738 Q526 712 849 689 L813 799 Q490 817 176 837 Z"/>;
}

/** The mark of sigma note, a Σ with a pen, in the color of the words around it. */
export function NoteMark({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="71 29 938 938" fill="currentColor" aria-hidden="true"><Sigma/><Pen/></svg>;
}

/** What is drawn on the ground of the app icon, which is 1024 wide and high. */
export function Drawing({ children }: { children: ReactNode }) {
  return <svg viewBox="0 0 1024 1024" fill="#141414" aria-hidden="true">{children}</svg>;
}

/** The app icon without its ground, in its own place and colors: the logo while the app loads. */
export function NoteLogo() {
  return <span className="startup-splash-logo"><Drawing><Line/><Sigma/><Pen/></Drawing></span>;
}
