import type { Messages } from "../ko";

export const editorMath: Messages["editorMath"] = {
  input: "数式 (LaTeX)",
  placeholder: "LaTeX",
  preview: "プレビュー",
  numbered: "番号",
  error: "数式エラー",
  palette: "数式入力ツール",
  groups: {
    structures: "構造",
    greek: "ギリシャ文字",
    operators: "演算子",
  },
  structures: {
    frac: "分数",
    sqrt: "平方根",
    root: "累乗根",
    sub: "下付き",
    sup: "上付き",
    sum: "総和",
    int: "積分",
    lim: "極限",
    matrix: "行列",
    cases: "場合分け",
  },
};
