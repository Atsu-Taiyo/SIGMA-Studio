"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  Building2,
  Check,
  LayoutTemplate,
  Loader2,
  Plus,
  SearchX,
  Trash2,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { TextField } from "@/components/ui/TextField";

import { PagedThumbnailRenderer } from "@/components/print/paged-render/PagedThumbnailRenderer";
import { getAppRuntime } from "@/lib/runtime";
import { listWorkspaceOverview } from "@/lib/workspace-repository";
import { isOfficialTemplate, listOfficialTemplates, OFFICIAL_TEMPLATE_WORKSPACE_ID } from "@/lib/official-templates";
import type { SigmaDocument } from "@/features/document";
import type { TemplateItem } from "@/types/template";
import { useT } from "@/lib/i18n/react";
import type { Translate } from "@/lib/i18n/translator";

interface WorkspaceTab {
  id: string;
  name: string;
}

/** "insert" merges the template into the open document; "use" spins up a new document. */
export type TemplateGalleryMode = "insert" | "use";

export interface TemplateGalleryProps {
  open: boolean;
  onClose: () => void;
  mode: TemplateGalleryMode;
  /** Workspace tab to open on first render (defaults to the first participating workspace). */
  activeWorkspaceId?: string | null;
  /** The document offered for "save as template". The editor passes it in both modes; the workspace screen has none. */
  currentDocument?: SigmaDocument | null;
  onInsert?: (template: TemplateItem) => void;
  onUse?: (template: TemplateItem) => void | Promise<void>;
}

export function TemplateGallery({
  open,
  onClose,
  mode,
  activeWorkspaceId,
  currentDocument,
  onInsert,
  onUse,
}: TemplateGalleryProps) {
  const t = useT("workspace");

  const [workspaces, setWorkspaces] = useState<WorkspaceTab[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(activeWorkspaceId ?? null);
  // Holds templates across ALL participating workspaces so search can span them.
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [busy, setBusy] = useState(false);
  const applyingRef = useRef(false);

  const resetTransientState = useCallback(() => {
    setSearch("");
    setEditingId(null);
    setEditingName("");
    setError(null);
  }, []);

  const closeGallery = useCallback(() => {
    resetTransientState();
    onClose();
  }, [onClose, resetTransientState]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const result = await listWorkspaceOverview(activeWorkspaceId ?? undefined);
      if (cancelled) {
        return;
      }
      if (result.state === "ready") {
        const tabs = result.overview.workspaces.map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
        }));
        setWorkspaces(tabs);
        setSelectedWorkspaceId((current) => {
          if (current && (current === OFFICIAL_TEMPLATE_WORKSPACE_ID || tabs.some((tab) => tab.id === current))) {
            return current;
          }
          if (activeWorkspaceId && tabs.some((tab) => tab.id === activeWorkspaceId)) {
            return activeWorkspaceId;
          }
          return result.overview.activeWorkspaceId || tabs[0]?.id || null;
        });
      } else {
        setWorkspaces([]);
        setSelectedWorkspaceId((current) => current ?? OFFICIAL_TEMPLATE_WORKSPACE_ID);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeWorkspaceId]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void (async () => {
      if (!cancelled) {
        setLoading(true);
      }
      try {
        const next = await getAppRuntime().templates.listTemplates();
        if (!cancelled) {
          setTemplates(next);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t("template.loadFailed"));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, t]);

  const workspaceNameById = useCallback(
    (id: string) => id === OFFICIAL_TEMPLATE_WORKSPACE_ID
      ? t("template.officialTab")
      : workspaces.find((workspace) => workspace.id === id)?.name ?? "",
    [workspaces, t],
  );
  const officialSelected = selectedWorkspaceId === OFFICIAL_TEMPLATE_WORKSPACE_ID;

  const searchActive = search.trim().length > 0;

  const visibleTemplates = useMemo(() => {
    const query = search.trim().toLowerCase();
    // 公式テンプレートは同梱品なので読み込みを待たない。検索では利用者のものの後ろに並べる。
    const all = [...templates, ...listOfficialTemplates()];
    if (!query) {
      // No search → show only the selected workspace's templates.
      return all.filter((template) => template.workspaceId === selectedWorkspaceId);
    }
    // Searching spans every workspace and matches template or workspace name.
    return all.filter((template) =>
      template.name.toLowerCase().includes(query) ||
      workspaceNameById(template.workspaceId).toLowerCase().includes(query),
    );
  }, [templates, search, selectedWorkspaceId, workspaceNameById]);

  const saveCurrentAsTemplate = useCallback(async () => {
    if (!selectedWorkspaceId) {
      setError(t("template.selectWorkspace"));
      return;
    }
    if (selectedWorkspaceId === OFFICIAL_TEMPLATE_WORKSPACE_ID) {
      setError(t("template.officialSaveDisabled"));
      return;
    }
    if (!currentDocument) {
      setError(t("template.noDocument"));
      return;
    }

    const name = currentDocument.metadata.title || t("untitledTemplate");
    setBusy(true);
    try {
      const template = await getAppRuntime().templates.createTemplate({
        workspaceId: selectedWorkspaceId,
        name,
        document: currentDocument,
      });
      setTemplates((current) => [template, ...current.filter((item) => item.id !== template.id)]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("template.saveFailed"));
    } finally {
      setBusy(false);
    }
  }, [selectedWorkspaceId, currentDocument, t]);

  const renameTemplate = useCallback(async (template: TemplateItem) => {
    const name = editingName.trim();
    if (!name) {
      return;
    }
    setBusy(true);
    try {
      const next = await getAppRuntime().templates.renameTemplate(template.id, name);
      setTemplates((current) => current.map((item) => (item.id === next.id ? next : item)));
      setEditingId(null);
      setEditingName("");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("template.renameFailed"));
    } finally {
      setBusy(false);
    }
  }, [editingName, t]);

  const deleteTemplate = useCallback(async (template: TemplateItem) => {
    setBusy(true);
    try {
      const result = await getAppRuntime().templates.deleteTemplate(template.id);
      if (!result.ok) {
        throw new Error(result.error ?? t("template.deleteFailed"));
      }
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("template.deleteFailed"));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const applyTemplate = useCallback(async (template: TemplateItem) => {
    if (mode === "insert") {
      onInsert?.(template);
    } else {
      // 新規作成は保存と作成を待つので、その間の二度押しで教材が二つできないようにする。
      if (applyingRef.current) {
        return;
      }
      applyingRef.current = true;
      setBusy(true);
      try {
        await onUse?.(template);
      } finally {
        applyingRef.current = false;
        setBusy(false);
      }
    }
    closeGallery();
  }, [mode, onInsert, onUse, closeGallery]);

  if (!open) {
    return null;
  }

  const canSave = Boolean(currentDocument);

  return (
    // `template-gallery-dialog` は面を探すための印 (見た目は ModalFrame が持つ)。
    <ModalFrame open size="xl" onDismiss={closeGallery} surfaceClassName="template-gallery-dialog">
      <ModalHeader
        title={t("action.openTemplateGallery")}
        description={officialSelected && !searchActive
          ? <>{mode === "insert" ? t("template.insertHint") : t("template.createHint")}<br />{t("template.officialHint")}</>
          : mode === "insert" ? t("template.insertHint") : t("template.createHint")}
        onClose={closeGallery}
      />

      <ModalBody className="template-gallery-main" padding="none" scroll="hidden">
        <div className="template-gallery-toolbar">
          <div className="template-gallery-tabs" role="tablist" aria-label={t("template.workspaces")}>
            <button
              type="button"
              role="tab"
              aria-selected={!searchActive && officialSelected}
              className={`template-gallery-tab ${!searchActive && officialSelected ? "active" : ""}`}
              onClick={() => {
                setSearch("");
                setSelectedWorkspaceId(OFFICIAL_TEMPLATE_WORKSPACE_ID);
              }}
            >
              <BadgeCheck size={14} aria-hidden="true" />
              <span>{t("template.officialTab")}</span>
            </button>
            {workspaces.length === 0 ? (
              <span className="template-gallery-tabs-empty">{t("label.noWorkspaces")}</span>
            ) : (
              workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  type="button"
                  role="tab"
                  aria-selected={!searchActive && workspace.id === selectedWorkspaceId}
                  className={`template-gallery-tab ${!searchActive && workspace.id === selectedWorkspaceId ? "active" : ""}`}
                  onClick={() => {
                    setSearch("");
                    setSelectedWorkspaceId(workspace.id);
                  }}
                >
                  <Building2 size={14} aria-hidden="true" />
                  <span>{workspace.name}</span>
                </button>
              ))
            )}
          </div>
          {/* 文字があるときの最初の Esc は検索語だけを消す (ダイアログは閉じない)。 */}
          <SearchField
            className="template-gallery-search"
            size="sm"
            data-modal-initial-focus
            data-owns-escape={search ? "" : undefined}
            value={search}
            placeholder={t("template.searchPlaceholder")}
            aria-label={t("template.searchPlaceholder")}
            onChange={setSearch}
            onKeyDown={(event) => {
              if (event.key === "Escape" && search && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.stopPropagation();
                setSearch("");
              }
            }}
          />
          {canSave && !officialSelected && (
            <Button
              tone="secondary"
              disabled={busy || !selectedWorkspaceId}
              onClick={() => void saveCurrentAsTemplate()}
            >
              {busy ? <Loader2 className="save-state-spinner" size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
              <span>{t("action.saveCurrentDocument")}</span>
            </Button>
          )}
        </div>

        {error && <p className="template-gallery-error" role="alert">{error}</p>}

        <div className="template-gallery-body">
          {loading && templates.length === 0 ? (
            <div className="template-gallery-grid" role="status" aria-label={t("label.loading")}>
              {[0, 1, 2, 3].map((index) => (
                <div className="template-gallery-card template-gallery-card--loading" key={index} aria-hidden="true">
                  <span className="ui-shimmer-surface" />
                  <span className="ui-shimmer-surface" />
                </div>
              ))}
            </div>
          ) : visibleTemplates.length === 0 ? (
            <EmptyState
              className="template-gallery-empty"
              icon={searchActive ? SearchX : LayoutTemplate}
              message={searchActive ? t("template.noMatches") : t("template.emptyTitle")}
              detail={searchActive ? undefined : mode === "insert" ? t("template.emptyInsert") : t("template.emptyCreate")}
            />
          ) : (
            <div className="template-gallery-grid">
              {visibleTemplates.map((template) => (
                <article className="template-gallery-card" key={template.id}>
                  <button
                    type="button"
                    className="template-gallery-card-apply"
                    title={mode === "insert" ? t("template.insertIntoDocument") : t("template.createFromTemplate")}
                    onClick={() => void applyTemplate(template)}
                  >
                    <span className="template-gallery-card-preview" aria-hidden="true">
                      <TemplateThumbnail template={template} />
                    </span>
                    {editingId !== template.id && (
                      <span className="template-gallery-card-meta">
                        <strong>{template.name}</strong>
                        <span>
                          {searchActive ? `${workspaceNameById(template.workspaceId)} ${t("asset.previewSeparator")} ` : ""}
                          {formatTemplateSummary(template, t)}
                        </span>
                      </span>
                    )}
                  </button>

                  {editingId === template.id && (
                    <div className="template-gallery-card-rename">
                      {/* Esc は名前の変更だけを取り消す (ダイアログは閉じない)。変換を確定する Enter では保存しない。 */}
                      <TextField size="sm"
                        type="text"
                        value={editingName}
                        aria-label={t("template.editName")}
                        autoFocus
                        data-owns-escape=""
                        onChange={(event) => setEditingName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing || event.keyCode === 229) {
                            return;
                          }
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void renameTemplate(template);
                          } else if (event.key === "Escape") {
                            event.stopPropagation();
                            setEditingId(null);
                            setEditingName("");
                          }
                        }}
                      />
                      <IconButton label={t("action.save")} size="sm" tone="ghost" onClick={() => void renameTemplate(template)}>
                        <Check size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                  )}

                  {!isOfficialTemplate(template) && <div className="template-gallery-card-actions">
                    <IconButton
                      label={t("action.rename")}
                      size="sm"
                      tone="secondary"
                      onClick={() => {
                        setEditingId(template.id);
                        setEditingName(template.name);
                      }}
                    >
                      <Icon name="rename" size={14} />
                    </IconButton>
                    <IconButton
                      label={t("action.deleteShort")}
                      size="sm"
                      tone="danger"
                      onClick={() => void deleteTemplate(template)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </IconButton>
                  </div>}
                </article>
              ))}
            </div>
          )}
        </div>
      </ModalBody>
    </ModalFrame>
  );
}

/** Thumbnails already drawn this session, keyed by template and revision. */
const templateThumbnailCache = new Map<string, string>();
const TEMPLATE_THUMBNAIL_CACHE_LIMIT = 120;

/**
 * The top half of the template's first page, drawn by the print preview's surface
 * (the same image the workspace cards use), so a template looks like what it prints.
 */
function TemplateThumbnail({ template }: { template: TemplateItem }) {
  const key = `${template.id}:${template.updatedAt}`;
  const [rendered, setRendered] = useState<{ key: string; url: string | null; failed: boolean }>({ key, url: null, failed: false });
  const current = rendered.key === key ? rendered : { key, url: null, failed: false };
  const url = templateThumbnailCache.get(key) ?? current.url;
  const handleRendered = useCallback((dataUrl: string) => {
    if (templateThumbnailCache.size >= TEMPLATE_THUMBNAIL_CACHE_LIMIT) {
      const oldest = templateThumbnailCache.keys().next().value;
      if (oldest !== undefined) templateThumbnailCache.delete(oldest);
    }
    templateThumbnailCache.set(key, dataUrl);
    setRendered({ key, url: dataUrl, failed: false });
  }, [key]);
  const handleFailed = useCallback(() => setRendered({ key, url: null, failed: true }), [key]);
  if (url) {
    // A data URL drawn on this device; Next/Image cannot optimize it.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="template-gallery-card-image" src={url} alt="" draggable={false} />;
  }
  return (
    <>
      {current.failed
        ? <span className="template-gallery-card-fallback"><LayoutTemplate size={18} /></span>
        : <span className="template-gallery-card-shimmer ui-shimmer-surface" />}
      {!current.failed && (
        // 公式テンプレートは指針・解答まで含めた紙面が見本なので、それも見える版で描く。
        <PagedThumbnailRenderer key={key} document={template.document} profile={isOfficialTemplate(template) ? "teacher" : "student"} onRendered={handleRendered} onFailed={handleFailed} />
      )}
    </>
  );
}

function formatTemplateSummary(template: TemplateItem, t: Translate<"workspace">): string {
  const flow = template.document.pageLayout?.flow;
  const columnCount = flow?.type === "columns" ? flow.columnCount : 1;
  const layoutLabel = columnCount > 1
    ? t("template.columns", { replace: { count: columnCount } })
    : t("template.singleColumn");
  // 「段組」と「ブロック n」の語順・区切りは言語で変わるので、連結せず 1 キーに埋める。
  return t("template.summary", { replace: { layout: layoutLabel, blocks: template.document.content.length } });
}
