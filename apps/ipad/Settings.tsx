import { useMemo, useState, type ReactNode } from "react";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import { SettingsRow, SettingsSection } from "@/components/ui/settings";
import { Segmented } from "@/components/ui/Segmented";
import { PageSettingsDialog } from "@/components/editor/PageSettingsDialog";
import { ensureOverlayAnchorOffsets } from "@/components/editor/editor-shell/overlay-helpers";
import type { NotebookPreferencesProps } from "@/components/editor/notebook/NotebookPreferences";
import { PaperChoice } from "@/components/editor/notebook/PaperPicture";
import { normalizePageLayout, type PageBackground } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { LINE_HEIGHT_PRESETS } from "@/features/document/application/line-height";
import { notebookSections } from "@/lib/notebook";
import { newDocument, storedChoices, storeChoices } from "./new-note";
import { AiSettings } from "./ai/AiSettings";
import { ExtensionsPanel } from "./Extensions";
import { Reading, Writing } from "./Writing";
import { useNarrow } from "./use-narrow";
import "./settings.css";

interface Category {
  wholeNote?: boolean;
  label: string;
  icon: IconName | "sigma";
  keywords: string;
  content: ReactNode;
}

function Background({ doc, commit, paper, setPaper, firstPage, lastPage }: NotebookPreferencesProps) {
  const board = doc.pageLayout?.preset === "whiteboard";
  const [all, setAll] = useState(board || doc.version === "2.0");
  const mixed = notebookSections(doc).some(s => s.background && s.background !== (doc.pageLayout?.background ?? "none"));
  const change = (background: PageBackground) => {
    if (!all || board) return setPaper(background);
    commit(current => {
      const next = { ...current, pageLayout: { ...normalizePageLayout(current.pageLayout), background },
        content: current.content.map(b => isPageSection(b) && b.background ? { type: b.type, id: b.id } : b) };
      return { ...next, version: requiredSigmaDocVersion(next) };
    });
  };
  return <SettingsSection>
    {!board && <Segmented fill role="group" aria-label="変更する範囲">
      <Button tone="ghost" aria-pressed={!all} onClick={() => setAll(false)}>
        {firstPage === lastPage ? `このページ（${firstPage}）` : `${firstPage}〜${lastPage} ページ`}
      </Button>
      <Button tone="ghost" aria-pressed={all} onClick={() => setAll(true)}>ノート全体</Button>
    </Segmented>}
    {all && mixed && <span>ページごとに異なる背景</span>}
    <PaperChoice label="背景" board={board} value={all && mixed ? "mixed" : all ? doc.pageLayout?.background ?? "none" : paper} change={change}/>
  </SettingsSection>;
}

function LineSpacing({ doc, commit }: NotebookPreferencesProps) {
  const values = new Set(doc.content.flatMap(b => b.type === "paragraph" || b.type === "heading" || b.type === "section" ? [b.lineHeight ?? "auto"] : []));
  if (!values.size) return null;
  const options = [...new Set(["auto", ...LINE_HEIGHT_PRESETS, ...values])];
  return <SettingsRow label="本文の行間" control={<Select variant="field" aria-label="本文の行間"
    value={values.size === 1 ? [...values][0] : ""} placeholder="混在"
    options={options.map(value => ({ value, label: value === "auto" ? "自動" : value + " 行" }))}
    onChange={value => commit(d => ({ ...d, content: d.content.map(b =>
      b.type === "paragraph" || b.type === "heading" || b.type === "section"
        ? { ...b, lineHeight: value === "auto" ? undefined : value } : b) }))}/>}/>;
}

function Defaults() {
  const [choices, set] = useState(storedChoices);
  const note = useMemo(() => newDocument("", { ...choices, kind: "note" }), [choices]);
  const change = (next: typeof choices) => { storeChoices(next); set(next); };
  return <PageSettingsDialog inline="defaults" previewBackground={choices.paper} layout={note.pageLayout} headingNumbering={note.metadata.headingNumbering}
    extraFields={<SettingsSection title="新しいノートの背景"><PaperChoice label="背景" value={choices.paper}
      change={paper => change({ ...choices, paper })}/></SettingsSection>}
    onClose={() => {}} onChange={(layout, headingNumbering) => {
      if (layout.preset === "whiteboard") return;
      change({ ...choices, size: layout.preset, orientation: layout.orientation,
        setup: { pageLayout: layout, headingNumbering } });
    }}/>;
}

export function Settings(props: NotebookPreferencesProps) {
  const { doc, commit, close } = props;
  const [query, search] = useState("");
  const [selected, select] = useState(0);
  const [detail, show] = useState(false);
  const layout = (inline: "paper" | "regions") => <PageSettingsDialog inline={inline}
    layout={doc.pageLayout} previewBackground={props.paper} headingNumbering={doc.metadata.headingNumbering}
    regionActions={inline === "regions" ? {
      header: <Button tone="secondary" onClick={() => props.editRegion("header")}>ヘッダーを編集</Button>,
      footer: <Button tone="secondary" onClick={() => props.editRegion("footer")}>フッターを編集</Button>,
    } : undefined}
    extraFields={inline === "paper" ? <LineSpacing {...props}/> : undefined}
    onClose={close} onChange={(next, headingNumbering) => commit(current => {
      const latest = ensureOverlayAnchorOffsets(current);
      return { ...latest, pageLayout: { ...next, overlay: latest.pageLayout?.overlay },
        metadata: { ...latest.metadata, headingNumbering } };
    })}/>;
  const sheets: Category[] = doc.pageLayout?.preset === "whiteboard" ? [] : [
    { wholeNote: true, label: "用紙と余白", icon: "pageSettings", keywords: "大きさ サイズ A3 A4 B4 B5 幅 高さ 向き 縦 横 カスタム 段組み 列 段数 間隔 区切り線 本文 行間", content: layout("paper") },
    { wholeNote: true, label: "ヘッダーと番号", icon: "header", keywords: "フッター 見出し ページ番号 開始 先頭 題名 編集", content: layout("regions") },
  ];
  const categories: Category[] = [
    ...sheets,
    { label: "背景の模様", icon: "background", keywords: "用紙 無地 横罫 罫線 方眼 ドット 点 コーネル 五線 チェック やること 左右2分割 二分割", content: <Background {...props}/> },
    { label: "新規ノート", icon: "newDocument", keywords: "既定 デフォルト 新しく作る 用紙 背景 余白 向き 段組み ヘッダー フッター", content: <Defaults/> },
    { label: "SIGMA AI", icon: "sigma", keywords: "モデル 思考 挿入 自動 確認 回答 指示文 書き方 読ませる範囲 質問 履歴 会話 使用量 利用枠 リセット", content: <AiSettings/> },
    { label: "書く", icon: "pen", keywords: "ペン 鉛筆 指 Apple Pencil ダブルタップ 握る スクイーズ 消しゴム 大きさ 記録 出力する 書き出す ぐちゃぐちゃ 紙面 固定 図形 感度 長押し 何を消すか 消し方 部分 線ごと 前の道具", content: <Writing {...props}/> },
    { label: "見る", icon: "view", keywords: "表示 倍率 ズーム 拡大 縮小 幅 言葉 言語 日本語 英語 English", content: <Reading {...props}/> },
    { label: "拡張機能", icon: "extensions", keywords: "フォント 書体 追加 配布 更新", content: <section><ExtensionsPanel/></section> },
  ];
  const term = query.normalize("NFKC").trim().toLowerCase();
  const matches = categories.filter(c => (c.label + " " + c.keywords).toLowerCase().includes(term));
  const current = matches.includes(categories[selected]) ? categories[selected] : matches[0];
  // Where there is room for one of them, the list and what was chosen take turns.
  const alone = useNarrow(680) && detail && !!current;
  return <ModalFrame open onDismiss={close} size="xl" surfaceClassName="note-settings" ariaLabel="設定">
    <ModalHeader title={alone ? current.label : "設定"} description={alone && current.wholeNote && "ノート全体"}
      back={alone ? { label: "設定の一覧に戻る", onClick: () => show(false) } : undefined} onClose={close}/>
    <ModalBody padding="none" scroll="hidden" className="note-settings-layout" data-detail={detail}>
      <nav aria-label="設定の分類">
        <SearchField size="lg" aria-label="設定を検索" placeholder="設定を検索" value={query} onChange={search}/>
        {matches.map(({ label, icon }, i) => <Button tone="ghost" key={label} aria-current={matches[i] === current}
          onClick={() => { select(categories.indexOf(matches[i])); show(true); }}>
          {icon === "sigma" ? <SigmaAiMark size={18}/> : <Icon name={icon} size={18}/>}{label}<Icon name="next" size={14}/>
        </Button>)}
        {!matches.length && <span role="status">該当する設定はありません</span>}
      </nav>
      {current && <div className="note-settings-detail" key={current.label}>
        {!alone && <div className="note-settings-title">
          <strong>{current.label}</strong>
          {current.wholeNote && <span>ノート全体</span>}
        </div>}
        {current.content}
      </div>}
    </ModalBody>
  </ModalFrame>;
}
