import { X } from "lucide-react";

import { IconButton } from "./Button";

interface TabCloseButtonProps {
  className?: string;
  label: string;
  title: string;
  onClose(): void;
}

export function TabCloseButton({ className, label, title, onClose }: TabCloseButtonProps) {
  return (
    <IconButton
      className={className}
      tone="tab-close"
      size="xs"
      label={label}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
    >
      <X size={14} strokeWidth={1.75} aria-hidden="true" />
    </IconButton>
  );
}
