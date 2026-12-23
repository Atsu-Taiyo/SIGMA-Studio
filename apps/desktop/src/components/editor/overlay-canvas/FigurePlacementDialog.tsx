"use client";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import type { OverlayShape } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { areStructurallyEqual } from "@/lib/structural-equality";
import type { placementArea } from "./figure-placement";
import { FigurePlacementFields } from "./FigurePlacementFields";

export function FigurePlacementDialog({ selection, area, footer, onApply, onClose }: {
  selection: OverlayShape[];
  area: ReturnType<typeof placementArea>;
  footer: boolean;
  onApply: (shapes: OverlayShape[]) => void;
  onClose: () => void;
}) {
  const t = useT("shape");
  const common = useT("common");
  const [original] = useState({ selection, area });
  const [draft, setDraft] = useState(selection);
  const stale = !areStructurallyEqual(original.selection, selection) || !areStructurallyEqual(original.area, area);
  return (
    <ModalFrame open size="md" onDismiss={onClose} data-overlay-editor-ui="true"
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <ModalHeader title={t("placement.title")} description={t("placement.fromPaper")} onClose={onClose} />
      <ModalBody>
        <Stack gap="lg">
          <FigurePlacementFields shapes={draft} area={original.area} footer={footer} onChange={setDraft} />
          {stale && <span role="alert">{t("placement.stale")}</span>}
          <Inline justify="end">
            <Button onClick={onClose}>{common("actions.cancel")}</Button>
            <Button tone="primary" disabled={stale} onClick={() => onApply(draft)}>{common("actions.apply")}</Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
