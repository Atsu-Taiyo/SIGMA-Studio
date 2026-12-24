"use client";

import { Fragment, useId, useRef } from "react";
import type { ComponentType, KeyboardEvent as ReactKeyboardEvent } from "react";

import { Grid } from "./layout";
import styles from "./ChoiceGroup.module.css";

/**
 * What a card draws above its label. A lucide icon fits, and so does any component that paints one
 * glyph at `size` — a site's own logo, say — as long as it stays out of the accessible name.
 */
export type ChoiceGroupIcon = ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>;

export interface ChoiceGroupOption<T extends string> {
  value: T;
  /** The accessible name and the card's short label — the same words, so they cannot drift. */
  label: string;
  icon: ChoiceGroupIcon;
  /** Rows only. One short line under the label: why a disabled choice cannot be taken, for one. */
  note?: string;
  /** Cannot be taken here. Leave out what never applies; keep it, with a `note`, when someone would look for it. */
  disabled?: boolean;
  /** Rows only. Names the part of the list that starts at this choice. */
  heading?: string;
}

export interface ChoiceGroupProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly ChoiceGroupOption<T>[];
  /**
   * The group's accessible name. Give exactly one of these — `aria-labelledby` when a caption is
   * already on screen, so the words are not written once for the eye and again for the reader.
   */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /**
   * `cards` (default) puts the icon over the label, for choices whose picture is the information.
   * `rows` puts one choice on each line, for a list whose names do the telling (the formats of a file).
   */
  layout?: "cards" | "rows";
  /** Cards on one line. A list of rows has one column. */
  columns?: 1 | 2 | 3 | 4;
  /** Takes the focus when the dialog around it opens. */
  modalInitialFocus?: boolean;
  "data-testid"?: string;
}

/**
 * A small set of mutually exclusive choices, shown as icon cards rather than a dropdown.
 *
 * For choices whose shape *is* the information — a bar chart against a pie chart — a list of words
 * behind a closed menu hides the one thing the author is choosing between. The icons make the set
 * readable at a glance, and keeping it a `radiogroup` keeps it operable without a pointer.
 *
 * Selection is drawn as a soft grey face rather than a heavy border, and the group owns no colour
 * of its own (`DESIGN.md`: monochrome first, calm surfaces, no accent on wide areas).
 */
export function ChoiceGroup<T extends string>({
  value,
  onChange,
  options,
  layout = "cards",
  columns = layout === "rows" ? 1 : 4,
  modalInitialFocus = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": testId,
}: ChoiceGroupProps<T>) {
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const groupId = useId();
  const selectedIndex = options.findIndex((option) => option.value === value);
  // Roving tabindex: tabbing into the group lands on the selected option, and the arrow keys move
  // within it. A group whose value matches nothing still has to be reachable, so the first option
  // takes the tab stop — otherwise the whole control is invisible to the keyboard.
  const tabStopIndex = selectedIndex < 0 ? options.findIndex((option) => !option.disabled) : selectedIndex;

  const select = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) {
      return;
    }
    buttonsRef.current[index]?.focus();
    if (option.value !== value) {
      onChange(option.value);
    }
  };

  /** The next choice that can be taken, going round the ends. */
  const step = (from: number, by: 1 | -1) => {
    for (let count = 1; count <= options.length; count += 1) {
      const index = (from + by * count + options.length * count) % options.length;
      if (!options[index].disabled) return index;
    }
    return from;
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (options.length === 0) {
      return;
    }
    // A radiogroup moves *and* selects on arrow keys — that is the WAI-ARIA pattern, and it is what
    // makes the choice reachable in one keystroke instead of arrow-then-confirm.
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      select(step(index, 1));
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      select(step(index, -1));
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      select(step(-1, 1));
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      select(step(options.length, -1));
      return;
    }
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      select(index);
    }
  };

  return (
    <Grid
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      // Announced as horizontal (a radiogroup's default) while Up/Down are still answered, so the
      // reading matches the row of cards a sighted user sees. A list of rows reads downwards.
      aria-orientation={layout === "rows" ? "vertical" : "horizontal"}
      className={styles.group}
      columns={columns}
      data-layout={layout}
      data-testid={testId}
      gap={layout === "rows" ? "none" : "xs"}
      // The group lives on fixed-width floating panels, so collapsing on *viewport* width would key
      // the layout off a measurement that has nothing to do with the space it actually has.
      responsive={false}
      role="radiogroup"
    >
      {options.map((option, index) => {
        const Icon = option.icon;
        const selected = option.value === value;
        return (
          <Fragment key={option.value}>
            {option.heading ? <span className={styles.heading} aria-hidden="true">{option.heading}</span> : null}
            <button
              aria-checked={selected}
              aria-describedby={option.note ? `${groupId}-${option.value}` : undefined}
              aria-label={option.note ? option.label : undefined}
              className={styles.option}
              data-modal-initial-focus={(modalInitialFocus && index === tabStopIndex) || undefined}
              data-selected={selected ? "true" : undefined}
              data-value={option.value}
              disabled={option.disabled}
              onClick={() => select(index)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              ref={(element) => {
                buttonsRef.current[index] = element;
              }}
              role="radio"
              tabIndex={index === tabStopIndex ? 0 : -1}
              type="button"
            >
              <Icon aria-hidden className={styles.icon} size={18} />
              <span className={styles.label}>{option.label}{option.note ? <span className={styles.note} id={`${groupId}-${option.value}`}>{option.note}</span> : null}</span>
            </button>
          </Fragment>
        );
      })}
    </Grid>
  );
}
