"use client";
const INSERT_INLINE_MATH_EVENT = "sigma-studio:insert-inline-math";
const FORMAT_TEXT_EVENT = "sigma-studio:format-text";
import { requestInlineMathEdit } from "@/components/tiptap/inline-math-extension";
import {
  appendOverlayTextInline,
  type InlineNode
} from "@/features/document";
import {
  getOnlySelectedTextShape
} from "@/features/drawing";
import { createId } from "@/lib/id";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { RefObject } from "react";
import {
  useCallback,
  useEffect
} from "react";
import {
  type OverlayChangeHistory
} from "../page-overlay-types";
import {
  type OverlayInteractionMode
} from "./interaction-mode";
import { formatTextEditor, formatTextShape, type TextShapeCommand } from "./text-format";
import type {
  OverlayShape,
  OverlayShapePatch
} from "./types";

export interface Dependencies {
  shapesRef: RefObject<OverlayShape[]>;
  selectedIdsRef: RefObject<string[]>;
  editingShapeId: string | null;
  updateShape: (patch: OverlayShapePatch, options?: { commit?: boolean; history?: OverlayChangeHistory; }) => void;
  activeTextEditorRef: RefObject<TiptapEditor | null>;
  modeRef: RefObject<OverlayInteractionMode>;
}

export function useOverlayTextCommands({ shapesRef, selectedIdsRef, editingShapeId, updateShape, activeTextEditorRef, modeRef }: Dependencies) {

  const insertContentIntoSelectedTextShape = useCallback((content: InlineNode): void => {
    const shape = getOnlySelectedTextShape(shapesRef.current, selectedIdsRef.current, editingShapeId);
    if (!shape) {
      return;
    }

    updateShape({
      id: shape.id,
      type: shape.type,
      props: {
        blocks: appendOverlayTextInline(shape.props.blocks, content, () => createId("p")),
      },
    }, { commit: true });
  }, [editingShapeId, selectedIdsRef, shapesRef, updateShape]);

  const formatSelectedTextShape = useCallback((command: TextShapeCommand, value?: string): void => {
    const shape = getOnlySelectedTextShape(shapesRef.current, selectedIdsRef.current, editingShapeId);
    const props = shape ? formatTextShape(shape, command, value) : undefined;
    if (shape && props) {
      updateShape({ id: shape.id, type: shape.type, props }, { commit: true });
    }
  }, [editingShapeId, selectedIdsRef, shapesRef, updateShape]);

  useEffect(() => {
    const insertInlineMath = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : null;
      const tex = typeof detail?.tex === "string" ? detail.tex : "";
      const shouldEdit = detail?.edit === true;
      if (detail?.target !== "overlay" || (!tex && !shouldEdit)) {
        return;
      }

      const textEditor = activeTextEditorRef.current;
      if (textEditor?.isFocused) {
        const id = createId("m_inline");
        textEditor
          .chain()
          .focus()
          .insertMathInline({
            id,
            tex,
          })
          .run();
        if (shouldEdit) {
          requestInlineMathEdit(textEditor, id);
        }
        return;
      }

      const id = createId("m_inline");
      insertContentIntoSelectedTextShape({
        type: "mathInline",
        id,
        tex,
        display: "inline",
        semanticRole: "expression",
      });
      if (shouldEdit) {
        requestInlineMathEdit(() => activeTextEditorRef.current, id);
      }
    };

    window.addEventListener(INSERT_INLINE_MATH_EVENT, insertInlineMath);
    return () => window.removeEventListener(INSERT_INLINE_MATH_EVENT, insertInlineMath);
  }, [activeTextEditorRef, insertContentIntoSelectedTextShape]);

  useEffect(() => {
    const formatText = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : null;
      if (detail?.target !== "overlay" || !detail?.command) {
        return;
      }

      const command = detail.command as TextShapeCommand;
      const value = typeof detail.value === "string" ? detail.value : undefined;
      const textEditor = activeTextEditorRef.current;

      const textSession = modeRef.current.id === "overlay.textEditing" || modeRef.current.id === "overlay.tableEditing";
      if (textSession && textEditor && !textEditor.isDestroyed) {
        formatTextEditor(textEditor, command, value);
      } else if (!textSession || (command !== "fontSize" && command !== "fontSizeStep")) {
        formatSelectedTextShape(command, value);
      }
    };

    window.addEventListener(FORMAT_TEXT_EVENT, formatText);
    return () => window.removeEventListener(FORMAT_TEXT_EVENT, formatText);
  }, [activeTextEditorRef, formatSelectedTextShape, modeRef]);
}
