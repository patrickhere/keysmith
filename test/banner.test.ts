import { expect, test } from "bun:test";
import { banner } from "../src/banner";

test.each([[1, 37], [2, 74]] as const)("banner with %i columns per cell fills every row", (cellWidth, width) => {
  const rows = banner(cellWidth);
  expect(rows).toHaveLength(7);
  for (const row of rows) {
    expect(row.map((run) => run.text).join("")).toHaveLength(width);
  }
});

test("k starts with ink on row 1 and merges adjacent cells", () => {
  expect(banner(1, ["k"])[1]).toEqual([
    { text: "█", tone: "ink" },
    { text: " ", tone: "gap" },
    { text: "██", tone: "ink" },
  ]);
});
