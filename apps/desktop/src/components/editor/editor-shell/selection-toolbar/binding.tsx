"use client";

import { OverlayFormatControls } from "../../overlay-canvas/menu-slots";
import { ShapeSelectionTools } from "./ShapeSelectionTools";

import { createContext, useContext, type ReactNode } from "react";

import type { FontFamilyMenuModel } from "@/components/editor/editor-shell/FontFamilyMenuContent";
import type { OverlayActionRequestInput, OverlaySelectionStylePatch, OverlaySelectionSummary } from "@/components/editor/page-overlay-types";
import type { BoxedVariant } from "@/features/document";
import type { FontSizeStepDirection, TextAlign } from "@/features/document";

import type { BlockStructureOptionValue, BlockStyleOptionValue } from "../constants";
import type { BlockStyleToolbarState } from "../toolbar-formatting";

/**
 * 選択バーが上部ツールバーと **同じ状態・同じ操作** を使うための束ね。
 *
 * 状態の持ち主は `EditorShell` のままで、ここは読み書きの窓口だけ。バーは書式の実装を持たず、
 * 上部ツールバーが送るのと同じ要求 (`FORMAT_TEXT_EVENT`・オーバーレイ操作) を送る。
 * そのため、押せる/押せないの判定や跨ぎ選択・AI ロックの扱いは、ツールバーと必ず一致する。
 */
export interface SelectionToolbarTextBinding {
  /** 文字書式 (太字・サイズ・色…) を受けられる選択か。 */
  enabled: boolean;
  disabledReason?: string;
  canBlockStyle: boolean;
  canBlockStructure: boolean;
  canAlign: boolean;
  /** null until the current selection has supplied its effective size. */
  fontSize: number | null;
  fontSizeMixed: boolean;
  /** 書体メニュー。上部ツールバーと同じ中身・同じ操作。 */
  fontFamily: FontFamilyMenuModel;
  /** `paragraph` / `h1`〜`h3`。段落スタイルの対象でなければ空文字。 */
  blockStyle: string;
  blockStructure: BlockStyleToolbarState;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  boxed: boolean;
  boxedVariant: BoxedVariant;
  boxedPaddingY: number;
  /** 角丸の丸め具合 (%)。既定の丸みは 100。 */
  boxedRoundness: number;
  textColor: string;
  textBackgroundColor: string | null;
  textAlign: TextAlign;
  toggleInline: (command: "bold" | "italic" | "underline") => void;
  applyBlockStyle: (style: BlockStyleOptionValue) => void;
  applyBlockStructure: (value: BlockStructureOptionValue | "divider") => void;
  /** 数値の指定。選択全体をこの大きさにそろえる。 */
  setFontSize: (size: number) => void;
  /** ＋ / −。選択の各部分をそれぞれの大きさから 1 段動かす (違いを保つ)。 */
  stepFontSize: (direction: FontSizeStepDirection) => void;
  toggleBoxed: () => void;
  selectBoxedVariant: (variant: BoxedVariant) => void;
  setBoxedPaddingY: (paddingY: number) => void;
  setBoxedRoundness: (roundness: number) => void;
  setTextColor: (color: string) => void;
  setTextBackgroundColor: (color: string | null) => void;
  applyTextAlign: (align: TextAlign) => void;
  insertBoxBlock: () => void;
}

export interface SelectionToolbarShapeBinding {
  whiteboardStylesVisible?: boolean;
  /** 図形を編集できる状況か (AI による編集ロック中は false)。 */
  enabled: boolean;
  selection: OverlaySelectionSummary;
  strokeColor: string | null;
  fillColor: string | null;
  fillOpacity: number;
  applyStyle: (patch: OverlaySelectionStylePatch) => void;
  fillColorPatch: (color: string) => OverlaySelectionStylePatch;
  request: (request: OverlayActionRequestInput) => void;
  /** 素材として保存できる文脈のときだけ渡る。 */
  saveAsMaterial?: () => void;
  /** 選択中の図形だけを PDF に出力する。出力できる環境でだけ渡る。 */
  exportPdf?: () => void;
}

export interface SelectionToolbarBinding {
  text: SelectionToolbarTextBinding;
  shape: SelectionToolbarShapeBinding;
}

const SelectionToolbarContext = createContext<SelectionToolbarBinding | null>(null);

export function SelectionToolbarProvider({
  value,
  children,
}: {
  value: SelectionToolbarBinding;
  children: ReactNode;
}) {
  return (
    <SelectionToolbarContext.Provider value={value}>
      <OverlayFormatControls.Provider value={entry => (
        <ShapeSelectionTools format={entry.controls}
          shape={{ ...value.shape, enabled: value.shape.enabled && !entry.disabled }}
          text={{ ...value.text, enabled: value.text.enabled && !entry.disabled }} />
      )}>
        {children}
      </OverlayFormatControls.Provider>
    </SelectionToolbarContext.Provider>
  );
}

export function useSelectionToolbarBinding(): SelectionToolbarBinding | null {
  return useContext(SelectionToolbarContext);
}
