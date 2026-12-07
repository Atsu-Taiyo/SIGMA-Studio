"use client";

import { BASE_EDITOR_LINE_HEIGHT,BASE_EDITOR_TEXT_COLOR,DEFAULT_FONT_FAMILY_VALUE,TEXT_FORMAT_STATE_EVENT } from "@/components/editor/editor-shell/constants";
import { EMPTY_BLOCK_STYLE_TOOLBAR_STATE,nextBlockStyleToolbarState,normalizeBoxedTextVariant,normalizeToolbarFontFamily,type BlockStyleToolbarState } from "@/components/editor/editor-shell/toolbar-formatting";
import { isMultiEditorTextRunSpan,subscribeTextRunSpan } from "@/components/editor/text-flow/text-run-span";
import { forgetRememberedFontFamily } from "@/components/tiptap/remembered-typing-style";
import { isTextFormatTargetNodeType,type TextFormatStateContext } from "@/components/tiptap/text-format-controller";
import { DEFAULT_BOXED_ROUNDNESS,normalizeBoxedRoundness,normalizeLineHeight,type BoxedVariant,type LineHeight } from "@/features/document";
import { loadEditorFontPreferences, loadRecentFontFamilies, saveRecentFontFamilies, subscribeDefaultFontFamily } from "@/lib/default-font-preference";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useCallback,useEffect,useRef,useState } from "react";

const alwaysOwnInput = () => true;

export function useTextFormattingState(ownsInput: () => boolean = alwaysOwnInput, usesDefaultFont = true) {
  /** `null` = 現在の選択の実効サイズが未取得。推測の値を表示しない。 */
  const [textFontSize, setTextFontSize] = useState<number | null>(null);
  const [textFontSizeMixed, setTextFontSizeMixed] = useState(false);
  const [fontSizeInput, setFontSizeInput] = useState("");
  const [boxedTextPaddingY, setBoxedTextPaddingY] = useState(0);
  const [boxedTextActive, setBoxedTextActive] = useState(false);
  // B/I/U mirror the caret: the editors publish isActive() for each mark on every
  // transaction, so the buttons light up while the caret sits inside a bold run.
  const [boldActive, setBoldActive] = useState(false);
  const [italicActive, setItalicActive] = useState(false);
  const [underlineActive, setUnderlineActive] = useState(false);
  // ブロック種別のトグル (箇条書き / 番号付き / 引用 / コード)。B/I/U と同じで、キャレットが
  // そのブロックの中にいる間ボタンが点く。
  const [blockStyleState, setBlockStyleState] = useState<BlockStyleToolbarState>(
    EMPTY_BLOCK_STYLE_TOOLBAR_STATE,
  );
  const [documentTextFormatTarget, setDocumentTextFormatTarget] = useState<TextFormatStateContext | null>(null);
  // チャンクを跨ぐ本文選択 (text-run-span) の有無。跨ぎドラッグは mousedown/mouseup の
  // ターゲットが別エディタになるため、selectedId だけではリボンの書式ボタンの enable を
  // 表しきれない場面がある (⌘A 直後など)。span が生きている間は書式適用先が確実にあるので、
  // enable 判定へ直接効かせる。同値 setState は React が bail するので、ドラッグ中の
  // span 通知が毎フレーム来ても再レンダーは跨ぎ選択の開始/終了時しか起きない。
  const [hasMultiEditorTextRunSpan, setHasMultiEditorTextRunSpan] = useState(false);
  useEffect(() => subscribeTextRunSpan(() => {
    setHasMultiEditorTextRunSpan(isMultiEditorTextRunSpan());
  }), []);
  const [boxedTextVariant, setBoxedTextVariant] = useState<BoxedVariant>("frame");
  // 角丸の丸め具合 (%)。既定の丸みは 100。
  const [boxedTextRoundness, setBoxedTextRoundness] = useState(DEFAULT_BOXED_ROUNDNESS);
  // The toolbar variant/padding state mirrors the current selection (reset to
  // frame/0 when an unboxed range is selected), so it can't carry "last used".
  // This ref persists the last format the user applied and seeds the next insert.
  const lastBoxedFormatRef = useRef<{ paddingY: number; variant: BoxedVariant; roundness: number }>({ paddingY: 0, variant: "frame", roundness: DEFAULT_BOXED_ROUNDNESS });
  const getLastBoxedFormat = useCallback(() => lastBoxedFormatRef.current, []);
  const rememberBoxedFormat = useCallback((patch: Partial<{ paddingY: number; variant: BoxedVariant; roundness: number }>) => { lastBoxedFormatRef.current = { ...lastBoxedFormatRef.current, ...patch }; }, []);
  const [textColor, setTextColor] = useState("#111111");
  const [textBackgroundColor, setTextBackgroundColor] = useState<string | null>("#fff3c2");
  const [strokeColor, setStrokeColor] = useState<string | null>("#000000");
  const [recentFontFamilies, setRecentFontFamilies] = useState(loadRecentFontFamilies);
  // The font of the text position that last reported one (the toolbar shows this).
  const [fontFamily, setFontFamily] = useState(DEFAULT_FONT_FAMILY_VALUE);
  const preferredFontFamilyRef = useRef(DEFAULT_FONT_FAMILY_VALUE);
  // Formatting commands read this before React commits the new preference (including a reset).
  const getPreferredFontFamily = useCallback(() => preferredFontFamilyRef.current, []);
  const [preferredFontFamily, setPreferredFontFamily] = useState(DEFAULT_FONT_FAMILY_VALUE);
  const fontPreferenceChangedRef = useRef(false);
  // 新しい教材の既定の書体 (null = 使わず、最後に選んだ書体を引き継ぐ)。本文がすでにある教材では
  // その教材の書体を続ける。ツールバーで選んだ書体は、その教材を開いている間だけ続く。
  const defaultFontFamilyRef = useRef<string | null>(null);
  const [defaultFontFamily, setDefaultFontFamily] = useState<string | null>(null);
  const documentFontFamilyRef = useRef<string | null>(null);
  const lastChosenFontFamilyRef = useRef(DEFAULT_FONT_FAMILY_VALUE);
  // Until a text position in this document reports its font, the toolbar shows the font typing
  // here starts with. Left at the bare document default (M PLUS 1p), it named a font that new text
  // no longer uses once a default font is set (TeX unless changed), until the caret entered the body.
  const positionReportedFontRef = useRef(false);
  const showStartingFontFamily = useCallback(() => {
    if (!positionReportedFontRef.current) setFontFamily(normalizeToolbarFontFamily(preferredFontFamilyRef.current));
  }, []);
  const followPreferredFontFamily = useCallback((nextFontFamily: string) => {
    preferredFontFamilyRef.current = nextFontFamily;
    setPreferredFontFamily(nextFontFamily);
  }, []);
  const restartFromDefaultFontFamily = useCallback(() => {
    if (!defaultFontFamilyRef.current) return;
    forgetRememberedFontFamily(window.document);
    followPreferredFontFamily(documentFontFamilyRef.current ?? defaultFontFamilyRef.current);
  }, [followPreferredFontFamily]);
  /** 教材を開いたときに呼ぶ。`documentFontFamily` はその教材の本文の書体 (まだ文字が無ければ null)。 */
  const startDocumentFont = useCallback((documentFontFamily: string | null) => {
    documentFontFamilyRef.current = documentFontFamily;
    positionReportedFontRef.current = false;
    restartFromDefaultFontFamily();
    showStartingFontFamily();
  }, [restartFromDefaultFontFamily, showStartingFontFamily]);
  const [lineHeight, setLineHeight] = useState<LineHeight>("1.75");
  const [lineHeightInput, setLineHeightInput] = useState("1.75");
  const [lineHeightInputError, setLineHeightInputError] = useState<string | null>(null);
  const [lineHeightCustomOpen, setLineHeightCustomOpen] = useState(false);
  const saveEditorFontFamilyPreference = useCallback((nextFontFamily: string) => {
    nextFontFamily = normalizeToolbarFontFamily(nextFontFamily || DEFAULT_FONT_FAMILY_VALUE);
    fontPreferenceChangedRef.current = true;
    lastChosenFontFamilyRef.current = nextFontFamily;
    followPreferredFontFamily(nextFontFamily);
    setRecentFontFamilies(current => {
      const next = [nextFontFamily, ...current.filter(value => value !== nextFontFamily)].slice(0, 8);
      saveRecentFontFamilies(next);
      return next;
    });
    const bridge = getDesktopBridge();
    if (!bridge?.app.saveEditorPreferences) {
      return;
    }
    bridge.app.saveEditorPreferences({ fontFamily: nextFontFamily }).catch((error) => {
      console.warn("Failed to save editor font preference", error);
    });
  }, [followPreferredFontFamily]);

  useEffect(() => {
    let canceled = false;
    let defaultChanged = false;
    const unsubscribe = subscribeDefaultFontFamily((nextDefault) => {
      if (!usesDefaultFont) return;
      defaultChanged = true;
      defaultFontFamilyRef.current = nextDefault;
      setDefaultFontFamily(nextDefault);
      if (nextDefault) {
        restartFromDefaultFontFamily();
      } else {
        forgetRememberedFontFamily(window.document);
        followPreferredFontFamily(lastChosenFontFamilyRef.current);
      }
      showStartingFontFamily();
    });
    loadEditorFontPreferences()
      .then((preferences) => {
        if (canceled) return;
        if (!fontPreferenceChangedRef.current) {
          lastChosenFontFamilyRef.current = normalizeToolbarFontFamily(preferences.fontFamily);
        }
        if (!defaultChanged) {
          defaultFontFamilyRef.current = usesDefaultFont ? preferences.defaultFontFamily : null;
          setDefaultFontFamily(defaultFontFamilyRef.current);
        }
        // 読んでいる間に書体か既定が選ばれたら、そちらが新しい。
        if (fontPreferenceChangedRef.current || (defaultChanged && defaultFontFamilyRef.current)) return;
        if (defaultFontFamilyRef.current) restartFromDefaultFontFamily();
        else followPreferredFontFamily(lastChosenFontFamilyRef.current);
        showStartingFontFamily();
      })
      .catch((error) => {
        console.warn("Failed to load editor font preference", error);
      });

    return () => {
      canceled = true;
      unsubscribe();
    };
  }, [followPreferredFontFamily, restartFromDefaultFontFamily, showStartingFontFamily, usesDefaultFont]);

  useEffect(() => {
    const handleTextFormatState = (event: Event) => {
      if (!ownsInput()) return;
      const detail = event instanceof CustomEvent ? event.detail : null;
      if (!detail) {
        return;
      }

      if (detail.target === "document") {
        const nodeType = detail.nodeType;
        const blockId = typeof detail.blockId === "string" ? detail.blockId : null;
        const nextTarget =
          detail.enabled === true &&
          isTextFormatTargetNodeType(nodeType)
            ? { enabled: true as const, nodeType, blockId }
            : null;
        setDocumentTextFormatTarget((current) => (
          current?.enabled === nextTarget?.enabled &&
          current?.nodeType === nextTarget?.nodeType &&
          current?.blockId === nextTarget?.blockId
            ? current
            : nextTarget
        ));
      }
      setBoldActive(detail.bold === true);
      setItalicActive(detail.italic === true);
      setUnderlineActive(detail.underline === true);
      setBoxedTextActive(detail.boxed === true);
      setBoldActive(detail.bold === true);
      setItalicActive(detail.italic === true);
      setUnderlineActive(detail.underline === true);
      if (typeof detail.boxedPaddingY === "number" && Number.isFinite(detail.boxedPaddingY)) {
        setBoxedTextPaddingY(detail.boxedPaddingY);
      }
      setBoxedTextVariant(normalizeBoxedTextVariant(detail.boxedVariant) ?? "frame");
      setBoxedTextRoundness(normalizeBoxedRoundness(detail.boxedRoundness) ?? DEFAULT_BOXED_ROUNDNESS);
      setBlockStyleState((current) => nextBlockStyleToolbarState(current, detail));
      // The toolbar reflects the actual selection; the last chosen font separately seeds empty input.
      if (detail.fontFamilyMixed === true) {
        positionReportedFontRef.current = true;
        setFontFamily("");
      } else if (typeof detail.fontFamily === "string") {
        positionReportedFontRef.current = true;
        setFontFamily(normalizeToolbarFontFamily(detail.fontFamily));
      }
      if ("fontSizeMixed" in detail || "fontSize" in detail || detail.enabled === false) {
        setTextFontSizeMixed(detail.enabled !== false && detail.fontSizeMixed === true);
      }
      if (typeof detail.fontSize === "number" && Number.isFinite(detail.fontSize) && detail.fontSize > 0) {
        setTextFontSize(detail.fontSize);
      } else if ("fontSize" in detail || detail.enabled === false) {
        // Partial mark-only reports do not invalidate a measured selection size. An
        // explicit null (unmeasurable/new target) clears it, so stale values never leak.
        setTextFontSize(null);
      }
      if (typeof detail.color === "string") {
        setTextColor(detail.color);
      } else if (detail.color === null) {
        setTextColor(BASE_EDITOR_TEXT_COLOR);
      }
      if (typeof detail.backgroundColor === "string") {
        setTextBackgroundColor(detail.backgroundColor);
      } else if (detail.backgroundColor === null) {
        setTextBackgroundColor(null);
      }
      const nextLineHeight = normalizeLineHeight(detail.lineHeight);
      if (nextLineHeight) {
        setLineHeight(nextLineHeight);
      } else if (detail.lineHeight === null) {
        setLineHeight(BASE_EDITOR_LINE_HEIGHT);
      }
    };

    window.addEventListener(TEXT_FORMAT_STATE_EVENT, handleTextFormatState);
    return () => window.removeEventListener(TEXT_FORMAT_STATE_EVENT, handleTextFormatState);
  }, [ownsInput]);

  return { recentFontFamilies, textFontSize, setTextFontSize, textFontSizeMixed, setTextFontSizeMixed, fontSizeInput, setFontSizeInput, boxedTextPaddingY, setBoxedTextPaddingY, boxedTextActive, setBoxedTextActive, boldActive, setBoldActive, italicActive, setItalicActive, underlineActive, setUnderlineActive, blockStyleState, setBlockStyleState, documentTextFormatTarget, setDocumentTextFormatTarget, hasMultiEditorTextRunSpan, setHasMultiEditorTextRunSpan, boxedTextVariant, setBoxedTextVariant, boxedTextRoundness, setBoxedTextRoundness, textColor, setTextColor, textBackgroundColor, setTextBackgroundColor, strokeColor, setStrokeColor, fontFamily, setFontFamily, preferredFontFamily, getPreferredFontFamily, defaultFontFamily, startDocumentFont, lineHeight, setLineHeight, lineHeightInput, setLineHeightInput, lineHeightInputError, setLineHeightInputError, lineHeightCustomOpen, setLineHeightCustomOpen, getLastBoxedFormat, rememberBoxedFormat, saveEditorFontFamilyPreference };
}
