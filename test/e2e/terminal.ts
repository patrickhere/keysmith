import xterm from "@xterm/headless";

export function terminalScreen(cols: number, rows: number) {
  const term = new xterm.Terminal({ cols, rows, allowProposedApi: true });
  let pending = Promise.resolve();
  return {
    read(chunk: string) {
      pending = pending.then(() => new Promise<void>((resolve) => term.write(chunk, resolve)));
    },
    text() {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < rows; i++) lines.push(buffer.getLine(buffer.viewportY + i)?.translateToString(true).trim() ?? "");
      return lines.join("\n");
    },
    settled: () => pending,
  };
}
