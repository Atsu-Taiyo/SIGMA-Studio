// Fixes MathLive 0.111.4 in place, for every surface that draws or edits math (editor, PDF, viewer, web, iPad).
//
// 1. `\rule[raise]`: the optional argument (`[raise:value]`) is read in a loop that ends only at `]`.
//    A token no value starts with (`\rule[\answer]{1em}{1em}`, `\rule[{`) is left unread, and the loop never
//    ends: the editor that draws such a formula stops responding. The patch skips that token.
//    Remove it once MathLive's `scanOptionalArgument` moves past a token `scanValue` leaves.
// 2. Scripts to the left of a symbol (`={}_{2n}\mathrm{C}_n`): MathLive ignores a script without a base when
//    it spaces symbols, so the space after `=`, `-` or a fraction fell between the script and its C.
//    The patch puts that space before the script, and drops the script's right margin (TeX's \scriptspace)
//    before the symbol. Remove it once MathLive's `applyInterBoxSpacing` does so.
import { createHash } from "node:crypto";
import { globSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.111.4";

/**
 * A method of MathLive's `SubsupAtom`: do these scripts belong to the symbol after them?
 *
 * - `{}_nC`, `{}^{14}_6C`: nothing before the scripts can own them (start of a group, `=`, `+`, `(`, `,`).
 * - `3{}_nC`, `\frac12{}_nC`: the empty base may also follow its owner (MathLive writes `x{}_2` for a
 *   subscript typed after x), so only a subscript before a capital letter counts, and `[x]{}_0^1` never does.
 * - `=_nC_r` (the app's own nCr button writes no `{}`) and `\log{}_nC_r`: only C, P, H or Π with a subscript.
 */
const OWNS_NEXT_SYMBOL = `sigmaIsPrescript(){
const s=this.siblings,i=s.indexOf(this),
hollow=(a)=>a.type==="first"||a.type==="group"&&!(a.body||[]).some((b)=>b.type!=="first"),
letter=(a)=>{if(a.type==="group"){const b=(a.body||[]).filter((c)=>c.type!=="first");return b.length===1?letter(b[0]):""}return/^(mord|text)$/.test(a.type)&&typeof a.value==="string"?a.value:""};
if(i<1)return false;
let n=i+1,p=i-1;
while(n<s.length&&(hollow(s[n])||s[n].type==="subsup"&&hollow(s[n-1])))n++;
const next=s[n];
if(!next||/^(mbin|mrel|mpunct|mclose|space|spacing|subsup)$/.test(next.type))return false;
const after=s[n+1],counted=/^[CPH\\u03a0]$/.test(letter(next))&&!!after&&after.type==="subsup"&&!!after.subscript;
if(!hollow(s[p]))return n===i+1&&counted&&!!this.subscript&&!this.superscript&&/^(mbin|mrel|mopen|mpunct|genfrac)$/.test(s[p].type);
while(p>0&&(hollow(s[p])||s[p].type==="subsup"&&hollow(s[p-1])))p--;
const before=s[p];
if(hollow(before)||/^(mbin|mrel|mopen|mpunct|space|spacing)$/.test(before.type))return true;
if(!this.subscript||!!this.superscript&&/^(mclose|leftright)$/.test(before.type))return false;
return/^(mop|operator|extensible-symbol)$/.test(before.type)?counted:/^[A-Z\\u0393-\\u03a9]$/.test(letter(next))}`.replaceAll("\n", "");

const READABLE = [
  {
    source: 'else if (argType === "value") result = this.scanValue();',
    patched: 'else if (argType === "value") { const sigmaStart = this.index; result = this.scanValue(); if (result === null && this.index === sigmaStart) this.get(); }',
  },
  {
    source: /return this\.attachSupsub\(context, \{\s+base: phantom,\s+isCharacterBox: leftSibling\.isCharacterBox\(\),[^}]+type: "ignore"\s+\}\);\s+\}/,
    patched: `const sigmaPrescript = this.sigmaIsPrescript(); const sigmaBox = this.attachSupsub(context, { base: phantom, isCharacterBox: leftSibling.isCharacterBox(), type: "ignore", sigmaPrescript }); sigmaBox.sigmaPrescript = sigmaPrescript; return sigmaBox; } ${OWNS_NEXT_SYMBOL}`,
  },
  {
    source: /marginRight: scriptspace,(\s+marginLeft: this\.isCharacterBox\(\))/,
    patched: "marginRight: options.sigmaPrescript ? 0 : scriptspace,$1",
  },
  ...["thin", "med", "thick"].map((space, index) => ({
    source: `if (hskip === ${index + 3}) addSkipBefore(cur, ${space});`,
    patched: `if (hskip === ${index + 3}) addSkipBefore(prev.sigmaPrescripts || cur, ${space});`,
  })),
  {
    source: 'else if (cur.type === "ignore") traverseBoxes(cur.children, f);',
    patched: 'else if (cur.type === "ignore") { if (prev && cur.sigmaPrescript && !prev.sigmaPrescripts) prev.sigmaPrescripts = cur; traverseBoxes(cur.children, f); }',
  },
];
// Minified names differ between the bundles, so they are read from the source.
const MINIFIED = [
  {
    source: 'else if(e==="value")r=this.scanValue();else',
    patched: 'else if(e==="value"){let sigmaStart=this.index;r=this.scanValue(),r===null&&this.index===sigmaStart&&this.get()}else',
  },
  {
    source: /return (\w+\.height=\w+\.height,\w+\.depth=\w+\.depth),this\.attachSupsub\((\w+),\{base:(\w+),isCharacterBox:(\w+)\.isCharacterBox\(\),type:"ignore"\}\)\}/,
    patched: `$1;const sigmaPrescript=this.sigmaIsPrescript(),sigmaBox=this.attachSupsub($2,{base:$3,isCharacterBox:$4.isCharacterBox(),type:"ignore",sigmaPrescript});return sigmaBox.sigmaPrescript=sigmaPrescript,sigmaBox}${OWNS_NEXT_SYMBOL}`,
  },
  {
    // `r` is the second parameter of attachSupsub(e, r), as its `type: r.type` below shows.
    source: /marginRight:(\w+)(,marginLeft:this\.isCharacterBox\(\)\?-\w+\.italic:0\}\]\}\)\):[^;]+;return new \w+\(\[\w+,new \w+\(\w+,\{caret:this\.caret,isSelected:this\.isSelected,classes:"ML__msubsup"\}\)\],\{type:(\w+)\.type\}\))/,
    patched: "marginRight:$3.sigmaPrescript?0:$1$2",
  },
  {
    source: /return (\w+)\((\w+),\((\w+),(\w+)\)=>\{(var [\w,]+;if\(!\3\)return;let [^;]+;)(\w+)===3&&(\w+)\(\4,(\w+)\),\6===4&&\7\(\4,(\w+)\),\6===5&&\7\(\4,(\w+)\)\}\)/,
    patched: "return $1($2,($3,$4)=>{$5const sigmaAt=$3.sigmaPrescripts||$4;$6===3&&$7(sigmaAt,$8),$6===4&&$7(sigmaAt,$9),$6===5&&$7(sigmaAt,$10)})",
  },
  {
    source: /(\w+)\.type==="ignore"\?(\w+)\(\1\.children,(\w+)\):\(\3\((\w+),\1\)/,
    patched: '$1.type==="ignore"?($4&&$1.sigmaPrescript&&!$4.sigmaPrescripts&&($4.sigmaPrescripts=$1),$2($1.children,$3)):($3($4,$1)',
  },
];
export const MATHLIVE_BUNDLES = {
  "mathlive.mjs": READABLE, "mathlive.js": READABLE,
  "mathlive.min.mjs": MINIFIED, "mathlive.min.js": MINIFIED, "mathlive-ssr.min.mjs": MINIFIED,
};
// A patched bundle ends with this line, so a second install leaves it alone and a changed patch is noticed.
const MARK = `\n// sigma-patch ${createHash("sha256").update(JSON.stringify([READABLE, MINIFIED].map((patches) => patches.map(({ source, patched }) => [String(source), patched])))).digest("hex").slice(0, 16)}\n`;

export function isPatched(source) {
  return source.endsWith(MARK);
}

export function patchSource(source, replacements) {
  if (isPatched(source)) return source;
  let result = source;
  for (const { source: original, patched } of replacements) {
    // An install from before the left scripts were patched already has the \rule patch.
    if (typeof original === "string" && !result.includes(original) && result.split(patched).length === 2) continue;
    const count = typeof original === "string" ? result.split(original).length - 1 : [...result.matchAll(new RegExp(original, "g"))].length;
    if (count !== 1) throw new Error("Unexpected MathLive source; reinstall it (rm -rf node_modules/mathlive && pnpm install), or review scripts/patch-mathlive.mjs before updating MathLive");
    result = result.replace(original, typeof original === "string" ? () => patched : patched);
  }
  return result + MARK;
}

export function patchInstalledPackages(root) {
  const locations = globSync([
    "node_modules/mathlive/package.json",
    "node_modules/.pnpm/*/node_modules/mathlive/package.json",
  ], { cwd: root });
  for (const location of locations) {
    const packagePath = path.join(root, location);
    if (JSON.parse(readFileSync(packagePath, "utf8")).version !== VERSION) {
      throw new Error("Review the MathLive patch (scripts/patch-mathlive.mjs) before changing its version");
    }
    for (const [bundle, replacement] of Object.entries(MATHLIVE_BUNDLES)) {
      const sourcePath = path.join(path.dirname(packagePath), bundle);
      const source = readFileSync(sourcePath, "utf8");
      const patched = patchSource(source, replacement);
      if (source === patched) continue;
      // Replace the inode instead of modifying the shared pnpm store hardlink.
      const temporary = `${sourcePath}.sigma-patch-${process.pid}`;
      writeFileSync(temporary, patched);
      renameSync(temporary, sourcePath);
    }
    console.log(`Patched MathLive's \\rule loop and left scripts: ${location}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchInstalledPackages(fileURLToPath(new URL("../", import.meta.url)));
}
