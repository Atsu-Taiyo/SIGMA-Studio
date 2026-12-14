import { listOfficialTemplates } from "@/lib/official-templates";
import basics from "@/lib/runtime/browser/initial-documents/sigma-studio-basics.sigmadoc.json";
import calculatorQuestions from "@/lib/runtime/browser/initial-documents/math-test-calculator-questions.sigmadoc.json";
import { sampleDocument } from "@/lib/sample-document";
import demo from "../../public/demo/webmcp-challenge.sigmadoc.json";

const raw = String.raw;

/** Document macros a material for high school has. */
export const SCHOOL_PREAMBLE = [
  raw`\newcommand{\R}{\mathbb{R}}`, raw`\newcommand{\blankbox}[1]{\boxed{\quad}}`, raw`\newcommand{\vect}[1]{\overrightarrow{#1}}`,
  raw`\newcommand{\dint}[2]{\int_{#1}^{#2}}`, raw`\newcommand{\unit}[1]{\mathrm{#1}}`,
].join("\n");

/** Formulas as materials for high school write them. The export that hides part of a material keeps them all as TeX. */
export const SCHOOL_FORMULAS: Readonly<Record<string, readonly string[]>> = {
  "定積分の括弧": [
    raw`\left[\frac{x^3}{3}\right]_{0}^{1}`, raw`[F(x)]_0^1`, raw`[F(x)]^1_0`, raw`\left[ F(x) \right]_{a}^{b}=F(b)-F(a)`, raw`\left\lbrack\frac{x^2}{2}+x\right\rbrack_{-1}^{2}`,
    raw`\int_0^1 x^2\,dx=\left[\frac{1}{3}x^3\right]_0^1=\frac13`, raw`\int_{0}^{\pi}\sin x\,dx=\Bigl[-\cos x\Bigr]_{0}^{\pi}=2`, raw`\int_1^e\frac{1}{x}dx=[\log|x|]_1^e=1`,
    raw`\left[x\log x\right]_1^e-\int_1^e x\cdot\frac1x\,dx`, raw`\left[\frac{\left[t\right]_0^x}{2}\right]_0^1`, raw`\frac12\left[\frac{e^{2x}}{2}\right]_0^{\log2}`, raw`\pi\int_0^1\{f(x)\}^2dx=\pi\left[\frac{x^5}{5}\right]_0^1`,
    raw`\dint{0}{1}x\,dx=\left[\frac{x^2}{2}\right]_{0}^{1}`, raw`\begin{aligned}S&=\int_{\alpha}^{\beta}(x-\alpha)(\beta-x)\,dx\\&=\left[-\frac{x^3}{3}\right]_{\alpha}^{\beta}=\frac{1}{6}(\beta-\alpha)^3\end{aligned}`,
    raw`[a,b]^2`, raw`\left[0,1\right]`,
  ],
  "行列": [
    raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`, raw`\begin{pmatrix}a\\b\end{pmatrix}`, raw`A=\begin{pmatrix}a&b\\c&d\end{pmatrix},\ A^{-1}=\frac{1}{ad-bc}\begin{pmatrix}d&-b\\-c&a\end{pmatrix}`,
    raw`\begin{vmatrix}a&b\\c&d\end{vmatrix}=ad-bc`, raw`\left(\begin{array}{cc}1&0\\0&1\end{array}\right)`, raw`\left(\begin{array}{cc|c}1&2&3\\4&5&6\end{array}\right)`, raw`\begin{pmatrix}\cos\theta&-\sin\theta\\\sin\theta&\cos\theta\end{pmatrix}`,
    raw`\begin{bmatrix}\frac12&\sqrt3\\0&\sum_{k=1}^n k\end{bmatrix}`, raw`\begin{pmatrix}1\\R\end{pmatrix}\in\R^2`,
  ],
  "連立方程式": [
    raw`\begin{cases}x+y=1\\x-y=3\end{cases}`, raw`\left\{\begin{array}{l}2x+3y=7\\x-y=1\end{array}\right.`, raw`\left\{\begin{aligned}x+y&=5\\xy&=6\end{aligned}\right.`,
    raw`\begin{cases}\dfrac{x}{2}+\dfrac{y}{3}=1\\[2pt]3x-2y=0\end{cases}`, raw`\begin{cases}y=x^2\\y=2x+3\end{cases}\iff(x,y)=(-1,1),(3,9)`,
  ],
  "場合分け": [
    raw`|x|=\begin{cases}x&(x\geqq0)\\-x&(x<0)\end{cases}`, raw`f(x)=\begin{cases}\dfrac{\sin x}{x}&(x\neq0)\\1&(x=0)\end{cases}`, raw`M(a)=\begin{cases}a^2-2a+3&\left(a<\frac12\text{ のとき}\right)\\a^2+2&(a\ge\tfrac12\text{ のとき})\end{cases}`,
    raw`a_n=\begin{cases}1&(n\text{ が奇数})\\0&(n\text{ が偶数})\end{cases}`,
  ],
  "分数と根号": [
    raw`\frac{1}{2}`, raw`\dfrac{-b\pm\sqrt{b^2-4ac}}{2a}`, raw`\frac12+\frac{\sqrt3}2`, raw`\sqrt[3]{27}=3`, raw`\sqrt{2+\sqrt{3}}=\frac{\sqrt6+\sqrt2}{2}`, raw`\cfrac{1}{1+\cfrac{1}{x}}`, raw`1\frac{2}{3}`, raw`\frac{1}{\sqrt{n+1}+\sqrt{n}}`,
    raw`\left(\frac{2}{3}\right)^{n-1}`, raw`\frac{\,\frac{a}{b}\,}{\,\frac{c}{d}\,}`, raw`x^{\frac{2}{3}}=\sqrt[3]{x^2}`,
  ],
  "ベクトル": [
    raw`\vec{a}\cdot\vec{b}=|\vec{a}||\vec{b}|\cos\theta`, raw`\overrightarrow{\mathrm{OP}}=(1-t)\overrightarrow{\mathrm{OA}}+t\overrightarrow{\mathrm{OB}}`, raw`\left|\vec{a}+2\vec{b}\right|^2`, raw`\vect{\mathrm{AB}}=\vect{\mathrm{OB}}-\vect{\mathrm{OA}}`,
    raw`\vec{p}=\begin{pmatrix}1\\2\\3\end{pmatrix}`, raw`\vv{AB}\perp\vv{CD}`, raw`\vv {a}+\vv b`, raw`\vec{0}`, raw`\boldsymbol{v}`,
  ],
  "括弧": [
    raw`\left(x+\frac{1}{x}\right)^2`, raw`\left\{\frac{1}{2}n(n+1)\right\}^2`, raw`\left|\frac{x-1}{2}\right|\leqq1`, raw`\left.\frac{dy}{dx}\right|_{x=1}`, raw`\left\lfloor\frac{n}{2}\right\rfloor`, raw`\bigl(a+b\bigr)\Bigl(\frac12\Bigr)`, raw`\{a_n\}`, raw`0<x\leqq\frac{\pi}{2}`,
    raw`\left(a,\ b\right]`,
  ],
  "総和と極限": [
    raw`\sum_{k=1}^{n}k^2=\frac{1}{6}n(n+1)(2n+1)`, raw`\lim_{n\to\infty}\left(1+\frac1n\right)^n=e`, raw`\lim_{x\to+0}x\log x=0`, raw`\lim_{h\to0}\frac{f(a+h)-f(a)}{h}=f'(a)`, raw`\displaystyle\lim_{n\to\infty}\sum_{k=1}^{n}\frac1n f\!\left(\frac kn\right)`,
    raw`a_n\to0`, raw`\sum\limits_{k=1}^{\infty}ar^{k-1}=\frac{a}{1-r}\quad(|r|<1)`, raw`\prod_{k=1}^n a_k`, raw`\underset{n\to\infty}{\lim}a_n`, raw`\max_{0\le x\le1}f(x)`,
  ],
  "空欄の枠": [
    raw`\boxed{\quad}`, raw`\boxed{\text{ア}}`, raw`\boxed{\ \text{ア}\ }+\boxed{\text{イウ}}`, raw`\kyoutsuuchoice{ア}`, raw`\frac{\kyoutsuuchoice{アイ}}{\kyoutsuuchoice{ウ}}`, raw`\blankbox{12}+1`, raw`\boxed{}`, raw`\boxed{\qquad}=x`, raw`\doubleboxed{\text{エ}}`, raw`\boxed{x=3}`,
    raw`\kyoutsuuchoice{}`, raw`x=\doubleboxed{}`, raw`\underset{(1)}{\boxed{\quad}}+\underset{(2)}{\kyoutsuuchoice{\quad}}`, raw`\sqrt{\boxed{\text{オ}}}`, raw`\underline{\qquad\qquad}`,
  ],
  "図形と集合と確率": [
    raw`\overset{\frown}{AB}`, raw`\overset{\frown}{\mathrm{AB}}=2\pi r\times\frac{\theta}{360}`, raw`\triangle\mathrm{ABC}\equiv\triangle\mathrm{DEF}`, raw`\angle\mathrm{BAC}=60^\circ`, raw`\triangle ABC\backsim\triangle DEF`, raw`\mathrm{AB}\parallel\mathrm{CD}`, raw`\overline{A\cup B}=\overline{A}\cap\overline{B}`,
    raw`{}_n\mathrm{C}_r=\frac{n!}{r!(n-r)!}`, raw`{}_{5}\mathrm{P}_{2}`, raw`_nC_r`, raw`\binom{n}{r}`, raw`A=\{x\mid x\in\R,\ x>0\}`, raw`P_A(B)=\frac{P(A\cap B)}{P(A)}`, raw`\overline{z}`, raw`x\in\mathbb{Z}`,
  ],
  "指数・対数・三角比": [
    raw`2^{x+1}=8`, raw`\log_{2}8=3`, raw`\log_a b=\frac{\log_c b}{\log_c a}`, raw`\sin^2\theta+\cos^2\theta=1`, raw`\tan\theta=\frac{\sin\theta}{\cos\theta}`, raw`\sin(\alpha+\beta)=\sin\alpha\cos\beta+\cos\alpha\sin\beta`, raw`y=\sin\left(2x+\frac{\pi}{3}\right)`, raw`e^{i\theta}`, raw`10^{-3}`,
  ],
  "微分・積分と式変形": [
    raw`f''(x)`, raw`\frac{d}{dx}\left(x^n\right)=nx^{n-1}`, raw`\frac{d^2y}{dx^2}`, raw`\int f(x)\,dx=F(x)+C`, raw`\int_0^{\frac{\pi}{2}}\sin^n x\,dx`, raw`\begin{aligned}x^2-5x+6&=0\\(x-2)(x-3)&=0\\x&=2,3\end{aligned}`, raw`\therefore x=2`, raw`a\equiv b\pmod{m}`, raw`x=1\text{ のとき }y=2`,
    raw`\underbrace{1+1+\cdots+1}_{n\text{ 個}}=n`, raw`\begin{array}{c|ccc}x&\cdots&0&\cdots\\\hline f'(x)&-&0&+\\\hline f(x)&\searrow&1&\nearrow\end{array}`, raw`x^2+y^2=r^2`, raw`1.5\times10^{3}\,\unit{m/s}`, raw`v=v_0+at`, raw`\fallingdotseq3.14`,
  ],
};

function formulasOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(formulasOf);
  if (!value || typeof value !== "object") return [];
  const { type, tex } = value as { type?: unknown; tex?: unknown };
  return type === "mathInline" && typeof tex === "string" ? [tex] : Object.values(value).flatMap(formulasOf);
}

/** Every formula of the materials the app ships: the official templates, the first materials, the sample and the public demo. */
export const officialFormulas = (): string[] =>
  [...new Set(formulasOf([listOfficialTemplates(), basics, calculatorQuestions, sampleDocument, demo]))].filter((tex) => tex.trim());
