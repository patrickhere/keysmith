const bitmaps = {
  k: ["X...", "X.XX", "X.X.", "XXX.", "XsXX", "Xs.X", "...."],
  e: ["....", "XXXX", "X..X", "XXXX", "Xsss", "XXXX", "...."],
  y: ["....", "X..X", "X..X", "XssX", "XXXX", "...X", "XXXX"],
  s: ["....", "XXXX", "X...", "XXXX", "sssX", "XXXX", "...."],
  m: [".....", "XXXXX", "X.X.X", "X.X.X", "XsXsX", "XsXsX", "....."],
  i: ["X", ".", "X", "X", "X", "X", "."],
  t: [".X..", "XXXX", ".X..", ".X..", ".X..", ".XXX", "...."],
  h: ["X...", "XXX.", "X..X", "XssX", "XssX", "XssX", "...."],
};

const word = ["k", "e", "y", "s", "m", "i", "t", "h"] as const;
type Run = { text: string; tone: "ink" | "shade" | "gap" };

export function banner(cellWidth: 1 | 2, letters: readonly (keyof typeof bitmaps)[] = word): Run[][] {
  const block = "█".repeat(cellWidth);
  const space = " ".repeat(cellWidth);
  return bitmaps.k.map((_, row) => {
    const cells = letters.map((letter) => bitmaps[letter][row]).join(".");
    const runs: Run[] = [];
    for (const cell of cells) {
      const tone = cell === "X" ? "ink" : cell === "s" ? "shade" : "gap";
      const text = tone === "gap" ? space : block;
      const last = runs[runs.length - 1];
      if (last?.tone === tone) last.text += text;
      else runs.push({ text, tone });
    }
    return runs;
  });
}
