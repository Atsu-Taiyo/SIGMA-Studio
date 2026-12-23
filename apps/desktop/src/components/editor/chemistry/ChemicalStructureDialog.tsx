import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { searchChemicalTemplates, templateName } from "@/features/chemistry/catalog";
import type { ChemicalStructureSpec } from "@/features/document";
import { ChemicalStructureView } from "@/features/rendering/adapters/react";
import { useAppLocale, useT } from "@/lib/i18n/react";
import { StructureEditor } from "./StructureEditor";
import { seed } from "./structure-tools";
import styles from "./ChemicalStructureDialog.module.css";

interface Props {
  onInsert: (spec: ChemicalStructureSpec) => void;
  onClose: () => void;
  /** A structure is drawn elsewhere, not in this dialog. */
  onDraw?: () => void;
  /** Opened with a finger: the search is not entered at once, which would bring up the keyboard over the templates. */
  touch?: boolean;
}

export default function ChemicalStructureDialog({ onInsert, onClose, onDraw, touch = false }: Props) {
  const t = useT("chrome");
  const tShape = useT("shape");
  const locale = useAppLocale();
  const [query, setQuery] = useState("");
  const [drawing, setDrawing] = useState(false);
  if (drawing) return <StructureEditor initial={seed} stale={false} onClose={() => setDrawing(false)} onApply={onInsert} />;
  const results = searchChemicalTemplates(query);
  // Formula matches can include different isomers. Never pick one by list order.
  const choice = results.length === 1 ? results[0] : undefined;
  return (
    <ModalFrame open size="lg" onDismiss={onClose} closeOnEscape={!query}
      onKeyDown={event => {
        if (event.key === "Escape" && query && !event.nativeEvent.isComposing) setQuery("");
      }}>
      <ModalHeader title={t("insert.chemistry.title")} onClose={onClose}
        actions={<Button size="sm" onClick={onDraw ?? (() => setDrawing(true))}>{t("chemistryEditor.reset")}</Button>} />
      <div className={styles.search}>
        <SearchField
          data-modal-initial-focus={touch ? undefined : ""}
          aria-label={tShape("chemistry.search")}
          placeholder={tShape("chemistry.placeholder")}
          value={query}
          onChange={setQuery}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" && choice) {
              event.preventDefault();
              onInsert(choice.spec);
            }
          }}
        />
        <Button tone="primary" disabled={!choice} onClick={() => choice && onInsert(choice.spec)}>
          {tShape("chemistry.add")}
        </Button>
      </div>
      <ModalBody key={query}>
        <div className={styles.label} role="status">
          {query.trim() ? results.length ? tShape("chemistry.results") : tShape("chemistry.empty") : tShape("chemistry.templates")}
        </div>
        <div className={styles.grid} data-chemical-templates="" data-single={choice ? "true" : undefined}>
          {results.map(item => {
            const name = templateName(item, locale);
            const { spec } = item;
            const scale = choice ? Math.min(1.5, 300 / spec.width, 210 / spec.height)
              : Math.min(1.15, 168 / spec.width, 104 / spec.height);
            return (
              <Button key={item.id} className={styles.template} aria-label={name} onClick={() => onInsert(spec)}>
                <span className={styles.preview} aria-hidden="true">
                  <ChemicalStructureView spec={spec} width={spec.width * scale} height={spec.height * scale} />
                </span>
                <span>{name}</span>
              </Button>
            );
          })}
        </div>
      </ModalBody>
    </ModalFrame>
  );
}
