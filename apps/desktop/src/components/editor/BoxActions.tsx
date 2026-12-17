"use client";

import { Copy, Heading, ScanLine, Settings2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ContextMenuItem } from "@/components/ui/ContextMenu";
import { useT } from "@/lib/i18n/react";
import { boxActions, type BoxAction } from "./box-actions";

const icons = { editTitle: Heading, settings: Settings2, copy: Copy, unwrap: ScanLine, delete: Trash2 };

export function BoxActions({ boxId, handlers, surface, onClose }: {
  boxId: string;
  handlers: Partial<Record<BoxAction, (id: string) => void>>;
  surface: "page" | "text" | "button";
  onClose?: () => void;
}) {
  const t = useT("editor");
  return boxActions.map(id => {
    const handle = handlers[id];
    if (!handle) return null;
    const Icon = icons[id];
    const label = id === "unwrap" ? t("pageMenu.boxUnwrap") : t(`box.${id}`);
    const run = () => {
      handle(boxId);
      onClose?.();
    };
    const danger = id === "delete";
    if (surface === "page") {
      return <ContextMenuItem key={id} icon={<Icon size={15} />} danger={danger} onSelect={run}>{label}</ContextMenuItem>;
    }
    const className = surface === "button" ? "box-action-dialog-item" : "text-format-context-action";
    return (
      <Button key={id} tone={danger ? "danger" : "ghost"} size="sm"
        className={danger ? className + " danger" : className} onClick={run}>
        <Icon size={15} aria-hidden="true" />
        <span>{label}</span>
      </Button>
    );
  });
}
