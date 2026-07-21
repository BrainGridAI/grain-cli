import { describe, expect, it, vi, afterEach } from "vitest";

import { setColorEnabled } from "../src/output/color.js";
import {
  formatDateTime,
  formatDuration,
  parseFormat,
  printItem,
  printItems,
  type Column,
} from "../src/output/format.js";
import { renderTable } from "../src/output/table.js";
import { formatTimestamp } from "../src/commands/helpers.js";

setColorEnabled(false);

interface Row {
  id: string;
  name: string;
}
const columns: Column<Row>[] = [
  { header: "id", get: (r) => r.id },
  { header: "name", get: (r) => r.name },
];

function capture(fn: () => void): string {
  const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    fn();
    return spy.mock.calls.map((c) => String(c[0])).join("");
  } finally {
    spy.mockRestore();
  }
}

afterEach(() => vi.restoreAllMocks());

describe("formatters", () => {
  it("formats durations", () => {
    expect(formatDuration(1800000)).toBe("30m00s");
    expect(formatDuration(5000)).toBe("5s");
    expect(formatDuration(3_660_000)).toBe("1h01m");
    expect(formatDuration(null)).toBe("");
  });

  it("formats transcript timestamps", () => {
    expect(formatTimestamp(9000)).toBe("00:09");
    expect(formatTimestamp(65000)).toBe("01:05");
    expect(formatTimestamp(3_661_000)).toBe("1:01:01");
  });

  it("formats datetimes to a compact UTC form", () => {
    expect(formatDateTime("2025-01-01T09:30:00Z")).toBe("2025-01-01 09:30:00Z");
    expect(formatDateTime(null)).toBe("");
  });
});

describe("parseFormat", () => {
  it("accepts known formats", () => {
    expect(parseFormat("json")).toBe("json");
    expect(parseFormat("CSV")).toBe("csv");
  });
  it("rejects unknown formats", () => {
    expect(() => parseFormat("yaml")).toThrow(/Unknown output format/);
  });
});

describe("printItems", () => {
  it("prints JSON", () => {
    const out = capture(() => printItems([{ id: "1", name: "a" }], columns, { format: "json" }));
    expect(JSON.parse(out)).toEqual([{ id: "1", name: "a" }]);
  });

  it("prints CSV with escaping", () => {
    const out = capture(() =>
      printItems([{ id: "1", name: 'a, "b"' }], columns, { format: "csv" }),
    );
    expect(out.trim()).toBe('id,name\n1,"a, ""b"""');
  });

  it("selects columns via fields", () => {
    const out = capture(() =>
      printItems([{ id: "1", name: "a" }], columns, { format: "csv", fields: ["name"] }),
    );
    expect(out.trim()).toBe("name\na");
  });

  it("shows (no results) for an empty table", () => {
    const out = capture(() => printItems([], columns, { format: "table" }));
    expect(out.trim()).toBe("(no results)");
  });

  it("stringifies array and object cells", () => {
    const cols: Column<{ tags: string[]; meta: object }>[] = [
      { header: "tags", get: (r) => r.tags },
      { header: "meta", get: (r) => r.meta },
    ];
    const out = capture(() =>
      printItems([{ tags: ["a", "b"], meta: { x: 1 } }], cols, { format: "csv" }),
    );
    expect(out.trim()).toBe('tags,meta\n"a, b","{""x"":1}"');
  });
});

describe("printItem", () => {
  it("prints a single object as CSV using its own keys", () => {
    const out = capture(() => printItem({ a: "1", b: "x" }, undefined, { format: "csv" }));
    expect(out.trim()).toBe("a,b\n1,x");
  });

  it("prints a field/value table using provided columns", () => {
    const out = capture(() =>
      printItem({ a: "1" }, [{ header: "Field", get: (r) => r.a }], { format: "table" }),
    );
    expect(out.trim()).toBe("Field  1");
  });

  it("prints JSON when asked", () => {
    const out = capture(() => printItem({ a: 1 }, undefined, { format: "json" }));
    expect(JSON.parse(out)).toEqual({ a: 1 });
  });
});

describe("renderTable", () => {
  it("aligns columns", () => {
    const table = renderTable(["a", "bb"], [["1", "22"], ["333", "4"]]);
    const lines = table.split("\n");
    expect(lines[0]).toBe("a    bb");
    expect(lines[1]).toBe("1    22");
    expect(lines[2]).toBe("333  4 ");
  });

  it("truncates to maxColWidth", () => {
    const table = renderTable(["x"], [["abcdef"]], { maxColWidth: 4 });
    expect(table.split("\n")[1]).toBe("abc…");
  });
});
