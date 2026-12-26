"use client";

import { useEffect, type RefObject } from "react";

import type { OverlayModeStatus } from "../page-overlay-types";
import {
  findCommandByShortcut,
  getCommandTargetPolicy,
  isRedoAliasShortcut,
  REDO_ALIAS_BINDING,
  shouldDispatchOverlayArrangeShortcut,
  type EditorCommandId,
  type EditorRuntimeCommandDefinition,
  type EditorShortcutOverrides,
} from "@/lib/editor-command-shortcuts";
import type { UiLayoutPreference } from "@/lib/ui-layout-preference";

import { isCommandShortcutBlockedByTarget, isTextEntryTarget } from "./command-shortcut-targets";
import { createEditorCommandRunner, type EditorCommandActionPorts } from "./editor-command-actions";

export interface EditorCommandConfiguration {
  /** 組み込みの一覧に無いコマンド: ユーザーのカスタムコマンドと、追加フォントごとの書体コマンド。 */
  customCommands: readonly EditorRuntimeCommandDefinition[];
  shortcutOverrides: EditorShortcutOverrides;
  commandSettingsLoaded: boolean;
  commandSettingsError: string | null;
}

/** The host projects UI and extension policy into values; this adapter does not read feature stores. */
export interface EditorCommandKeyboardState {
  whiteboard?: boolean;
  isModalSurfaceOpen: boolean;
  uiLayoutMode: UiLayoutPreference["mode"];
  hasOverlaySelection: boolean;
  overlaySelectionLocked: boolean;
  blockedOverlaySelection: boolean;
  overlayModeStatus: OverlayModeStatus | null;
}

export interface EditorCommandRoutingOptions {
  configuration: EditorCommandConfiguration;
  keyboard: EditorCommandKeyboardState;
  actions: EditorCommandActionPorts;
  runShortcutCommandRef: RefObject<(commandId: EditorCommandId) => void>;
  toggleRibbonCollapseRef: RefObject<() => void>;
}

/** `edit.undo` / `edit.redo` なら向き、それ以外は null。 */
function historyShortcutDirection(commandId: string): "undo" | "redo" | null {
  if (commandId === "edit.undo") {
    return "undo";
  }
  return commandId === "edit.redo" ? "redo" : null;
}

const digitTools = [
  "overlay.select", "overlay.rectangle", "overlay.diamond", "overlay.circle", "overlay.arrow",
  "overlay.line", "overlay.freehand", "overlay.text", "overlay.image",
] as const;

function whiteboardDigit(event: KeyboardEvent, overrides: EditorShortcutOverrides) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return null;
  const commandId = digitTools[Number(event.key) - 1];
  // A custom assignment or explicit removal also disables the tool’s numeric alias.
  return overrides[commandId] === undefined ? { commandId, binding: { key: event.key } } : null;
}

function redoAlias(event: KeyboardEvent, overrides: EditorShortcutOverrides) {
  // 自分でキーを変えた人・外した人には当てはめない。数式の欄の中の Ctrl+Y は、連立の型のまま。
  if (overrides["edit.redo"] !== undefined || !isRedoAliasShortcut(event)) return null;
  if (event.target instanceof Element && event.target.closest("math-field")) return null;
  return { commandId: "edit.redo", binding: REDO_ALIAS_BINDING };
}

/** Publish this render's runner in a passive effect, then own the command keydown subscription. */
export function useEditorCommandRouting({
  configuration: { customCommands, shortcutOverrides, commandSettingsLoaded, commandSettingsError },
  keyboard: {
    whiteboard, isModalSurfaceOpen, uiLayoutMode, hasOverlaySelection, overlaySelectionLocked,
    blockedOverlaySelection, overlayModeStatus,
  },
  actions,
  runShortcutCommandRef,
  toggleRibbonCollapseRef,
}: EditorCommandRoutingOptions): void {
  useEffect(() => {
    runShortcutCommandRef.current = createEditorCommandRunner(customCommands, actions);
  });

  useEffect(() => {
    const handleCommandShortcut = (event: KeyboardEvent) => {
      // 「いま他の面が前に出ているか」の抑止。ここは設定の読み込み状況とは無関係。
      // 判定はメニュー経路と共有する (`isModalSurfaceOpen`)。
      if (event.isComposing || isModalSurfaceOpen) {
        return;
      }

      // Word の Ctrl+F1 (リボンの開閉)。docs には無い操作なので
      // EDITOR_COMMAND_SHORTCUTS には登録せず、word 限定の固定キーとして扱う
      // （登録するとショートカット設定に「押しても何も起きないコマンド」が並ぶ）。
      // ユーザー設定のショートカット表とは無関係な固定キーなので、設定の読み込み
      // (commandSettingsLoaded) を待たない — 待つと、デスクトップで設定の読み込みが
      // 終わるまでリボンを開閉できない。
      // Word と同じ Ctrl+F1 だけを見る（⌘F1 は Word のバインドではないし、macOS の
      // 既存コマンドは ⌘ 側に寄せてあるので取り合いになる）。
      const wantsRibbonToggle = uiLayoutMode === "word"
        && event.key === "F1"
        && event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && !event.shiftKey;
      // ユーザーが Ctrl+F1 を自分のコマンドへ割り当てていたらそちらを優先する。
      // 設定がまだ読めていないときは «割り当ては無い» とみなして先にリボンを開閉する
      // — ここで待つと、デスクトップでは設定が読めるまでリボンを開閉できない。
      const settingsReady = commandSettingsLoaded && !commandSettingsError;
      if (wantsRibbonToggle && !(settingsReady && findCommandByShortcut(event, shortcutOverrides, customCommands))) {
        event.preventDefault();
        event.stopPropagation();
        toggleRibbonCollapseRef.current();
        return;
      }

      // ここから先はユーザー設定のショートカット表を引くので、読めていないと引けない。
      if (!settingsReady) {
        return;
      }

      const match = findCommandByShortcut(event, shortcutOverrides, customCommands)
        ?? (whiteboard ? whiteboardDigit(event, shortcutOverrides) : null)
        ?? redoAlias(event, shortcutOverrides);
      if (!match) {
        return;
      }
      // フォーカス面の判定はメニュー経路と共有する 1 箇所へ (`command-shortcut-targets.ts`)。
      // ここでブロックされたときに**イベントを止めない**のが肝 —— 止めなければ MathLive /
      // ProseMirror / ブラウザの既定 undo がそのまま処理する。
      if (isCommandShortcutBlockedByTarget(
        event.target,
        getCommandTargetPolicy(match.commandId, customCommands),
        match.binding,
        historyShortcutDirection(match.commandId),
      )) {
        return;
      }

      const editingOverlayTextOrTable = overlayModeStatus?.id === "overlay.textEditing"
        || overlayModeStatus?.id === "overlay.tableEditing";
      if (!shouldDispatchOverlayArrangeShortcut(match.commandId, {
        hasUnlockedOverlaySelection: hasOverlaySelection
          && !overlaySelectionLocked
          && !blockedOverlaySelection,
        editingOverlayTextOrTable,
        editingTextTarget: isTextEntryTarget(event.target),
      })) {
        return;
      }

      if (
        event.repeat
        && match.commandId !== "view.zoomIn"
        && match.commandId !== "view.zoomOut"
        && match.commandId !== "overlay.arrange.forward"
        && match.commandId !== "overlay.arrange.backward"
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      runShortcutCommandRef.current(match.commandId);
    };

    window.addEventListener("keydown", handleCommandShortcut, true);
    return () => window.removeEventListener("keydown", handleCommandShortcut, true);
  }, [
    whiteboard,
    isModalSurfaceOpen,
    commandSettingsError,
    commandSettingsLoaded,
    uiLayoutMode,
    blockedOverlaySelection,
    customCommands,
    hasOverlaySelection,
    overlayModeStatus,
    overlaySelectionLocked,
    shortcutOverrides,
    runShortcutCommandRef,
    toggleRibbonCollapseRef,
  ]);

}
