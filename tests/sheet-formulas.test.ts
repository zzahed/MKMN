import { describe, expect, it } from "vitest";
import { SheetError, Workbook, colIndex, colName, dropGridMarks, formulaResults, parseAddr, parseSheets, plainNumber, setCell, sheetsText, splitRow } from "../src/core/sheet";

const book = (rows: string[][], name = "Data") => new Workbook([{ name, rows }]);
const calc = (wb: Workbook, f: string, home = "Data") => wb.show(wb.formula(f, home));

describe("addresses", () => {
  it("names columns past Z and reads them back", () => {
    expect(colName(0)).toBe("A");
    expect(colName(25)).toBe("Z");
    expect(colName(26)).toBe("AA");
    expect(colName(701)).toBe("ZZ");
    expect(colIndex("aa")).toBe(26);
    expect(parseAddr("$B$3")).toEqual({ row: 2, col: 1 });
    expect(parseAddr("B")).toBeNull();
  });
  it("splits a row on bars, keeping escaped bars and backslashes", () => {
    expect(splitRow("| a \\| b | c\\\\d |")).toEqual(["a | b", "c\\d"]);
  });
});

describe("numbers as people type them", () => {
  it("reads thousands separators, decimal commas and currency signs", () => {
    expect(plainNumber("1,234.5")).toBe("1234.5");
    expect(plainNumber("3,5")).toBe("3.5");
    expect(plainNumber("€ 1 200")).toBe("1200");
    expect(plainNumber("$42")).toBe("42");
    expect(plainNumber("12%")).toBe("12%");
    expect(plainNumber("apples, pears")).toBe("apples, pears");
    expect(plainNumber("plain")).toBe("plain");
  });
});

describe("reading sheets from text", () => {
  it("names sheets by heading, cleans illegal characters, and drops empty ones", () => {
    const sheets = parseSheets("## Q1/Q2: [plan]\n| a | b |\n|---|---|\n| 1 | 2 |\n## Empty\n\nno table here\n## ***\n| x |");
    // a name left empty by the cleaning is numbered by its place
    expect(sheets.map((s) => s.name)).toEqual(["Q1 Q2   plan", "Sheet3"]);
    expect(sheets[0].rows).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("starts a sheet of its own for a table with no heading", () => {
    expect(parseSheets("| a |\n| 1 |")[0].name).toBe("Sheet1");
  });
  it("takes out the column letters and row numbers a small model draws", () => {
    expect(dropGridMarks([["", "A", "B", "C"], ["1", "x", "2", ""], ["2", "y", "3", ""]])).toEqual([["x", "2"], ["y", "3"]]);
    // without the letters row, a first column of 1, 2, 3 is data
    const data = [["1", "a", "b"], ["2", "c", "d"]];
    expect(dropGridMarks(data)).toBe(data);
    expect(dropGridMarks([["x", "y"]])).toEqual([["x", "y"]]);
    // letters but no row count: only the letters row goes
    expect(dropGridMarks([["#", "A", "B"], ["n", "1", "2"], ["m", "3", "4"]])).toEqual([["n", "1", "2"], ["m", "3", "4"]]);
  });
  it("turns row names in formulas into addresses", () => {
    const [s] = parseSheets([
      "| Item | Jan | Feb |",
      "| Cost | 10 | 20 |",
      "| Transport | 5 | 6 |",
      "| Total | =[Cost]+[Transport] | =SUM([Cost]:[Transport]) |",
      "| Other | =[Cost@Feb] | =[Unknown] |",
      "| Label | =[Cost@Nope] | |",
    ].join("\n"));
    expect(s.rows[3]).toEqual(["Total", "=B2+B3", "=SUM(C2:C3)"]);
    expect(s.rows[4]).toEqual(["Other", "=C2", "=[Unknown]"]);
    expect(s.rows[5][1]).toBe("=[Cost@Nope]");
  });
  it("names a row from the first figure of that row when the formula sits in a label column", () => {
    const [s] = parseSheets("| Price | 10 |\n| =[Price]*2 | |");
    expect(s.rows[1][0]).toBe("=B1*2");
  });
});

describe("writing sheets back", () => {
  it("pads rows, escapes bars, and keeps the separator line", () => {
    expect(sheetsText([{ name: "S", rows: [["a|b", "c"], ["1"]] }])).toBe("## S\n| a\\|b | c |\n|---|---|\n| 1 |  |");
  });
  it("sets a cell, growing the sheet, and refuses positions that are not whole numbers or are too far", () => {
    const src = "## S\n| a | b |\n|---|---|\n| 1 | 2 |";
    expect(setCell(src, 0, 2, 2, " =A2+B2 ")).toContain("|  |  | =A2+B2 |");
    expect(setCell(src, 0, 0.5, 0, "x")).toBe(src);
    expect(setCell(src, 1, 0, 0, "x")).toBe(src);
    expect(setCell(src, 0, 5000, 0, "x")).toBe(src);
    expect(setCell(src, 0, -1, 0, "x")).toBe(src);
    // clearing the last row takes it away
    expect(setCell(src, 0, 1, 0, "").split("\n")).toHaveLength(4);
    expect(setCell("## S\n| a |\n| b |", 0, 1, 0, "")).toBe("## S\n| a |\n|---|");
  });
});

describe("formulas", () => {
  const wb = book([
    ["Name", "Qty", "Price", "Flag"],
    ["Apple", "3", "1.5", "TRUE"],
    ["Pear", "2", "", "false"],
    ["Fig", "5", "2", "text"],
    ["", "=B2*C2", "=B5+1", "=1/0"],
  ]);
  it("does arithmetic with precedence, percent, powers and signs", () => {
    expect(calc(wb, "1+2*3")).toBe("7");
    expect(calc(wb, "(1+2)*3")).toBe("9");
    expect(calc(wb, "2^3^2")).toBe("64");
    expect(calc(wb, "-2+ +3")).toBe("1");
    expect(calc(wb, "50%*4")).toBe("2");
    expect(calc(wb, "10/4-1")).toBe("1.5");
    expect(calc(wb, "1e2+.5")).toBe("100.5");
  });
  it("compares numbers and text, treating an empty cell as 0 next to a number", () => {
    expect(calc(wb, "C3=0")).toBe("TRUE");
    expect(calc(wb, "0=C3")).toBe("TRUE");
    expect(calc(wb, "A2<>\"apple\"")).toBe("FALSE");
    expect(calc(wb, "B2>B3")).toBe("TRUE");
    expect(calc(wb, "B2<B3")).toBe("FALSE");
    expect(calc(wb, "B2>=3")).toBe("TRUE");
    expect(calc(wb, "B2<=2")).toBe("FALSE");
    expect(calc(wb, "\"a\"&B2&C3")).toBe("a3");
  });
  it("reads references, other cells' formulas, and booleans", () => {
    expect(calc(wb, "B6")).toBe("4.5");
    expect(calc(wb, "C6")).toBe("5.5");
    expect(calc(wb, "D2")).toBe("TRUE");
    expect(calc(wb, "D3")).toBe("FALSE");
    expect(calc(wb, "TRUE")).toBe("TRUE");
    expect(calc(wb, "Data!B2+'Data'!B3")).toBe("5");
  });
  it("gives Excel's error codes", () => {
    expect(calc(wb, "D6")).toBe("#DIV/0!");
    expect(calc(wb, "A2+1")).toBe("#VALUE!");
    expect(calc(wb, "NOPE(1)")).toBe("#NAME?");
    expect(calc(wb, "1+")).toBe("#VALUE!");
    expect(calc(wb, "1 2")).toBe("#NAME?");
    expect(calc(wb, "1 ~ 2")).toBe("#NAME?");
    expect(calc(wb, "Missing!A1")).toBe("#REF!");
    expect(calc(wb, "SQRT(-1)")).toBe("#NUM!");
    expect(calc(wb, "POWER(10,400)")).toBe("#NUM!");
    expect(calc(wb, "MOD(1,0)")).toBe("#DIV/0!");
    expect(calc(wb, "AVERAGE(A2:A4)")).toBe("#DIV/0!");
    expect(calc(wb, "PMT(0.1,0,100)")).toBe("#NUM!");
    expect(calc(wb, "IF()")).toBe("#VALUE!");
    expect(calc(wb, "IFERROR()")).toBe("#VALUE!");
    expect(calc(wb, ")")).toBe("#VALUE!");
    expect(calc(wb, "SUM(D2:D6)")).toBe("#DIV/0!");
  });
  it("finds a cycle", () => {
    const c = book([["=B1", "=A1"]]);
    expect(c.show(c.cell("Data", 0, 0))).toBe("#CIRC!");
  });
  it("aggregates ranges and lists", () => {
    expect(calc(wb, "SUM(B2:B4)")).toBe("10");
    expect(calc(wb, "AVG(B2:B4, 2)")).toBe("3");
    expect(calc(wb, "MIN(B2:B4)")).toBe("2");
    expect(calc(wb, "MAX(B2:C4)")).toBe("5");
    expect(calc(wb, "MIN(A2:A4)")).toBe("0");
    expect(calc(wb, "MAX(A2:A4)")).toBe("0");
    expect(calc(wb, "COUNT(B1:C4)")).toBe("5");
    expect(calc(wb, "COUNTA(A1:A5)")).toBe("4");
    expect(calc(wb, "SUMPRODUCT(B2:B4,C2:C4)")).toBe("14.5");
  });
  it("rounds, pays back a loan and takes roots and remainders", () => {
    expect(calc(wb, "ROUND(2.345, 2)")).toBe("2.35");
    expect(calc(wb, "ROUND(7.5)")).toBe("8");
    expect(calc(wb, "PMT(0,10,1000)")).toBe("-100");
    expect(Number(calc(wb, "PMT(0.01,12,1000)"))).toBeCloseTo(-88.85, 2);
    expect(calc(wb, "ABS(-3)")).toBe("3");
    expect(calc(wb, "SQRT(16)")).toBe("4");
    expect(calc(wb, "POWER(2,10)")).toBe("1024");
    expect(calc(wb, "MOD(-7,3)")).toBe("2");
  });
  it("branches with IF, IFERROR, AND, OR and NOT", () => {
    expect(calc(wb, "IF(B2>2,\"big\",\"small\")")).toBe("big");
    expect(calc(wb, "IF(B3>2,\"big\",\"small\")")).toBe("small");
    expect(calc(wb, "IF(1)")).toBe("TRUE");
    expect(calc(wb, "IF(0)")).toBe("FALSE");
    expect(calc(wb, "IF(\"true\",1,2)")).toBe("1");
    expect(calc(wb, "IFERROR(1/0,\"none\")")).toBe("none");
    expect(calc(wb, "IFERROR(1/0)")).toBe("");
    expect(calc(wb, "IFERROR(D6,9)")).toBe("9");
    expect(calc(wb, "IFERROR(D6)")).toBe("");
    expect(calc(wb, "IFERROR(5,9)")).toBe("5");
    expect(calc(wb, "AND(1,TRUE,\"TRUE\")")).toBe("TRUE");
    expect(calc(wb, "AND(1,0)")).toBe("FALSE");
    expect(calc(wb, "OR(0,FALSE,1)")).toBe("TRUE");
    expect(calc(wb, "NOT(0)")).toBe("TRUE");
  });
  it("works with text", () => {
    expect(calc(wb, "LEN(A2)")).toBe("5");
    expect(calc(wb, "UPPER(A3)")).toBe("PEAR");
    expect(calc(wb, "LOWER(\"AbC\")")).toBe("abc");
    expect(calc(wb, "CONCAT(A2,\"-\",B2,C3)")).toBe("Apple-3");
    expect(calc(wb, "CONCATENATE(\"say \"\"hi\"\"\")")).toBe('say "hi"');
    expect(calc(wb, "LEN(1/3)")).toBe("12");
  });
  it("counts and sums with conditions", () => {
    expect(calc(wb, "COUNTIF(B2:B4,\">2\")")).toBe("2");
    expect(calc(wb, "COUNTIF(B2:B4,\"<3\")")).toBe("1");
    expect(calc(wb, "COUNTIF(B2:B4,\"<>3\")")).toBe("2");
    expect(calc(wb, "COUNTIF(B2:B4,\"<=3\")")).toBe("2");
    expect(calc(wb, "COUNTIF(B2:B4,\">=5\")")).toBe("1");
    expect(calc(wb, "COUNTIF(B2:B4,3)")).toBe("1");
    expect(calc(wb, "COUNTIF(A2:A4,\"pear\")")).toBe("1");
    expect(calc(wb, "COUNTIF(A2:A4,\"<>pear\")")).toBe("2");
    expect(calc(wb, "COUNTIF(A2:A4,\">pear\")")).toBe("0");
    expect(calc(wb, "SUMIF(A2:A4,\"Fig\",B2:B4)")).toBe("5");
    expect(calc(wb, "SUMIF(B2:B4,\">2\")")).toBe("8");
  });
  it("reads a range only inside the sheet it names, and refuses one too large to hold", () => {
    expect(calc(wb, "SUM(B1:B1048576)")).toBe("14.5");
    expect(calc(wb, "COUNT(Other!A1:A3)")).toBe("#REF!");
    const wide = new Workbook([{ name: "W", rows: [] }]);
    expect(wide.show(wide.formula("SUM(A1:ZZZ9999)", "W"))).toBe("0");
  });
});

describe("known problems", () => {
  // Bug: a single reference past the end of the sheet is clamped onto the last cell that exists (=A10 on a 3-row sheet reads A3; =Z9 next to itself is #CIRC!) instead of reading an empty cell.
  it.skip("reads a cell past the end of the sheet as empty", () => {
    const wb = book([["1"], ["2"], ["3"]]);
    expect(calc(wb, "A10")).toBe("");
    expect(calc(wb, "A10+1")).toBe("1");
  });
  // Bug: joining a logical value with & gives "true" where a spreadsheet gives "TRUE".
  it.skip("joins a logical value as TRUE or FALSE", () => {
    expect(calc(book([["x"]]), "\"a\"&TRUE")).toBe("aTRUE");
  });
});

describe("the results the model reads", () => {
  it("lists each formula with its value, naming the sheet when there are several", () => {
    const one = parseSheets('| 1 | =A1*2 | ="" |');
    expect(formulaResults(one)).toBe('B1 =A1*2 = 2\nC1 ="" = (empty)');
    const two = parseSheets("## A\n| 1 | =A1+1 |\n## B\n| =A!B1 |");
    expect(formulaResults(two, 1)).toBe("A!B1 =A1+1 = 2");
    expect(formulaResults(two)).toContain("B!A1 =A!B1 = 2");
  });
  it("shows an error as its code", () => {
    expect(String(new SheetError("#N/A"))).toBe("#N/A");
  });
});
