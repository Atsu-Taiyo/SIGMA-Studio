/**
 * Measures the window's UI from the DOM and lists what breaks a rule of {@link ScreenRules}.
 * Runs inside the page (`page.evaluate(measureScreen, input)`), so it must not use anything from
 * outside its own body. The material itself (pages, math, figures, template thumbnails) is not UI and
 * is left to the box detector.
 */
import type { ScreenRules } from "./design-rules";

export interface RawIssue {
  rule: string;
  severity: "high" | "medium" | "low";
  signature: string;
  property: string;
  value: number;
  expected: number[] | number;
  deviation: number;
  rect: { x: number; y: number; width: number; height: number };
  text: string;
}

export interface MeasureInput {
  rules: ScreenRules;
  /** Selectors of material, not UI. */
  exclude: string;
}

export function measureScreen({ rules, exclude }: MeasureInput): { issues: RawIssue[]; tokens: { spacing: number[]; radius: number[] }; checked: number } {
  const issues: RawIssue[] = [];
  const root = document.documentElement;
  const rootStyle = getComputedStyle(root);
  const tokenPx = (name: string) => {
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.width = `var(${name})`;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return rootStyle.getPropertyValue(name).trim() ? width : Number.NaN;
  };
  // The CSS is the source of truth: read the tokens the page really has, fall back to DESIGN.md.
  const spacing = Object.entries(rules.spacingTokens).map(([name, value]) => {
    const live = tokenPx(`--space-${name}`);
    return Number.isFinite(live) ? live : value;
  });
  const radius = Object.entries(rules.radiusTokens).map(([name, value]) => {
    const live = tokenPx(`--radius-${name}`);
    return Number.isFinite(live) ? live : value;
  });
  const hair = rules.spacingHairlinePx;
  const spacingAllowed = [...new Set([
    ...Array.from({ length: hair + 1 }, (_, index) => index),
    ...spacing.flatMap((value) => Array.from({ length: hair * 2 + 1 }, (_, index) => value - hair + index)),
  ])].filter((value) => value >= 0).sort((a, b) => a - b);
  const radiusBase = [...new Set([0, ...radius, ...rules.componentRadii])];
  const radiusAllowed = [...new Set(radiusBase.flatMap((value) => Array.from({ length: rules.radiusInsetPx + 1 }, (_, index) => value - index)))].filter((value) => value >= 0);
  const nearest = (value: number, allowed: number[]) => allowed.reduce((best, item) => Math.min(best, Math.abs(value - item)), Number.POSITIVE_INFINITY);
  const round = (value: number) => Math.round(value * 100) / 100;

  // CSS module classes are `<6-char hash>_<name>` (with `_` in front when the hash starts with a digit).
  // The hash follows the CSS, so only the name goes into a signature.
  const stable = (name: string) => name.replace(/^_?[A-Za-z0-9_-]{6}_([A-Za-z][A-Za-z0-9]*)$/, "$1");
  const ownText = (element: Element) => Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? "").join("").trim();
  const part = (element: Element) => {
    const classes = [...element.classList].map(stable).filter((name) => !/^(is-|has-)|active|selected|open|hover|focus|disabled|dragging/.test(name)).sort();
    const role = element.getAttribute("role");
    const data = ["data-size", "data-tone", "data-variant"].map((name) => element.getAttribute(name) ? `[${name}=${element.getAttribute(name)}]` : "").join("");
    const base = `${element.tagName.toLowerCase()}${classes.map((name) => `.${name}`).join("")}${role ? `[role=${role}]` : ""}${data}`;
    if (classes.length) return base;
    // Without classes, the accessible name tells two plain buttons apart.
    const label = element.getAttribute("aria-label") ?? (element.matches("button, [role=button], [role=menuitem], [role=tab], label") ? (element.textContent ?? "").trim().slice(0, 24) : "");
    return label ? `${base}("${label}")` : base;
  };
  /** The element and two ancestors: enough to name the CSS rule that drew it, without the page's position. */
  const signatureOf = (element: Element) => {
    const parts = [part(element)];
    let parent = element.parentElement;
    while (parent && parts.length < 3 && parent !== document.body) {
      parts.unshift(part(parent));
      parent = parent.parentElement;
    }
    return parts.join(" > ");
  };
  const rectOf = (rect: DOMRect) => ({ x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) });
  const add = (element: Element, issue: Omit<RawIssue, "signature" | "rect" | "text">, rect = element.getBoundingClientRect()) => {
    // One finding per element and rule: the four corners or sides of one box are one fix.
    const kind = issue.rule === "overlap" ? ` :: ${issue.property}` : issue.rule === "row-align" ? ` :: ${issue.property.split("-")[0]}` : "";
    issues.push({ ...issue, value: round(issue.value), deviation: round(issue.deviation), signature: `${signatureOf(element)}${kind}`, rect: rectOf(rect), text: ((element as HTMLElement).innerText ?? element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60) });
  };

  const width = window.innerWidth;
  const height = window.innerHeight;
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height) return false;
    return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  /** The nearest ancestor that cuts what sticks out of it. */
  const clipper = (element: Element): Element | null => {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (/(hidden|clip|scroll|auto)/.test(`${style.overflowX} ${style.overflowY}`)) return parent;
    }
    return null;
  };
  /** Menus, popovers, dialogs and tooltips sit above the rest by design: compare elements of one layer only. */
  const layerOf = (element: Element) => element.closest('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=tooltip], [data-radix-popper-content-wrapper], [popover]') ?? document.body;

  const all = Array.from(document.body.querySelectorAll("*")).filter((element) => !element.closest(exclude) && !(element instanceof SVGElement && !element.matches("svg")) && visible(element));
  const shown = new Set(all);
  const isControl = (element: Element) => element.matches("button, [role=button], input:not([type=hidden]), select, textarea, a[href], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=tab], [role=option], [role=switch], [role=checkbox], [role=radio]");
  /**
   * A card that is one button (a template, a material, a chemical structure): its picture, or the
   * decorative box around it, is taller than every control, so the picture sets the height. A common
   * `Button` is not asked: its `data-size` promises a height whatever it holds.
   */
  const tallestControl = Math.max(...rules.controlHeights);
  const isPictureCard = (element: Element) => Array.from(element.querySelectorAll("svg, img, canvas, [aria-hidden=true]:has(svg, img, canvas)"))
    .some((picture) => picture.getBoundingClientRect().height > tallestControl);

  for (const element of all) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const text = ownText(element);

    // 1. Font sizes come from the scale.
    if (text && !(element instanceof SVGElement)) {
      const size = Number.parseFloat(style.fontSize);
      const deviation = nearest(size, rules.fontSizes);
      if (deviation > 0.01) add(element, { rule: "font-size-scale", severity: "low", property: "font-size", value: size, expected: rules.fontSizes, deviation });
    }

    // 2. Padding and gaps come from the spacing scale.
    if (!(element instanceof SVGElement)) {
      for (const property of ["padding-top", "padding-right", "padding-bottom", "padding-left"] as const) {
        const value = Number.parseFloat(style.getPropertyValue(property));
        const deviation = nearest(value, spacingAllowed);
        if (deviation > 0.01) add(element, { rule: "spacing-scale", severity: "low", property, value, expected: spacing, deviation });
      }
      if (/flex|grid/.test(style.display)) {
        for (const property of ["row-gap", "column-gap"] as const) {
          const raw = style.getPropertyValue(property);
          if (raw === "normal") continue;
          const value = Number.parseFloat(raw);
          if (!Number.isFinite(value)) continue;
          const deviation = nearest(value, spacingAllowed);
          if (deviation > 0.01) add(element, { rule: "spacing-scale", severity: "low", property, value, expected: spacing, deviation });
        }
      }
    }

    // 3. Corner radii come from the radius tokens.
    if (!(element instanceof SVGElement)) {
      for (const property of ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"] as const) {
        const raw = style.getPropertyValue(property);
        if (raw.includes("%")) {
          if (Number.parseFloat(raw) > 0) add(element, { rule: "radius-scale", severity: "low", property, value: Number.parseFloat(raw), expected: radiusBase, deviation: Number.parseFloat(raw) });
          continue;
        }
        const value = Number.parseFloat(raw);
        // `--radius-round` (999px) and anything that already makes a full round end.
        // `--radius-round` (999px) makes a full round end whatever the size.
        if (!Number.isFinite(value) || value >= Math.max(...radius)) continue;
        const deviation = nearest(value, radiusAllowed);
        if (deviation > 0.01) add(element, { rule: "radius-scale", severity: "low", property, value, expected: radiusBase, deviation });
      }
    }

    // 4. Lucide icons come in the sizes DESIGN.md names.
    if (element.matches("svg.lucide")) {
      for (const [property, value] of [["icon-width", rect.width], ["icon-height", rect.height]] as const) {
        const allowed = element.closest('[class*="empty" i]') ? [...rules.iconSizes, rules.emptyStateIconPx] : rules.iconSizes;
        const deviation = nearest(value, allowed);
        if (deviation > 0.5) add(element, { rule: "icon-size", severity: "low", property, value, expected: allowed, deviation });
      }
    }

    // 5. Control heights.
    const size = element.getAttribute("data-size") ?? "";
    if (element.matches("button[data-tone][data-size]") && size in rules.buttonHeights) {
      const expected = rules.buttonHeights[size]!;
      if (Math.abs(rect.height - expected) > 0.5) add(element, { rule: "button-height", severity: "medium", property: "height", value: rect.height, expected, deviation: Math.abs(rect.height - expected) });
    } else if (element.matches("[data-search-field][data-size]") && size in rules.searchFieldHeights) {
      const expected = rules.searchFieldHeights[size]!;
      if (Math.abs(rect.height - expected) > 0.5) add(element, { rule: "search-field-height", severity: "medium", property: "height", value: rect.height, expected, deviation: Math.abs(rect.height - expected) });
    } else if (element.matches("button, [role=button]") && !element.matches("[role=menuitem], [role=tab], [role=option], [role=treeitem], [role=row], [role=gridcell]") && (element.textContent ?? "").trim() && !isPictureCard(element)) {
      const deviation = nearest(rect.height, rules.controlHeights);
      if (deviation > 0.5) add(element, { rule: "control-height", severity: "low", property: "height", value: rect.height, expected: rules.controlHeights, deviation });
    }
    if (element.matches("[role=dialog][data-size], [role=alertdialog][data-size]") && size in rules.dialogWidths) {
      const expected = Math.min(rules.dialogWidths[size]!, width);
      // A dialog narrower than its size only because the window is narrow keeps the rule.
      if (Math.abs(rect.width - expected) > 1 && rect.width < width - 1) add(element, { rule: "dialog-width", severity: "medium", property: "width", value: rect.width, expected, deviation: Math.abs(rect.width - expected) });
    }

    // 6. Text that is cut off without a fade or an ellipsis.
    if (text && !(element instanceof SVGElement)) {
      const clipsX = /(hidden|clip)/.test(style.overflowX) && style.textOverflow !== "ellipsis";
      const faded = style.maskImage !== "none" || style.webkitMaskImage !== "none";
      const clipsY = /(hidden|clip)/.test(style.overflowY) && style.webkitLineClamp === "none";
      const element_ = element as HTMLElement;
      if (clipsX && !faded && element_.scrollWidth > element_.clientWidth + 1) {
        add(element, { rule: "text-clipped", severity: "high", property: "scroll-width", value: element_.scrollWidth, expected: element_.clientWidth, deviation: element_.scrollWidth - element_.clientWidth });
      } else if (clipsY && !faded) {
        // A line box taller than its glyphs scrolls without hiding anything: judge by the glyphs.
        const range = document.createRange();
        range.selectNodeContents(element);
        const glyphs = range.getBoundingClientRect();
        const top = rect.top + element_.clientTop;
        const bottom = top + element_.clientHeight;
        const cut = Math.max(top - glyphs.top, glyphs.bottom - bottom);
        if (glyphs.height > 0 && cut > 1) add(element, { rule: "text-clipped", severity: "high", property: "glyphs-cut-y", value: cut, expected: 0, deviation: cut });
      }
    }

    // 7. Text that spills out of the control or surface that holds it.
    if (text && (isControl(element) || style.backgroundColor !== "rgba(0, 0, 0, 0)" || Number.parseFloat(style.borderTopWidth) > 0)) {
      const range = document.createRange();
      range.selectNodeContents(element);
      const textRect = range.getBoundingClientRect();
      const over = Math.max(rect.left - textRect.left, textRect.right - rect.right, rect.top - textRect.top, textRect.bottom - rect.bottom);
      if (textRect.width > 0 && over > 1) add(element, { rule: "text-spill", severity: "high", property: "text-outside-box", value: over, expected: 0, deviation: over });
    }

    // 8. Controls that leave the window (and are not inside something that scrolls or clips them).
    if (isControl(element) || element.matches("[role=dialog], [role=menu], [role=listbox], [role=tooltip]")) {
      const out = Math.max(-rect.left, -rect.top, rect.right - width, rect.bottom - height);
      if (out > 1 && !clipper(element)) add(element, { rule: "outside-window", severity: "high", property: "outside-window", value: out, expected: 0, deviation: out });
    }
  }

  // 9. Rows: in a flex row, children line up on the axis the row asks for; same-kind siblings share a size.
  for (const container of all) {
    const style = getComputedStyle(container);
    if (!/flex/.test(style.display) || !/^row/.test(style.flexDirection)) continue;
    const children = Array.from(container.children).filter((child) => shown.has(child) && /^(static|relative|sticky)$/.test(getComputedStyle(child).position));
    if (children.length < 2) continue;
    const lines: Element[][] = [];
    for (const child of children) {
      const rect = child.getBoundingClientRect();
      const line = lines.find((items) => {
        const first = items[0]!.getBoundingClientRect();
        return rect.top < first.bottom && rect.bottom > first.top;
      });
      if (line) line.push(child);
      else lines.push([child]);
    }
    for (const line of lines) {
      if (line.length < 2) continue;
      const groups = new Map<string, Element[]>();
      for (const child of line) {
        const align = getComputedStyle(child).alignSelf === "auto" ? style.alignItems : getComputedStyle(child).alignSelf;
        const axis = /center/.test(align) ? "center" : /(flex-)?start|self-start/.test(align) ? "top" : /(flex-)?end|self-end/.test(align) ? "bottom" : null;
        if (!axis) continue;
        groups.set(axis, [...(groups.get(axis) ?? []), child]);
      }
      for (const [axis, members] of groups) {
        if (members.length < 2) continue;
        // What the user sees: the drawn box, margins included in where it lands. DESIGN.md allows the
        // optical correction (2px) on top.
        const position = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return axis === "center" ? (rect.top + rect.bottom) / 2 : axis === "top" ? rect.top : rect.bottom;
        };
        const values = members.map(position);
        const spread = Math.max(...values) - Math.min(...values);
        if (spread > rules.opticalPx + 0.01) {
          const worst = members[values.indexOf(Math.max(...values))]!;
          add(container, { rule: "row-align", severity: "medium", property: `${axis}-spread`, value: spread, expected: rules.opticalPx, deviation: spread - rules.opticalPx }, worst.getBoundingClientRect());
        }
      }
      const kinds = new Map<string, Element[]>();
      for (const child of line) {
        if (!isControl(child)) continue;
        const key = part(child).replace(/\("[^"]*"\)$/, "");
        kinds.set(key, [...(kinds.get(key) ?? []), child]);
      }
      for (const members of kinds.values()) {
        if (members.length < 2) continue;
        const heights = members.map((member) => member.getBoundingClientRect().height);
        const spread = Math.max(...heights) - Math.min(...heights);
        if (spread > 0.5) {
          const odd = members[heights.indexOf(Math.min(...heights))]!;
          add(odd, { rule: "row-size-mismatch", severity: "medium", property: "height", value: Math.min(...heights), expected: Math.max(...heights), deviation: spread });
        }
      }
    }
  }

  // 10. Controls and text that cover each other inside one layer.
  const leaves = all.filter((element) => (isControl(element) && !element.querySelector("button, input, select, textarea, [role=menuitem], [role=tab]")) || (ownText(element) && !isControl(element) && !element.closest("button, [role=button], [role=menuitem], [role=tab], [role=option], a, label")));
  const leafRects = leaves.map((leaf) => leaf.getBoundingClientRect());
  const leafLayers = leaves.map(layerOf);
  for (let index = 0; index < leaves.length; index += 1) {
    const a = leaves[index]!;
    const ra = leafRects[index]!;
    for (let other = index + 1; other < leaves.length; other += 1) {
      const rb = leafRects[other]!;
      if (rb.left >= ra.right || rb.right <= ra.left || rb.top >= ra.bottom || rb.bottom <= ra.top) continue;
      const b = leaves[other]!;
      if (a.contains(b) || b.contains(a) || leafLayers[index] !== leafLayers[other]) continue;
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w <= 2 || h <= 2) continue;
      // Both must really be drawn at the spot (not one hidden under an opaque cover by design).
      const x = Math.max(ra.left, rb.left) + w / 2;
      const y = Math.max(ra.top, rb.top) + h / 2;
      const stack = document.elementsFromPoint(x, y);
      const hitA = stack.some((element) => a.contains(element) || element === a);
      const hitB = stack.some((element) => b.contains(element) || element === b);
      if (!hitA || !hitB) continue;
      const area = Math.min(w, h);
      add(a, { rule: "overlap", severity: "high", property: `overlaps ${part(b)}`, value: area, expected: 0, deviation: area }, new DOMRect(Math.max(ra.left, rb.left), Math.max(ra.top, rb.top), w, h));
    }
  }

  return { issues, tokens: { spacing, radius }, checked: all.length };
}
