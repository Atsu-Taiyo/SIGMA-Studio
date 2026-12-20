import type { InlineNode, ProblemAreaBlock } from "@/features/document";

import { ENGLISH_SERIF, GOTHIC, NUMERAL, TemplateBuilder, type OfficialTemplateBuild, type RunStyle, runningRegion, templateDocument } from "./build";

/**
 * 英語の教材 3 つ (長文読解・文法・英作文)。英文はすべて自作。紙は A4、英文は Times 系 11pt で
 * 左揃え (両端揃えにすると単語の間が開く)、和文は明朝 10.5pt。見出しだけゴシックの青。
 */

const ACCENT = "#1d4f91";
const EN_LINE = "1.75";
const JA_LINE = "1.7";

function createKit(prefix: string) {
  const b = new TemplateBuilder(prefix, { font: ENGLISH_SERIF, size: 10.5 });
  const en = (source: string, style: RunStyle = {}) => b.text(source, { size: 11, ...style });
  const heading = (text: string, spaceAfterPx = 6, breakBefore = false) => b.p([b.text(text, { font: GOTHIC, bold: true, size: 11, color: ACCENT })], { spaceAfterPx, breakBefore });
  const ja = (source: string | InlineNode[], spaceAfterPx = 4) => b.p(source, { lineHeight: JA_LINE, spaceAfterPx });
  const eng = (source: string | InlineNode[], spaceAfterPx = 4) =>
    b.p(typeof source === "string" ? [en(source)] : source, { lineHeight: EN_LINE, spaceAfterPx, align: "left" });
  const title = (text: string, note: string) => b.p([
    b.text(text, { font: GOTHIC, bold: true, size: 16 }), b.text(`　${note}`, { size: 10 }),
  ], { spaceAfterPx: 14 });
  /** 最初の罫線の上に、1 行ぶんの書く高さを空ける。 */
  const lineGap = () => b.p([b.text(" ")], { lineHeight: "1", spaceAfterPx: 8 });
  const question = (parts: { lead: string; prompt: ProblemAreaBlock[]; hints?: ProblemAreaBlock[]; solution: ProblemAreaBlock[]; breakBefore?: boolean; solutionOnNextPage?: boolean; promptGapPx?: number }) => b.problem({
    breakBefore: parts.breakBefore,
    lead: [b.p(parts.lead, { lineHeight: JA_LINE })],
    prompt: parts.prompt,
    hints: parts.hints,
    solution: [heading("解答", 3, parts.solutionOnNextPage), ...parts.solution],
    numbering: { enabled: true, fontSize: 10.5, fontFamily: NUMERAL, fontWeight: 700, gapPx: 8 },
    layout: { prompt: { marginBottomPx: parts.promptGapPx ?? 12 }, solution: { marginBottomPx: 14 } },
  });
  const page = (docId: string, documentTitle: string, subject: string, content: Parameters<typeof templateDocument>[0]["content"]) => templateDocument({
    docId,
    title: documentTitle,
    pageLayout: {
      preset: "A4",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 26, right: 22, bottom: 22, left: 22 },
      header: runningRegion([b.p([
        b.text(`${subject}　　　　　年　　組　　番　氏名　`, { size: 9 }), b.text("　　　　　　　　　　　　", { size: 9, underline: true }),
      ], { align: "right" })], { heightMm: 7, offsetMm: 12 }),
      footer: runningRegion([b.p([b.text("{page}", { font: NUMERAL, size: 9 })], { align: "center" })], { heightMm: 7, offsetMm: 10 }),
    },
    content,
  });
  return { b, en, heading, ja, eng, title, lineGap, question, page };
}

// ---------------------------------------------------------------- 長文読解

export function createEnglishReadingTemplate(): OfficialTemplateBuild {
  const { b, en, heading, ja, eng, title, lineGap, question, page } = createKit("tpl_en_reading");
  const mark = (label: string, text: string) => [en(`(${label}) `, { bold: true, size: 9 }), en(text, { underline: true })];

  // 段落の番号はリストの番号。設問から「第3段落」のように指せる。
  const passage = b.problem({
    prompt: [
      b.list([
        [en("When the old hardware shop in the town of Millbrook closed, its building stood empty for almost two years. Then a group of neighbors reopened it, not as a shop, but as a “library of things.” Instead of books, its shelves hold drills, tents, sewing machines, and even a large soup pot. Anyone who pays a small yearly fee can borrow them for a week.")],
        [en("The idea came from Nora Bell, a retired teacher. One spring she bought an electric drill to put up a single shelf. “I used it for ten minutes,” she says, “and then "), ...mark("1", "it slept in a cupboard for six years"), en(".” When she asked the people on her street, she found that eleven of them owned a drill, and that hardly any of them had used it more than twice.")],
        [en("At first, some people doubted that the plan would work. They were afraid that tools would come back broken, or would not come back at all. In fact, "), ...mark("2", "the opposite happened"), en(". In the first year, only three of the four hundred items were lost. Members often returned things in better condition than before, because they knew that a neighbor would be the next person to use them.")],
        [en("The library has also changed the town in a way that Nora did not expect. People who come to borrow a ladder stay to talk, and a repair evening is now held there every month. “We started it to save money and space,” Nora says. “"), ...mark("3", "What we really got was a reason to meet"), en(".”")],
      ].map((children) => ({ text: children, body: [] })), { itemSpaceAfterPx: 5, spaceAfterPx: 14 }),
      // 語注は生徒にも要るので、生徒用で隠れるコメントではなく問題文に置く。
      heading("語注", 3),
      // 語の途中で折れないように、3 語ずつで段落を分ける。
      ...[
        [["hardware shop", "金物店"], ["yearly fee", "年会費"], ["in better condition", "よりよい状態で"]],
        [["drill", "電動ドリル"], ["cupboard", "戸棚"], ["ladder", "はしご"]],
      ].map((words) => b.p(words.flatMap(([word, meaning]) => [en(word!), b.text(` ${meaning}　　`)]), { lineHeight: JA_LINE, align: "left" })),
    ],
    layout: { prompt: { marginBottomPx: 26 } },
  });

  const explain = question({
    lead: "下線部 (1) は，具体的にどのようなことを表しているか。日本語で説明せよ。",
    prompt: [lineGap(), ...b.writingLines(2)],
    solution: [ja("買った電動ドリルを，6年間一度も使わずに戸棚にしまったままにしていたこと。"), ja([en("sleep"), b.text(" は，物が使われないまま置かれていることのたとえである。")])],
  });
  const questions = [
    explain,
    question({
      breakBefore: true,
      lead: "下線部 (2) の内容を，第3段落に即して日本語で説明せよ。",
      prompt: [lineGap(), ...b.writingLines(2)],
      solution: [ja("道具が壊れて戻ったり戻ってこなかったりすることはほとんどなく，最初の1年でなくなったのは400点のうち3点だけで，前よりよい状態で返されることも多かったこと。")],
    }),
    question({
      lead: "下線部 (3) を日本語に訳せ。",
      prompt: [lineGap(), ...b.writingLines(2)],
      solution: [ja([b.text("私たちが本当に手に入れたのは，人と会う理由だった。　"), en("what"), b.text(" は「〜するもの」を表す。")])],
    }),
    question({
      lead: "次の質問に英語で答えよ。",
      prompt: [eng("Why did members often return things in better condition than before?", 22), ...b.writingLines(1)],
      solution: [eng([en("Because they knew that a neighbor would be the next person to use them."), b.text("　（第3段落の最後の文）")])],
    }),
    question({
      lead: "本文の内容に合うものを2つ選べ。",
      prompt: [b.list([
        "The old hardware shop became a library of things soon after it closed.",
        "Members pay a fee once a year and can borrow things for a week.",
        "Nora learned that most of her neighbors often used their drills.",
        "The library lost about one third of its items in the first year.",
        "People can go to a repair evening at the library every month.",
      ].map((text) => [en(text)]), { markerStyle: "circled", itemSpaceAfterPx: 3 })],
      solution: [
        ja("②，⑤"),
        ja("①は第1段落の「2年近く空いたままだった」，③は第2段落の「2回より多く使った人はほとんどいない」，④は第3段落の「400点のうち3点」と合わない。", 14),
        heading("全訳", 3),
        b.list([
          "ミルブルックの町の古い金物店が閉店したあと，その建物は2年近く空いたままだった。やがて近所の人たちが集まって，店としてではなく「物の図書館」として，そこを再び開いた。棚にあるのは本ではなく，電動ドリル，テント，ミシン，さらには大きなスープ鍋である。少額の年会費を払えば，だれでも1週間借りることができる。",
          "思いついたのは，元教師のノーラ・ベルさんである。ある春，ノーラさんは棚を1つ取り付けるためだけに電動ドリルを買った。「使ったのは10分でした。そのあと，ドリルは戸棚で6年間眠っていました」と話す。同じ通りの人たちに尋ねると，11人がドリルを持っていて，2回より多く使った人はほとんどいないことが分かった。",
          "はじめは，この計画がうまくいくか疑う人もいた。道具が壊れて戻ってきたり，まったく戻ってこなかったりするのを心配したのである。実際には，その反対のことが起きた。最初の1年でなくなったのは，400点のうち3点だけだった。次に使うのは近所の人だと分かっているので，会員は借りる前よりよい状態で返すことも多かった。",
          "図書館は，ノーラさんが予想しなかった形でも町を変えた。はしごを借りに来た人がそのまま話し込み，今では毎月，修理の夕べが開かれている。「お金と場所を節約するために始めたのですが，本当に手に入ったのは，人と会う理由でした」とノーラさんは話す。",
        ], { itemSpaceAfterPx: 4 }),
      ],
    }),
  ];

  const tags = ["英語", "長文", "読解", "リーディング"];
  b.part("passage", { name: "英語長文 本文と語注", description: "段落番号と下線つきの英文に，語注を添えた問題", tags }, passage);
  b.part("explain", { name: "英語長文 内容説明の設問", description: "下線部を日本語で説明する設問と，答えを書く罫線", tags }, explain);
  return {
    parts: b.parts,
    document: page("official_template_english_reading", "英語長文　本文と設問", "英語長文", [
      title("A Library of Things", "次の英文を読み，あとの問いに答えよ。"), passage, ...questions,
    ]),
  };
}

// ---------------------------------------------------------------- 文法・語法

export function createEnglishGrammarTemplate(): OfficialTemplateBuild {
  const { b, en, heading, ja, eng, title, question, page } = createKit("tpl_en_grammar");

  const point = (name: string, form: string, example: string, translation: string, note: string) => ({
    text: [b.text(name, { font: GOTHIC, bold: true, size: 10.5 }), b.text(`　${form}`)],
    body: [eng(example, 0), ja(`${translation}${note}`, 0)],
  });
  const points = [
    heading("要点"),
    b.list([
      point("今の事実と違うこと", "If + 主語 + 過去形 …，主語 + would / could + 原形 …", "If I had a car, I could drive you to the station.", "車があれば，駅まで送ってあげられるのに。", "be 動詞は，主語に関係なく were が多い。"),
      point("過去の事実と違うこと", "If + 主語 + had + 過去分詞 …，主語 + would / could + have + 過去分詞 …", "If we had left ten minutes earlier, we would have caught the train.", "10分早く出ていたら，電車に間に合ったのに。", "実際には間に合わなかった。"),
      point("かなわない願い", "I wish + 主語 + 過去形 / had + 過去分詞", "I wish I could speak Spanish.", "スペイン語が話せたらなあ。", "今の願いは過去形，過去への後悔は had + 過去分詞で表す。"),
      point("if の省略", "Were / Had を文の初めに出す", "Were it not for water, nothing could live on the earth.", "水がなければ，地球上では何も生きられない。", "If it were not for … の if を省いた形。"),
    ], { itemSpaceAfterPx: 8, spaceAfterPx: 16 }),
  ];

  /**
   * 4択。選択肢は段組みで 1 行に 4 つ並べるので、語句を書きかえても列は動かない。後ろを広く空けて、上の問題文の
   * 選択肢だと分かるようにする (段組みの `spaceAfterPx` は描かれないので、段の中の段落に付ける)。
   * リストにすると行が高くなって問題文から離れるので、番号は文字で打つ。
   */
  const choices = (options: string[]) => b.columns(
    options.map((option, index) => [b.p([b.text(`${"①②③④"[index]} `), en(option)], { lineHeight: "1.2", spaceAfterPx: 14 })]),
    { gapMm: 2 },
  );
  const numbered = (start: number, children: InlineNode[], spaceAfterPx = 0) => b.list([children], { markerStyle: "paren", start, spaceAfterPx });
  const gap = "(　　　　　)";

  const multipleChoice = question({
    // 問題文の「下の間隔」は、途中の段組みの手前にも入る。0 にして選択肢を問題文に寄せる。
    promptGapPx: 0,
    lead: "空所に入る最も適切なものを，①〜④から1つずつ選べ。",
    prompt: [
      numbered(1, [en(`If I ${gap} enough time, I would help you with your homework.`)]), choices(["have", "had", "have had", "will have"]),
      numbered(2, [en(`If you ${gap} me about the meeting yesterday, I would have come.`)]), choices(["tell", "told", "had told", "would tell"]),
      numbered(3, [en(`${gap} it not for your advice, I would not know what to do.`)]), choices(["Were", "Had", "Should", "Did"]),
    ],
    solution: [
      b.list([
        [b.text("②　"), en("would help"), b.text(" から，今の事実と違う仮定である。")],
        [b.text("③　"), en("yesterday"), b.text(" と "), en("would have come"), b.text(" から，過去の事実と違う仮定である。")],
        [b.text("①　"), en("If it were not for your advice"), b.text(" の "), en("if"), b.text(" を省いた形である。")],
      ], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
  });
  const ordering = question({
    breakBefore: true,
    lead: "日本語に合うように，［　］内の語を並べ替えよ。",
    prompt: [
      numbered(1, [b.text("もっと早く起きていたら，朝食を食べられたのに。")]),
      eng("　　If I [ up / had / earlier / gotten ], I could have eaten breakfast.", 18), ...b.writingLines(1),
      numbered(2, [b.text("彼女の電話番号を知っていればなあ。")]),
      eng("　　I [ knew / phone / wish / her / I ] number.", 18), ...b.writingLines(1),
      numbered(3, [b.text("あなたの助けがなかったら，私はその試験に落ちていただろう。")]),
      eng("　　Had it [ for / been / help / not / your ], I would have failed the exam.", 18), ...b.writingLines(1),
    ],
    solution: [
      b.list([
        [en("If I "), en("had gotten up earlier", { bold: true }), en(", I could have eaten breakfast.")],
        [en("I "), en("wish I knew her phone", { bold: true }), en(" number.")],
        [en("Had it "), en("not been for your help", { bold: true }), en(", I would have failed the exam.")],
      ], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
  });
  const rewriting = question({
    lead: "2つの文がほぼ同じ意味になるように，空所に1語ずつ入れよ。",
    prompt: [
      b.list([
        { text: [en("As I don’t live near the sea, I can’t swim every day.")], body: [eng(`If I ${gap} near the sea, I ${gap} swim every day.`, 0)] },
        { text: [en("I didn’t bring a map, so we got lost.")], body: [eng(`If I ${gap} ${gap} a map, we would not have gotten lost.`, 0)] },
        { text: [en("I am sorry that I can’t play the piano.")], body: [eng(`I ${gap} I ${gap} play the piano.`, 0)] },
      ], { markerStyle: "paren", itemSpaceAfterPx: 8 }),
    ],
    solution: [
      b.list([
        [en("lived / could"), b.text("　今の事実を言いかえるので，過去形を使う。")],
        [en("had / brought"), b.text("　過去の事実を言いかえるので，had + 過去分詞を使う。")],
        [en("wish / could"), b.text("　今かなわない願いなので，過去形を使う。")],
      ], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
  });

  const tags = ["英語", "英文法", "語法", "演習"];
  b.part("choice", { name: "英文法 4択の問題", description: "選択肢を1行に4つ並べた空所補充", tags }, multipleChoice);
  b.part("ordering", { name: "英文法 整序の問題", description: "日本語と語群，答えを書く罫線", tags }, ordering);
  b.part("rewriting", { name: "英文法 書きかえの問題", description: "ほぼ同じ意味の文に書きかえる空所補充", tags }, rewriting);
  return {
    parts: b.parts,
    document: page("official_template_english_grammar", "英文法　要点と演習", "英文法", [
      title("仮定法", "要点を確かめてから，問題に取り組もう。"), ...points, multipleChoice, ordering, rewriting,
    ]),
  };
}

// ---------------------------------------------------------------- 英作文

export function createEnglishWritingTemplate(): OfficialTemplateBuild {
  const { b, en, heading, ja, eng, title, question, page } = createKit("tpl_en_writing");
  const numbered = (start: number, text: string) => b.list([text], { markerStyle: "paren", start, spaceAfterPx: 26 });

  const translation = question({
    lead: "次の日本語を英語に直せ。",
    prompt: [
      numbered(1, "駅に着いたとき，電車はもう出ていた。"), ...b.writingLines(2, { spaceAfterPx: 14 }),
      numbered(2, "彼が何を言おうとしているのか，私には分からなかった。"), ...b.writingLines(2, { spaceAfterPx: 14 }),
      numbered(3, "毎日30分歩くことは，健康を保つよい方法だ。"), ...b.writingLines(2),
    ],
    hints: [
      heading("考え方", 3),
      b.list([
        "「着いた」と「出ていた」は，どちらが先に起きたことかを考える。",
        "「何を〜か」は，疑問詞のあとを「主語 + 動詞」の順にする。",
        "「〜することは」を主語にするときは，動名詞で始める。",
      ], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
    solution: [
      b.list([
        { text: [en("When I got to the station, the train had already left.")], body: [ja("先に起きた「電車が出た」を had + 過去分詞で表す。", 0)] },
        { text: [en("I could not understand what he was trying to say.")], body: [ja("what was he trying としない。文の中の疑問文は「主語 + 動詞」の順になる。", 0)] },
        { text: [en("Walking for thirty minutes every day is a good way to stay healthy.")], body: [ja("主語は Walking なので，動詞は is になる。", 0)] },
      ], { markerStyle: "paren", itemSpaceAfterPx: 4 }),
    ],
  });

  const essay = question({
    breakBefore: true,
    solutionOnNextPage: true,
    lead: "次の問いに対するあなたの考えを，理由を2つ挙げて，60〜80語の英語で書け。",
    prompt: [
      eng("Should high school students have a part-time job?", 30),
      ...b.writingLines(12, { spaceAfterPx: 4 }),
      b.p("（　　　　　語）", { align: "right" }),
    ],
    hints: [
      heading("組み立て", 3),
      b.list([
        [b.text("意見　"), en("I think (that) … / I do not think (that) …")],
        [b.text("理由1　"), en("First, …"), b.text("　理由のあとに，具体的な例を1文足す。")],
        [b.text("理由2　"), en("Second, …"), b.text("　1つめと違う面から書く。")],
        [b.text("まとめ　"), en("In this way, … / For these reasons, …")],
      ], { itemSpaceAfterPx: 2 }),
    ],
    solution: [
      eng(ESSAY_ANSWER, 4),
      ja("（訳）高校生はアルバイトをしてもよいと思う。第一に，学校では学びにくい，年齢の違う人たちと働く方法を学べる。第二に，お金をかせぐことで，その価値が分かるようになる。自分のお金で何かを買うときは，より慎重に考えるものだ。もちろん勉強は大切なので，働くのは週末だけにするべきだ。このようにすれば，授業に遅れることなく成長できる。", 10),
      heading("直し方の例", 3),
      b.list([
        { text: [en("Students should to work."), b.text("　→　"), en("Students should work.", { bold: true })], body: [ja("助動詞のあとは，動詞の原形を置く。", 0)] },
        { text: [en("They can get many money."), b.text("　→　"), en("They can get a lot of money.", { bold: true })], body: [ja("money は数えられない名詞なので，many は使わない。", 0)] },
        { text: [en("I agree. Because it is a good experience."), b.text("　→　"), en("I agree because it is a good experience.", { bold: true })], body: [ja("Because で始まる部分だけで，1つの文にしない。", 0)] },
      ], { itemSpaceAfterPx: 4 }),
    ],
  });

  const tags = ["英語", "英作文", "ライティング"];
  b.part("translation", { name: "英作文 和文英訳", description: "日本語の文と，英文を書く罫線・考え方・解答", tags }, translation);
  b.part("essay", { name: "英作文 意見を書く課題", description: "英語の問いと書く欄，組み立て・解答例・直し方", tags }, essay);
  return {
    parts: b.parts,
    document: page("official_template_english_writing", "英作文　課題と書く欄", "英作文", [
      title("英作文", "和文英訳と意見文"), translation, essay,
    ]),
  };
}

/** 意見文の解答例。課題の語数 (60〜80語) に収める。 */
export const ESSAY_ANSWER = "I think high school students should be allowed to have a part-time job. First, they can learn how to work with people of different ages, which is difficult to learn at school. Second, earning money helps them understand its value. When they buy something with their own money, they think more carefully. Of course, studying is important, so they should work only on weekends. In this way, they can grow without falling behind in class.";
