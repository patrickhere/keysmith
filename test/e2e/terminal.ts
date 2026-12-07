export function terminalScreen(cols: number, rows: number) {
  const blank = () => Array<string>(cols).fill(" ");
  const grid = Array.from({ length: rows }, blank);
  let x = 0;
  let y = 0;
  let saved: [number, number] = [x, y];
  let pending = "";
  const position = () => {
    x = Math.max(0, Math.min(cols - 1, x));
    y = Math.max(0, Math.min(rows - 1, y));
  };
  function csi(params: string, command: string) {
    const values = params.split(";").map(Number);
    const n = values[0] || 1;
    switch (command) {
      case "H": case "f": y = n - 1; x = (values[1] || 1) - 1; break;
      case "G": case "`": x = n - 1; break;
      case "d": y = n - 1; break;
      case "A": y -= n; break;
      case "B": y += n; break;
      case "C": x += n; break;
      case "D": x -= n; break;
      case "E": y += n; x = 0; break;
      case "F": y -= n; x = 0; break;
      case "s": saved = [x, y]; break;
      case "u": [x, y] = saved; break;
      case "J":
        if (params === "2" || params === "3") for (const row of grid) row.fill(" ");
        else if (!params || params === "0") {
          grid[y]!.fill(" ", x);
          for (const row of grid.slice(y + 1)) row.fill(" ");
        }
        break;
      case "K":
        if (params === "1") grid[y]!.fill(" ", 0, x + 1);
        else grid[y]!.fill(" ", params === "2" ? 0 : x);
        break;
      case "X": grid[y]!.fill(" ", x, x + n); break;
    }
    position();
  }

  return {
    read(chunk: string) {
      pending += chunk;
      let index = 0;
      while (index < pending.length) {
        const char = String.fromCodePoint(pending.codePointAt(index)!);
        if (char === "\x1b") {
          const rest = pending.slice(index);
          const control = /^\x1b(?:\[([0-?]*[ -/]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-~]|[^()[\]])/.exec(rest);
          if (!control) break;
          if (control[2]) csi(control[1]!, control[2]);
          index += control[0].length;
          continue;
        }
        index += char.length;
        if (char === "\r") x = 0;
        else if (char === "\b") x = Math.max(0, x - 1);
        else if (char === "\n") {
          if (y < rows - 1) y++;
          else {
            grid.shift();
            grid.push(blank());
          }
        } else if (char >= " " && char !== "\x7f") {
          if (x < cols) grid[y]![x] = char;
          x += Bun.stringWidth(char);
        }
      }
      pending = pending.slice(index);
    },
    text: () => grid.map((row) => row.join("").trim()).join("\n"),
  };
}
