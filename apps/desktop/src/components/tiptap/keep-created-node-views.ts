import type { Editor } from "@tiptap/core";

const kept = new WeakSet<Editor>();

/**
 * tiptap の `EditorContent` は、画面に付いた時に `createNodeViews()` で node view を入れ直す。
 * 入れ直す関数は毎回新しく作られるので、ProseMirror は本文を全部描き直す。大きい教材では、開くたびに
 * 全段落の DOM を2回作り、1回目の DOM のスタイルと配置まで計算していた。
 *
 * この版の node view は React の node view ではなく (`ReactNodeViewRenderer` を使わない)、エディタを作った時に
 * 渡したものと同じなので、まだ入っていれば入れ直さない。外した後 (`EditorContent` が外れた時に `{}` にする) は、
 * 元どおり入れ直す。React の node view を足す時は、これを使わないこと。
 *
 * 入れ直しは、装飾 (`props.decorations`) と plugin view を読み直す機会も兼ねていた。編集ロックの装飾のように、
 * 作った後に外で決まる値を読むものがあるので、node view はそのままで props だけ読み直させる (描き直さない)。
 */
export function keepCreatedNodeViews(editor: Editor): void {
  if (kept.has(editor)) {
    return;
  }
  kept.add(editor);
  const createNodeViews = editor.createNodeViews.bind(editor);
  editor.createNodeViews = () => {
    if (!editor.isDestroyed && Object.keys(editor.view.props.nodeViews ?? {}).length > 0) {
      editor.view.setProps({});
      return;
    }
    createNodeViews();
  };
}
