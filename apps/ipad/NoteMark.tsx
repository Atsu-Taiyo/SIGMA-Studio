import type { SplashLogo } from "@/components/StartupSplash";

/** The Σ and the pen, as the app icon has them. */
const SHAPES = <>
  <path transform="translate(-70 -90) scale(1.026 1.167)" d="M779 316 C783 278 777 265 750 264 C656 259 505 277 389 302 C451 374 511 429 572 473 C603 496 600 530 570 550 C496 598 414 666 356 726 C489 699 637 687 739 687 Q784 687 829 700 Q848 706 828 713 C648 729 420 776 269 822 C217 838 178 789 211 741 C270 656 372 565 463 501 C418 457 340 383 281 309 C252 272 265 228 315 218 C480 187 623 181 765 187 C838 190 861 233 812 320 C794 350 777 345 779 316 Z"/>
  <path transform="translate(801 688) rotate(15) scale(0.856 0.88)" d="M0 0 C-19 -46 -54 -142 -55 -222 L-60 -461 A60 60 0 0 1 60 -461 L55 -222 C54 -142 19 -46 0 0 Z"/>
</>;

/** The mark of sigma note, a Σ with a pen, in the color of the words around it. */
export function NoteMark({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="71 29 938 938" fill="currentColor" aria-hidden="true">{SHAPES}</svg>;
}

/**
 * The app icon without its ground, in its own place and colors: the logo while the app loads (`LogoReveal`). The first two strokes
 * write the Σ and the pen, and the third one draws the line under them, as a marker does.
 */
export const NoteLogo: SplashLogo = ({ className, ref, stroke }) => <span className={className} ref={ref}>
  <svg viewBox="0 0 1024 1024" fill="#141414" aria-hidden="true">
    {(!stroke || stroke === "third") && <path fill="#FFDA45" transform="translate(-56 739.737) scale(1.1274725274725275 1.084) translate(-45 -688)" d="M212 738 Q526 712 849 689 L813 799 Q490 817 176 837 Z"/>}
    {SHAPES}
  </svg>
</span>;
// The whole line is under the third stroke.
NoteLogo.lifts = { third: .08 };
