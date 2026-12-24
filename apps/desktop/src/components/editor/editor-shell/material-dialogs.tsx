import { Check, HelpCircle, Loader2, PlusCircle, Trash2 } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";

import { MaterialEditSurface } from "@/components/editor/materials/MaterialEditSurface";
import { Button, IconButton } from "@/components/ui/Button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextArea, TextField } from "@/components/ui/TextField";
import { isOfficialMaterial } from "@/lib/official-materials";
import type { Graph3DPictureRequests } from "@/components/editor/overlay-canvas/graph3d-picture";
import type { MaterialContent, MaterialItem } from "@/types/material";
import { MATERIAL_EDITOR_FORMAT_TARGET } from "./constants";
import { useT } from "@/lib/i18n/react";

import type { MaterialMetadataDraft } from "./material-metadata-draft";

interface MaterialMetadataDraftFieldsProps {
  value: MaterialMetadataDraft;
  onChange: (value: MaterialMetadataDraft) => void;
  nameLabel?: string;
  hideName?: boolean;
  compact?: boolean;
  /** ダイアログを開いたとき、名前の欄に焦点を置く (ModalFrame の初めの焦点)。 */
  initialFocusName?: boolean;
  onSubmit?: () => void;
}

interface MaterialEditDialogProps {
  material: MaterialItem;
  content: MaterialContent;
  draft: MaterialMetadataDraft;
  saving: boolean;
  /** 保存できなかった理由。 */
  error?: string | null;
  /**
   * 指で使う画面。閉じるときに `onClose` が保存するので、「保存」のボタンは出さない。画面のキーボードを出さないように、
   * 名前の欄へ初めの焦点も置かない。
   */
  touch?: boolean;
  graph3DPictureRequests: Graph3DPictureRequests;
  onContentChange: (content: MaterialContent) => void;
  onDraftChange: (value: MaterialMetadataDraft) => void;
  onSave: () => void;
  onClose: () => void;
  onOpenInfo: () => void;
}

/**
 * 素材の編集。閉じる・Esc・背面の押下はどれも同じ `onClose` (保存していない変更は捨てる。`touch` では保存する)。
 * 本文と図を編集する面 (道具のツールバーと紙面) の中の Esc は面が使う (`MaterialEditSurface` の `data-owns-escape`)
 * ので、ダイアログは閉じない。
 */
export function MaterialEditDialog({
  material,
  content,
  draft,
  saving,
  error,
  touch = false,
  graph3DPictureRequests,
  onContentChange,
  onDraftChange,
  onSave,
  onClose,
  onOpenInfo,
}: MaterialEditDialogProps) {
  const t = useT("workspace");

  return (
    <ModalFrame open size="xl" onDismiss={onClose}>
      <ModalHeader
        title={t("asset.edit")}
        description={t("asset.editDescription")}
        onClose={onClose}
        actions={(
          <>
            {touch && saving && <Loader2 className="save-state-spinner" size={16} aria-hidden="true" />}
            <IconButton label={t("asset.aiInfo")} tone="ghost" size="sm" onClick={onOpenInfo}>
              <HelpCircle size={16} aria-hidden="true" />
            </IconButton>
          </>
        )}
      />
      <ModalBody className="material-edit-main" padding="none" scroll="hidden">
        <MaterialEditSurface
          content={content}
          title={draft.name || material.name}
          saving={saving}
          formatTarget={MATERIAL_EDITOR_FORMAT_TARGET}
          onContentChange={onContentChange}
          graph3DPictureRequests={graph3DPictureRequests}
          metadataPanel={(
            <section className="material-edit-side-section">
              <div className="material-edit-side-title">{t("asset.infoHeading")}</div>
              <MaterialMetadataDraftFields
                value={draft}
                onChange={onDraftChange}
                nameLabel={t("asset.nameLabel")}
                compact
                initialFocusName={!touch}
                onSubmit={onSave}
              />
              {error && <p className="material-library-error" role="alert">{error}</p>}
            </section>
          )}
        />
      </ModalBody>
      {!touch && (
        <footer className="material-add-actions">
          <Button tone="primary" disabled={saving || !draft.name.trim()} onClick={onSave}>
            {saving ? <Loader2 className="save-state-spinner" size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            {t("action.save")}
          </Button>
        </footer>
      )}
    </ModalFrame>
  );
}

interface InfoDialogProps {
  title: string;
  children: ReactNode;
  onClose: () => void;
}

export function InfoDialog({ title, children, onClose }: InfoDialogProps) {
  return (
    <ModalFrame open size="sm" onDismiss={onClose}>
      <ModalHeader title={title} onClose={onClose} />
      <ModalBody className="info-dialog-body">
        {children}
      </ModalBody>
    </ModalFrame>
  );
}

export function MaterialMetadataDraftFields({
  value,
  onChange,
  nameLabel: nameLabelProp,
  hideName = false,
  compact = false,
  initialFocusName = false,
  onSubmit,
}: MaterialMetadataDraftFieldsProps) {
  const t = useT("workspace");
  // 既定値を引数に書くと、本体で宣言した `t` より前に評価されて TDZ で落ちる。
  const nameLabel = nameLabelProp ?? t("asset.nameLabel");

  const setField = (field: keyof MaterialMetadataDraft, nextValue: string) => {
    onChange({ ...value, [field]: nextValue });
  };
  // Esc で閉じるのはダイアログ (ModalFrame) が持つ。ここでは ⌘/Ctrl+Enter の保存だけを受ける。
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      onSubmit?.();
    }
  };

  return (
    <div className={`material-metadata-fields${compact ? " compact" : ""}`}>
      {!hideName && (
        <label>
          <span>{nameLabel}</span>
          <TextField
            type="text"
            value={value.name}
            aria-label={nameLabel}
            data-modal-initial-focus={initialFocusName ? "" : undefined}
            onChange={(event) => setField("name", event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </label>
      )}
      <label>
        <span>{t("asset.useCasesShort")}</span>
        <TextArea
          value={value.description}
          aria-label={t("asset.useCases")}
          rows={compact ? 2 : 3}
          onChange={(event) => setField("description", event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
      <label>
        <span>{t("asset.useCasesExampleShort")}</span>
        <TextArea
          value={value.useCases}
          aria-label={t("asset.useCasesExample")}
          rows={compact ? 2 : 3}
          placeholder={t("asset.useCasesPlaceholder")}
          onChange={(event) => setField("useCases", event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
      <label>
        <span>{t("asset.imageTagsShort")}</span>
        <TextField
          type="text"
          value={value.visualConcepts}
          aria-label={t("asset.imageTags")}
          placeholder={t("asset.imageTagsPlaceholder")}
          onChange={(event) => setField("visualConcepts", event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
      <label>
        <span>{t("asset.aliasesShort")}</span>
        <TextField
          type="text"
          value={value.aliases}
          aria-label={t("asset.aliases")}
          placeholder={t("asset.aliasesPlaceholder")}
          onChange={(event) => setField("aliases", event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
      {!compact && (
        <label>
          <span>{t("asset.avoidWhenShort")}</span>
          <TextArea
            value={value.avoidWhen}
            aria-label={t("asset.avoidWhen")}
            rows={2}
            onChange={(event) => setField("avoidWhen", event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </label>
      )}
    </div>
  );
}

interface MaterialActionMenuProps {
  material: MaterialItem;
  x: number;
  y: number;
  /** メニューを開いた「…」。閉じたら焦点をここへ戻す。 */
  opener?: HTMLElement | null;
  onInsert: (material: MaterialItem) => void;
  onRename: (material: MaterialItem) => void;
  onDelete: (material: MaterialItem) => void | Promise<void>;
  onClose: () => void;
}

/** 素材の「…」から開くメニュー。位置は「…」の右下に揃えて controller が決める (幅は CSS の 188px)。 */
export function MaterialActionMenu({ material, x, y, opener, onInsert, onRename, onDelete, onClose }: MaterialActionMenuProps) {
  const t = useT("workspace");

  const readOnly = isOfficialMaterial(material);
  return (
    <ContextMenu
      point={{ x, y }}
      // 窓の下端の「…」は、別の素材でも同じ座標に開く。素材で見分けて開き直し、開いた「…」へ戻す。
      targetKey={material.id}
      returnFocusTo={opener}
      onClose={onClose}
      className="material-action-menu"
      aria-label={t("action.itemMenu", { replace: { name: material.name } })}
    >
      <ContextMenuItem icon={<PlusCircle size={16} />} onSelect={() => onInsert(material)}>
        {t("action.insert")}
      </ContextMenuItem>
      {!readOnly && (
        <>
          <ContextMenuItem icon={<Icon name="edit" />} onSelect={() => onRename(material)}>
            {t("action.edit")}
          </ContextMenuItem>
          <ContextMenuItem icon={<Trash2 size={16} />} danger onSelect={() => void onDelete(material)}>
            {t("action.deleteShort")}
          </ContextMenuItem>
        </>
      )}
    </ContextMenu>
  );
}
