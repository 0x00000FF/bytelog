/**
 * Placeholder text for the editor ("Lorem ipsum"), one generator per language, each built the way
 * a well-known generator for that language does it:
 *
 * - Korean  — like 간세네's 한글 Lorem Ipsum (guny.kr/stuff/klorem): random sentences of the
 *   Constitution of the Republic of Korea, as paragraphs of a chosen length, a table, or lists.
 * - Japanese — like wordcounttool.com's Japanese generator: random words, 5–12 per sentence and
 *   3–6 sentences per paragraph, optionally opened by a fixed sample passage. (Our own word list
 *   and sample text; only the approach is the same.)
 * - Chinese — like pinkylam.me's 中文假字生成器: a title of 8–15 characters and paragraphs of
 *   50–100 random traditional characters up to a total length, with punctuation mixed in at the
 *   same rates. (Our own character pool.)
 * - English — the classic "Lorem ipsum dolor sit amet…" words.
 *
 * Everything takes a `random` function so tests can be deterministic.
 */

import { KO_SENTENCES } from "./ko-constitution";

export type LoremLang = "ko" | "ja" | "zh" | "en";
type Rand = () => number;

const int = (rand: Rand, min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const pick = <T,>(rand: Rand, list: readonly T[]) => list[Math.floor(rand() * list.length)];

// ---- Korean --------------------------------------------------------------------------------------

/** Rough paragraph lengths in characters, like klorem's 짧게 / 중간 / 길게 / 아주 길게. */
export const KO_LENGTHS = { short: 100, medium: 200, long: 400, xlong: 800 } as const;
export type KoLength = keyof typeof KO_LENGTHS;

/** One paragraph: sentences until it is at least `length` characters long. */
export function koParagraph(length: KoLength, rand: Rand = Math.random): string {
  const target = KO_LENGTHS[length];
  const out: string[] = [];
  let size = 0;
  while (size < target) {
    const s = pick(rand, KO_SENTENCES);
    out.push(s);
    size += s.length + 1;
  }
  return out.join(" ");
}

/** Cut to at most `chars` characters (0 = no cut), like klorem's 자르기. */
export const truncate = (text: string, chars: number) => (chars > 0 && text.length > chars ? text.slice(0, chars) : text);

export const koParagraphs = (count: number, length: KoLength, cut = 0, rand: Rand = Math.random) =>
  Array.from({ length: count }, () => truncate(koParagraph(length, rand), cut));

/** List items: one sentence each (cut when asked). */
export const koItems = (count: number, cut = 0, rand: Rand = Math.random) =>
  Array.from({ length: count }, () => truncate(pick(rand, KO_SENTENCES), cut));

/** A table: a header row of short words, then rows of sentence fragments. */
export function koTable(rows: number, columns: number, rand: Rand = Math.random): string[][] {
  const word = () => pick(rand, KO_SENTENCES).split(" ")[0].replace(/[은는이가을를의에]$/, "");
  const cell = () => {
    const words = pick(rand, KO_SENTENCES).replace(/\.$/, "").split(" ");
    const start = int(rand, 0, Math.max(0, words.length - 3));
    return words.slice(start, start + int(rand, 1, 3)).join(" ");
  };
  return [Array.from({ length: columns }, word), ...Array.from({ length: rows }, () => Array.from({ length: columns }, cell))];
}

/** Term and description pairs (klorem's 정의 목록). */
export const koDefinitions = (count: number, rand: Rand = Math.random): [string, string][] =>
  Array.from({ length: count }, () => {
    const s = pick(rand, KO_SENTENCES);
    return [s.split(" ").slice(0, 2).join(" ").replace(/[,.]$/, ""), pick(rand, KO_SENTENCES)];
  });

// ---- Japanese -------------------------------------------------------------------------------------

const JA_WORDS = [
  "日本", "時間", "世界", "言葉", "気持ち", "天気", "学校", "会社", "電車", "写真", "音楽", "映画", "料理", "季節",
  "春", "夏", "秋", "冬", "朝", "昼", "夜", "空", "海", "山", "川", "花", "雨", "雪", "風", "光", "町", "道", "家",
  "窓", "机", "本", "手紙", "友達", "先生", "子供", "未来", "今日", "明日", "昨日", "ここ", "そこ", "これ", "それ",
  "静か", "大切", "自由", "簡単", "新しい", "古い", "美しい", "楽しい", "優しい", "小さい", "大きい", "早い", "遅い",
  "明るい", "暗い", "見る", "聞く", "話す", "書く", "読む", "歩く", "走る", "考える", "感じる", "作る", "待つ", "選ぶ",
  "始まる", "終わる", "続く", "変わる", "集まる", "届く", "残る", "そして", "しかし", "また", "ただ", "もう", "まだ",
  "とても", "少し", "いつも", "ときどき",
] as const;

/** The fixed opener ("canonical sample") the Japanese generator can start with. */
export const JA_SAMPLE =
  "これは日本語の組版を確かめるためのダミーテキストです。ひらがな、カタカナ、漢字がまざった文章で、文字の大きさや行間、余白の具合を見ることができます。";

const jaWords = (n: number, rand: Rand) => Array.from({ length: n }, () => pick(rand, JA_WORDS));
const jaSentence = (rand: Rand) => jaWords(int(rand, 5, 12), rand).join(" ") + ".";
const jaParagraph = (rand: Rand) => Array.from({ length: int(rand, 3, 6) }, () => jaSentence(rand)).join(" ");

/** Paragraphs (one string each); "sentences" and "words" give a single paragraph. */
export function jaText(mode: "paragraphs" | "sentences" | "words", count: number, sample: boolean, rand: Rand = Math.random): string[] {
  if (mode === "words") return [jaWords(count, rand).join(" ")];
  if (mode === "sentences") {
    const text = Array.from({ length: count }, () => jaSentence(rand)).join(" ");
    return [sample ? `${JA_SAMPLE} ${text}` : text];
  }
  const paragraphs = Array.from({ length: count }, () => jaParagraph(rand));
  return sample ? [JA_SAMPLE, ...paragraphs] : paragraphs;
}

// ---- Chinese --------------------------------------------------------------------------------------

const ZH_POOL = [...new Set(
  "的一是不了人我在有他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可她裡後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手十用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關並內加化由卻代軍產入先山五太水萬市眼體別處總才場師書比住員九笑性通目華報立馬命張活難神數件安表原車白應路期叫死常提感金何更反合放做系計或司利受光王果親界及今京務制解各任至清物台象記邊共風戰干接它許八特覺望直服毛林題建南度統色字請交愛讓認算論百吃義科怎元社術結六功指思非流每青管夫連遠資隊跟帶花快條院變聯言權往展該領傳近留紅治決周保達辦運武半候七必城父強步完革深區即求品士轉量空甚眾技輕程告江語英基派滿式李息寫呢識極令黃德收臉錢黨倒未持取設始版雙歷越史商千片容研像找友孩站廣改議形委早房音火際則首單據導影失拿網香似斯專石若兵弟誰校讀志飛觀爭究包組造落視濟喜離坐集編陳",
)];
/** Punctuation between runs of characters, weighted like the original (「 opens a short quote). */
const ZH_MARKS = ["。", "，", "？", "，", "！", "，", "、", "，", "；", "，", "。", "：", "，", "。", "「"] as const;

const zhChars = (n: number, rand: Rand) => Array.from({ length: n }, () => pick(rand, ZH_POOL)).join("");

/** A paragraph of about `length` characters, ending in "。". */
function zhParagraph(length: number, rand: Rand): string {
  const target = length - 1;
  let out = "";
  while (out.length < target) {
    const mark = pick(rand, ZH_MARKS);
    if (out.length > 0 && target - out.length > 3) {
      out += mark;
      if (mark === "「") out += zhChars(int(rand, 1, 10), rand) + "」";
    }
    const left = target - out.length;
    const run = left < 20 ? left : 20;
    out += run > 3 ? zhChars(int(rand, 3, run), rand) : zhChars(Math.max(0, run), rand);
  }
  return out + "。";
}

export const ZH_LENGTHS = [100, 200, 300, 500, 1000] as const;

/** A title of 8–15 characters and paragraphs of 50–100 characters adding up to `length`. */
export function zhArticle(length: number, rand: Rand = Math.random): { title: string; paragraphs: string[] } {
  const paragraphs: string[] = [];
  let total = 0;
  while (total < length) {
    const left = length - total;
    const cap = left < 100 ? left : 100;
    let size = cap > 50 ? int(rand, 50, cap) : cap;
    if (left - size < 10) size += left - size;
    const p = zhParagraph(size, rand);
    paragraphs.push(p);
    total += p.length;
  }
  return { title: zhChars(int(rand, 8, 15), rand), paragraphs };
}

// ---- English ---------------------------------------------------------------------------------------

export const EN_OPENING = "Lorem ipsum dolor sit amet, consectetur adipiscing elit.";
const EN_WORDS = (
  "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua " +
  "enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in " +
  "reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa " +
  "qui officia deserunt mollit anim id est laborum"
).split(" ");

const enSentence = (rand: Rand) => {
  const words = Array.from({ length: int(rand, 6, 14) }, () => pick(rand, EN_WORDS));
  const s = words.join(" ");
  return s[0].toUpperCase() + s.slice(1) + ".";
};

export function enParagraphs(count: number, rand: Rand = Math.random): string[] {
  return Array.from({ length: count }, (_, i) => {
    const sentences = Array.from({ length: int(rand, 4, 7) }, () => enSentence(rand));
    if (i === 0) sentences[0] = EN_OPENING;
    return sentences.join(" ");
  });
}
