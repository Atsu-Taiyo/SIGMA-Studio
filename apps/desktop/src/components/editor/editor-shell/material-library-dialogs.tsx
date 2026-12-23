"use client";

import { isApparatusMaterial } from "@/features/apparatus/catalog";
import { Library, Loader2, MoreHorizontal, Plus, PlusCircle, SearchX } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { TextField } from "@/components/ui/TextField";

import { MaterialContentPreview, MaterialPreview } from "@/components/editor/MaterialPreview";
import { useT } from "@/lib/i18n/react";
import { isOfficialMaterial } from "@/lib/official-materials";
import { InfoDialog, MaterialActionMenu, MaterialEditDialog, MaterialMetadataDraftFields } from "./material-dialogs";
import type { MaterialLibraryController } from "./use-material-library-controller";

/** 素材 UI の表示とイベント接続。文書や repository の所有は controller に委ねる。 */
export function MaterialLibraryDialogs({ controller, touch = false, saveSelection = true }: {
  controller: MaterialLibraryController;
  /**
   * 指で使う画面。開いただけで画面のキーボードを出さないように、欄へ初めの焦点を置かない。編集は閉じると保存し
   * (`closeMaterialEditing` を包む側が保存する)、やめるのはどれも右上の × にする。
   */
  touch?: boolean;
  /** 「選択範囲を素材として保存」を出す。 */
  saveSelection?: boolean;
}) {
  const tE = useT("editor");
  const {
    materialLibraryOpen,
    setMaterialLibraryOpen,
    materialsLoading,
    materialSearch,
    setMaterialSearch,
    materialError,
    materials,
    visibleMaterials: matches,
    materialActionMenu,
    setMaterialActionMenu,
    openMaterialActionMenu,
    materialActionMenuItem,
    insertMaterialFromDialog,
    startEditingMaterial,
    deleteMaterial,
    materialEditingItem,
    materialEditingContent,
    materialEditingDraft,
    materialEditingPictureRequests,
    updateMaterialEditingContent,
    setMaterialEditingDraft,
    renameMaterial,
    closeMaterialEditing,
    setMaterialMetadataInfoOpen,
    materialMetadataInfoOpen,
    materialAddDialogOpen,
    materialAddContent,
    closeMaterialAddDialog,
    materialAddName,
    setMaterialAddName,
    confirmMaterialAddDialog,
    materialAddDraft,
    setMaterialAddDraft,
    openMaterialAddDialog,
  } = controller;
  const tShape = useT("shape");
  const categories = (["title", "part", "preset", "particle"] as const).map(key => tShape(`apparatus.${key}`));
  const { apparatusCategory: category, setApparatusCategory } = controller;
  const visibleMaterials = category
    ? matches.filter(item => isApparatusMaterial(item) && item.tags?.includes(category))
    : matches;
  const searching = materialSearch.trim().length > 0;

  return (
    <>
      <ModalFrame open={materialLibraryOpen} size="xl" onDismiss={() => setMaterialLibraryOpen(false)}>
        <ModalHeader
          title={tE("material.title")}
          description={tE("material.libraryDescription")}
          onClose={() => setMaterialLibraryOpen(false)}
        />
        <ModalBody className="material-library-main" padding="none" scroll="hidden">
          <div className="material-library-toolbar">
            {/* 文字があるときの最初の Esc は検索語だけを消す (main の検索欄と同じ。ダイアログは閉じない)。 */}
            <SearchField
              className="material-library-search"
              size="sm"
              data-modal-initial-focus={touch ? undefined : ""}
              data-owns-escape={materialSearch ? "" : undefined}
              value={materialSearch}
              placeholder={tE("material.search")}
              aria-label={tE("material.search")}
              onChange={setMaterialSearch}
              onKeyDown={(event) => {
                if (event.key === "Escape" && materialSearch && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.stopPropagation();
                  setMaterialSearch("");
                }
              }}
            />
            {/* 名前や使う場面は追加ダイアログでプレビューを見ながら決める。一覧の上に常設の入力欄は置かない。 */}
            {saveSelection && (
              <Button tone="secondary" disabled={materialsLoading} onClick={() => openMaterialAddDialog()}>
                <Plus size={14} aria-hidden="true" />
                {tE("material.saveSelection")}
              </Button>
            )}
          </div>
          {category && (
            <div className="material-library-toolbar" role="group" aria-label={categories[0]}>
              {categories.map(name => (
                <Button key={name} size="sm" tone="secondary"
                  aria-pressed={category === name} onClick={() => setApparatusCategory(name)}>
                  {name}
                </Button>
              ))}
            </div>
          )}
          {materialError && <p className="material-library-error" role="alert">{materialError}</p>}
          <div className="material-library-list">
            {materialsLoading && materials.length === 0 ? (
              [0, 1, 2, 3].map((index) => (
                <div className="material-library-item material-library-item--loading" key={index} aria-hidden="true">
                  <span className="ui-shimmer-surface" />
                  <span className="ui-shimmer-surface" />
                </div>
              ))
            ) : visibleMaterials.length === 0 ? (
              <EmptyState
                className="material-library-empty"
                icon={searching ? SearchX : Library}
                message={tE(searching ? "material.noMatches" : "material.empty")}
                detail={searching ? undefined : tE("material.emptyHint")}
              />
            ) : (
              visibleMaterials.map((material) => {
                const labels = [...(material.tags ?? []), ...(material.visualConcepts ?? [])].slice(0, 3);
                return (
                  <article className="material-library-item" key={material.id}>
                    <button
                      type="button"
                      className="material-library-item-insert"
                      aria-label={tE("material.insertNamed", { name: material.name })}
                      title={tE("material.insertNamed", { name: material.name })}
                      onClick={() => insertMaterialFromDialog(material)}
                    >
                      <MaterialPreview material={material} />
                    </button>
                    <div className="material-library-item-main">
                      <div className="material-library-item-title">
                        <strong>{material.name}</strong>
                        {isOfficialMaterial(material) && <span className="material-library-official-badge">{tE("material.official")}</span>}
                      </div>
                      {material.description && (
                        <p className="material-library-item-desc">{material.description}</p>
                      )}
                      {labels.length > 0 && (
                        <div className="material-library-item-tags">
                          {labels.map((label) => (
                            <span className="material-library-tag" key={label}>{label}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="material-library-item-actions">
                      <IconButton
                        label={tE("material.actionsFor", { name: material.name })}
                        title={tE("material.actions")}
                        size="sm"
                        tone="secondary"
                        aria-haspopup="menu"
                        aria-expanded={materialActionMenu?.materialId === material.id}
                        onClick={(event) => openMaterialActionMenu(event, material)}
                      >
                        <MoreHorizontal size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </ModalBody>
      </ModalFrame>

      {materialLibraryOpen && materialActionMenu && materialActionMenuItem && (
        <MaterialActionMenu
          material={materialActionMenuItem}
          x={materialActionMenu.x}
          y={materialActionMenu.y}
          opener={materialActionMenu.opener}
          onInsert={insertMaterialFromDialog}
          onRename={startEditingMaterial}
          onDelete={deleteMaterial}
          onClose={() => setMaterialActionMenu(null)}
        />
      )}

      {materialLibraryOpen && materialEditingItem && materialEditingContent && !isOfficialMaterial(materialEditingItem) && (
        <MaterialEditDialog
          material={materialEditingItem}
          content={materialEditingContent}
          draft={materialEditingDraft}
          saving={materialsLoading}
          error={materialError}
          touch={touch}
          graph3DPictureRequests={materialEditingPictureRequests}
          onContentChange={updateMaterialEditingContent}
          onDraftChange={setMaterialEditingDraft}
          onSave={() => void renameMaterial(materialEditingItem)}
          onClose={closeMaterialEditing}
          onOpenInfo={() => setMaterialMetadataInfoOpen(true)}
        />
      )}

      {materialMetadataInfoOpen && (
        <InfoDialog
          title={tE("material.aiInfo")}
          onClose={() => setMaterialMetadataInfoOpen(false)}
        >
          <p>{tE("material.aiInfoRead")}</p>
          <p>{tE("material.aiInfoExample")}</p>
          <p>{tE("material.aiInfoContent")}</p>
        </InfoDialog>
      )}

      {/* 閉じる・取消・Esc・背面の押下はどれも closeMaterialAddDialog (入れた名前と説明は捨てる)。 */}
      <ModalFrame open={materialAddDialogOpen && materialAddContent !== null} size="sm" onDismiss={closeMaterialAddDialog}>
        <ModalHeader title={tE("material.add")} description={tE("material.addDescription")} onClose={closeMaterialAddDialog} />
        <ModalBody>
          {materialAddContent && (
            <div className="material-add-body">
              <MaterialContentPreview content={materialAddContent} title={materialAddName || tE("material.title")} />
              <label className="material-add-name-field">
                <span>{tE("material.name")}</span>
                <TextField
                  type="text"
                  value={materialAddName}
                  aria-label={tE("material.name")}
                  data-modal-initial-focus={touch ? undefined : ""}
                  onChange={(event) => setMaterialAddName(event.target.value)}
                  onKeyDown={(event) => {
                    // 変換を確定する Enter では追加しない。
                    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault();
                      void confirmMaterialAddDialog();
                    }
                  }}
                />
              </label>
              <MaterialMetadataDraftFields
                value={{ ...materialAddDraft, name: materialAddName }}
                onChange={(nextDraft) => {
                  setMaterialAddName(nextDraft.name);
                  setMaterialAddDraft(nextDraft);
                }}
                hideName
              />
              {materialError && <p className="material-library-error" role="alert">{materialError}</p>}
            </div>
          )}
        </ModalBody>
        <footer className="material-add-actions">
          {!touch && (
            <Button tone="secondary" onClick={closeMaterialAddDialog}>
              {tE("common.cancel")}
            </Button>
          )}
          <Button tone="primary" disabled={materialsLoading} onClick={() => void confirmMaterialAddDialog()}>
            {materialsLoading ? <Loader2 className="save-state-spinner" size={14} aria-hidden="true" /> : <PlusCircle size={14} aria-hidden="true" />}
            {tE("material.add")}
          </Button>
        </footer>
      </ModalFrame>
    </>
  );
}
