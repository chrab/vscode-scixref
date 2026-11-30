/**
 * Scores of SciX documents for a parsed citation (ported from pylamda `refsearch.score`,
 * without the molecule-specific parts) and the proposal.
 *
 * Pure functions, no `vscode` import.
 */

import { ParsedCitation } from "./parse";

/** A SciX document (the fields asked for with `fl`). */
export interface Doc {
  bibcode: string;
  title?: string[];
  author?: string[];
  year?: string;
  pub?: string;
  volume?: string;
  page?: string[];
  doi?: string[];
  doctype?: string;
  property?: string[];
  citation_count?: number;
  /** The SciX collections ("astronomy", "physics", "general", "earthscience", ...). */
  database?: string[];
}

/** A document with its score for the citation. */
export interface Candidate {
  doc: Doc;
  score: number;
  /** Why it scores: "volume", "first author", ... */
  why: string[];
}

/** The fields asked for in each search. */
export const FIELDS = "bibcode,title,author,year,pub,volume,page,doi,doctype,property,citation_count,database";

/**
 * The preferred SciX collections, most preferred first (setting `scixref.collections`).
 * "astrophysics" is the narrow SciX discipline; "astronomy" is the broad ADS collection
 * (also planetary, heliophysics and some unrelated papers).
 */
export const DEFAULT_COLLECTIONS = ["astrophysics", "astronomy", "physics"];

/**
 * The bonus of a document in a preferred collection: 0.1 for the first, 0.05 for the
 * second, 0.03 for the third: 0.1 / (k + 1) for the k-th (counted from 0); only the best of
 * its collections counts.
 */
export function collectionBonus(d: Doc, collections: string[]): { bonus: number; collection: string } | null {
  const ranks = (d.database ?? [])
    .map((x) => collections.findIndex((c) => c.toLowerCase() === x.toLowerCase()))
    .filter((k) => k >= 0);
  if (ranks.length === 0) {
    return null;
  }
  const k = Math.min(...ranks);
  return { bonus: round2(0.1 / (k + 1)), collection: collections[k] };
}

/** Below this score the best candidate is not a clear match (pylamda `BEST_MIN_SCORE`). */
export const BEST_MIN_SCORE = 0.3;
/** The lead the best candidate needs over the second for a proposal (pylamda `BEST_MARGIN`). */
export const BEST_MARGIN = 0.15;

/** Lower case, without accents ("Schröder" → "schroder"). */
export function asciiFold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A name in both German spellings ("Müller" → "muller", "mueller"), lower case, without accents. */
export function nameForms(text: string): string[] {
  const umlauts: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };
  const alt = text.replace(/[äöüÄÖÜß]/g, (ch) => umlauts[ch]);
  return [...new Set([asciiFold(text), asciiFold(alt)])];
}

/**
 * Whether a surname from a citation is the surname of a SciX author ("Yang, Benhui").
 *
 * Equal, or the SciX surname starts or ends with it ("Hernández" = "Hernández Vera",
 * "Tak" = "van der Tak"); accents and umlauts in both spellings (pylamda `is_first_author`).
 */
export function isAuthor(name: string, scixAuthor: string): boolean {
  const surname = scixAuthor.split(",")[0];
  return nameForms(name).some((n) =>
    nameForms(surname).some((s) => s === n || s.startsWith(`${n} `) || s.endsWith(` ${n}`)),
  );
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/**
 * The score of a document for a citation, and why.
 *
 * @param c The citation.
 * @param d The SciX document.
 * @param collections The preferred SciX collections, most preferred first.
 * @returns Score (about 0 to 1.6) and the reasons.
 */
export function score(c: ParsedCitation, d: Doc, collections: string[] = DEFAULT_COLLECTIONS): Candidate {
  let s = 0;
  const why: string[] = [];
  const add = (x: number, reason: string): void => {
    s += x;
    why.push(reason);
  };
  if (c.ids.bibcode && d.bibcode === c.ids.bibcode) {
    add(1, "bibcode");
  }
  if (c.ids.doi && (d.doi ?? []).some((x) => x.toLowerCase() === c.ids.doi!.toLowerCase())) {
    add(1, "DOI");
  }
  if (c.volume && d.volume === c.volume) {
    add(0.3, "volume");
  }
  const pages = (d.page ?? []).map((p) => p.replace(/^0+/, "").toUpperCase());
  if (c.page && pages.includes(c.page.replace(/^0+/, "").toUpperCase())) {
    add(0.3, "page");
  }
  if (c.journal && d.bibcode.includes(c.journal.bibstem)) {
    add(0.1, "journal");
  }
  const authors = d.author ?? [];
  if (c.firstAuthor && authors.length > 0 && isAuthor(c.firstAuthor, authors[0])) {
    add(0.1, "first author");
  }
  const others = c.coAuthors.filter((a) => authors.some((x) => isAuthor(a, x)));
  if (others.length > 0) {
    add(Math.min(0.1 * others.length, 0.2), `co-authors ${others.join(", ")}`);
  }
  if (c.nAuthorsExact !== null && authors.length > 0) {
    if (authors.length === c.nAuthorsExact) {
      add(0.1, "number of authors");
    } else if (authors.length > c.nAuthorsExact + 1) {
      add(-0.1, `${authors.length} authors, ${c.nAuthorsExact} cited`);
    }
  } else if (c.etAl && authors.length === 1) {
    add(-0.1, "single author, et al. cited");
  }
  if ((d.property ?? []).includes("REFEREED")) {
    add(0.1, "refereed");
  }
  if (d.doctype === "article") {
    add(0.05, "journal article");
  }
  if (c.year && d.year === String(c.year + 1)) {
    add(-0.05, "year + 1");
  }
  const coll = collectionBonus(d, collections);
  if (coll) {
    add(coll.bonus, coll.collection);
  }
  return { doc: d, score: round2(s), why };
}

/** Candidates best first: by score, then by citations. */
export function rank(cands: Candidate[]): Candidate[] {
  return [...cands].sort((a, b) => b.score - a.score || (b.doc.citation_count ?? 0) - (a.doc.citation_count ?? 0));
}

/** The proposed candidate (★) and why, or null (pylamda `propose`, plus identifiers). */
export function propose(cands: Candidate[]): { bibcode: string; reason: string } | null {
  const id = cands.filter((c) => c.why.includes("bibcode") || c.why.includes("DOI"));
  if (id.length === 1) {
    return { bibcode: id[0].doc.bibcode, reason: "identifier" };
  }
  let vp = cands.filter((c) => c.why.includes("volume") && c.why.includes("page"));
  if (vp.length > 1) {
    vp = vp.filter((c) => c.why.includes("journal") || c.why.includes("first author"));
  }
  if (vp.length === 1) {
    return { bibcode: vp[0].doc.bibcode, reason: "volume and page match" };
  }
  const [a, b] = rank(cands);
  if (a && a.score >= BEST_MIN_SCORE && round2(a.score - (b?.score ?? 0)) >= BEST_MARGIN) {
    return { bibcode: a.doc.bibcode, reason: "clearly the best" };
  }
  return null;
}
