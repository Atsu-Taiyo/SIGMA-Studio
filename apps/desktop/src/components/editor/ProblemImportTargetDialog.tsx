"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Segmented } from "@/components/ui/Segmented";
import { DocumentTitleText } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { problemInsertPositionKey, type ProblemInsertPosition, type ProblemInsertRow } from "@/lib/problem-library-insert";
import styles from "./ProblemImportTargetDialog.module.css";

/** The open material a library problem can be added to, as the dialog needs to show it. */
export interface ProblemImportDestination {
  /** The material's name, for the choice between it and a new one. */
  title: string;
  rows: ProblemInsertRow[];
  defaultPosition: ProblemInsertPosition;
}

export type ProblemImportTarget =
  | { kind: "current"; position: ProblemInsertPosition }
  | { kind: "new" };

interface Slot {
  position: ProblemInsertPosition;
  /** Shown on the slot's own line. */
  label: string;
  /** The accessible name: says which block the slot follows, which the line shows by position alone. */
  name: string;
}

/**
 * Asks where a library problem goes: into the open material — at the start, between two of its
 * blocks, or at the end — or into a new material. The material is drawn as its own sequence of
 * blocks with a slot in every gap, so "between which problems" is picked by pointing at the gap.
 */
export function ProblemImportTargetDialog({ problemTitle, destination, onConfirm, onCancel }: {
  problemTitle: string;
  destination: ProblemImportDestination;
  onConfirm(target: ProblemImportTarget): void;
  onCancel(): void;
}) {
  const t = useT("editor");
  const { rows } = destination;
  const slots: Slot[] = rows.length === 0
    ? [{ position: { at: "end" }, label: t("problemLibrary.target.only"), name: t("problemLibrary.target.only") }]
    : [
      { position: { at: "start" }, label: t("problemLibrary.target.start"), name: t("problemLibrary.target.start") },
      ...rows.map((row, index): Slot => index === rows.length - 1
        ? { position: { at: "end" }, label: t("problemLibrary.target.end"), name: t("problemLibrary.target.end") }
        : {
          position: { at: "after", blockId: row.id },
          label: t("problemLibrary.target.here"),
          name: t("problemLibrary.target.after", { label: rowName(row) }),
        }),
    ];
  const defaultKey = problemInsertPositionKey(destination.defaultPosition);
  const [kind, setKind] = useState<ProblemImportTarget["kind"]>("current");
  const [slotKey, setSlotKey] = useState(() => slots.some(slot => problemInsertPositionKey(slot.position) === defaultKey)
    ? defaultKey : problemInsertPositionKey(slots[slots.length - 1].position));
  const selectedIndex = Math.max(0, slots.findIndex(slot => problemInsertPositionKey(slot.position) === slotKey));
  const slotRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const kindRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // A long material opens with the default slot (after the selected block, or the end) already in view.
  useEffect(() => {
    slotRefs.current[selectedIndex]?.scrollIntoView?.({ block: "center" });
    // Only on open: later moves are the user's own and already visible.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const moveSlot = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + slots.length) % slots.length;
    setSlotKey(problemInsertPositionKey(slots[next].position));
    slotRefs.current[next]?.focus();
  };
  const kinds: Array<{ value: ProblemImportTarget["kind"]; label: string }> = [
    { value: "current", label: t("problemLibrary.target.current") },
    { value: "new", label: t("problemLibrary.target.newDocument") },
  ];
  const moveKind = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key)) return;
    event.preventDefault();
    const next = (index + 1) % kinds.length;
    setKind(kinds[next].value);
    kindRefs.current[next]?.focus();
  };
  const confirm = () => onConfirm(kind === "new" ? { kind: "new" } : { kind: "current", position: slots[selectedIndex].position });

  return (
    <ModalFrame open layer="nested" size="sm" onDismiss={onCancel}>
      <ModalHeader title={t("problemLibrary.target.title")} description={problemTitle} onClose={onCancel} />
      <ModalBody padding="xl">
        <Stack gap="lg">
          <Segmented fill role="radiogroup" aria-label={t("problemLibrary.target.destination")}>
            {kinds.map((option, index) => <button key={option.value} ref={element => { kindRefs.current[index] = element; }} type="button" role="radio"
              aria-checked={kind === option.value} tabIndex={kind === option.value ? 0 : -1}
              onClick={() => setKind(option.value)} onKeyDown={event => moveKind(event, index)}>
              {option.label}
            </button>)}
          </Segmented>
          {kind === "current" && <Stack gap="sm">
            <p className={styles.material} title={destination.title}>{destination.title}</p>
            <div className={styles.outline} role="radiogroup" aria-label={t("problemLibrary.target.position")}>
              {slots.map((slot, index) => {
                const key = problemInsertPositionKey(slot.position);
                const row = rows.length > 0 && index > 0 ? rows[index - 1] : null;
                return <div key={key} className={styles.step}>
                  {row && <div className={styles.row} data-block-type={row.type}>
                    <span className={styles.rowTitle}>{row.title}</span>
                    {row.excerpt && <span className={styles.rowExcerpt}>
                      {/* 数式は教材名と同じ描き方で組む。TeX のまま出すと、何の問題か読み取れない。 */}
                      {row.excerptNodes ? <DocumentTitleText title={row.excerpt} nodes={row.excerptNodes} /> : row.excerpt}
                    </span>}
                  </div>}
                  <button ref={element => { slotRefs.current[index] = element; }} type="button" role="radio" className={styles.slot}
                    aria-checked={index === selectedIndex} aria-label={slot.name} tabIndex={index === selectedIndex ? 0 : -1}
                    {...(index === selectedIndex ? { "data-modal-initial-focus": true } : {})}
                    {...(slot.position.at === "after" ? {} : { "data-edge": true })}
                    onClick={() => setSlotKey(key)} onKeyDown={event => moveSlot(event, index)}>
                    <span className={styles.slotLine} aria-hidden="true" />
                    <span className={styles.slotLabel}>{slot.label}</span>
                    <span className={styles.slotLine} aria-hidden="true" />
                  </button>
                </div>;
              })}
            </div>
          </Stack>}
          <Inline justify="end">
            <Button tone="primary" onClick={confirm}>{t("problemLibrary.import")}</Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}

/** 読み上げ用の名前。冒頭の 1 行は長いことがあるので、どの行かが分かる長さで切る。 */
const ROW_NAME_EXCERPT_LENGTH = 48;

function rowName(row: ProblemInsertRow): string {
  if (!row.excerpt) return row.title;
  const excerpt = row.excerpt.length <= ROW_NAME_EXCERPT_LENGTH ? row.excerpt : `${row.excerpt.slice(0, ROW_NAME_EXCERPT_LENGTH - 1)}…`;
  return `${row.title} ${excerpt}`;
}
