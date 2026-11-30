import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { cleanText, extractIds, isSearchable, parseCitations, ParsedCitation, splitCitations, summary } from "../parse";

interface Case {
  note?: string;
  input: string;
  expect: Partial<ParsedCitation>[];
}

/** The table of parser cases: only the fields given in a case are checked. */
const CASES: Case[] = JSON.parse(readFileSync(join(__dirname, "../../test/parse-cases.json"), "utf-8"));
const OPT = { currentYear: 2026 };

describe("parse cases (test/parse-cases.json)", () => {
  for (const c of CASES) {
    it(JSON.stringify(c.input), () => {
      const got = parseCitations(c.input, OPT);
      assert.equal(got.length, c.expect.length, `number of citations: ${JSON.stringify(got, null, 1)}`);
      c.expect.forEach((exp, k) => {
        for (const [field, value] of Object.entries(exp)) {
          assert.deepEqual(
            (got[k] as unknown as Record<string, unknown>)[field],
            value,
            `citation ${k + 1}, field ${field}: ${JSON.stringify(got[k], null, 1)}`,
          );
        }
      });
    });
  }
});

describe("helpers", () => {
  it("removes comment markers and joins lines", () => {
    assert.equal(cleanText("! Rab et al.\n!   2020"), "Rab et al. 2020");
    assert.equal(cleanText("  // a\n  // b"), "a b");
    assert.equal(cleanText("Müller"), "Müller", "NFC");
  });

  it("keeps positions when taking identifiers out", () => {
    const text = "Yang 2010 doi:10.1088/0004-637X/718/2/1062, Smith 1999";
    const r = extractIds(text);
    assert.equal(r.text.length, text.length);
    assert.deepEqual(r.ids, [{ kind: "doi", value: "10.1088/0004-637X/718/2/1062", start: 10 }]);
  });

  it("gives the positions of the citations", () => {
    const text = "Lique et al. (2013), Wiesenfeld & Goldsmith (2014)";
    assert.deepEqual(
      splitCitations(text, OPT).map((p) => [p.start, p.end, text.slice(p.start, p.end)]),
      [
        [0, 19, "Lique et al. (2013)"],
        [21, 50, "Wiesenfeld & Goldsmith (2014)"],
      ],
    );
  });

  it("says whether a citation can be searched", () => {
    const [a] = parseCitations("Rab+ 2021", OPT);
    assert.ok(isSearchable(a));
    const [b] = parseCitations("Smith priv. comm.", OPT);
    assert.ok(!isSearchable(b));
    const [c] = parseCitations("Nature 465, 123", OPT);
    assert.ok(isSearchable(c));
  });

  it("summarises a citation in one line", () => {
    const [a] = parseCitations("Rab, C., Kamp, I. et al. 2020, A&A, 638, A80", OPT);
    assert.equal(summary(a), "Rab, Kamp · et al. · 2020 · A&A 638 A80");
  });

  it("takes extra journals from the settings", () => {
    const [a] = parseCitations("Smith 2010, Mol. Astrophys. 12, 34", { ...OPT, journals: { "mol. astrophys.": "MolAs" } });
    assert.deepEqual([a.journal?.bibstem, a.volume, a.page], ["MolAs", "12", "34"]);
  });
});
