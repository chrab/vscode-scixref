/**
 * SciX search queries for a parsed citation (ported from pylamda `refsearch.search`).
 *
 * Pure functions, no `vscode` import.
 */

import { ParsedCitation } from "./parse";

/** One SciX query and why it is made. */
export interface Query {
  q: string;
  why: string;
}

function quote(s: string): string {
  return `"${s.replace(/"/g, "")}"`;
}

/** The year and the year after (a preprint cited before its journal year). */
function years(year: number): string {
  return `${year}-${year + 1}`;
}

/** An arXiv ID without its version ("2103.01234v2" → "2103.01234"). */
export function arxivBase(id: string): string {
  return id.replace(/v\d+$/, "");
}

/**
 * The queries for a citation, in order.
 *
 * Identifiers give only identifier queries. Otherwise: first author and year; first author
 * with the co-authors (also in any order); journal, volume and page.
 *
 * With preferred collections, the first author and year are also searched in the first
 * of them only: a common name ("Yang et al. 2010") has more papers than one search
 * returns, and most of them are from other fields. Only the first collection, because a
 * broad one such as "physics" would fill the search again (5468 papers of "Yang" in 2010:
 * 53 in astrophysics, 113 in astronomy, 3194 in astronomy or physics).
 *
 * @param c The citation.
 * @param collections The preferred SciX collections ("astronomy", "physics", ...).
 * @returns The queries (empty if the citation has too little to search).
 */
export function buildQueries(c: ParsedCitation, collections: string[] = []): Query[] {
  const out: Query[] = [];
  if (c.ids.bibcode) {
    out.push({ q: `bibcode:${quote(c.ids.bibcode)}`, why: "bibcode" });
  }
  if (c.ids.doi) {
    out.push({ q: `doi:${quote(c.ids.doi)}`, why: "DOI" });
  }
  if (c.ids.arxiv) {
    out.push({ q: `identifier:${quote(`arXiv:${arxivBase(c.ids.arxiv)}`)}`, why: "arXiv ID" });
  }
  if (out.length > 0) {
    return out;
  }
  if (c.firstAuthor && c.year) {
    const first = quote(`^${c.firstAuthor}`);
    out.push({ q: `author:${first} year:${c.year}`, why: "first author and year" });
    if (collections.length > 0) {
      out.push({
        q: `author:${first} year:${c.year} collection:${collections[0]}`,
        why: `first author and year, ${collections[0]}`,
      });
    }
    if (c.coAuthors.length > 0) {
      const co = c.coAuthors
        .slice(0, 3)
        .map((a) => `author:${quote(a)}`)
        .join(" ");
      out.push({ q: `author:${first} ${co} year:${years(c.year)}`, why: "first author and co-authors" });
      // the same names in any order ("Bhatia & Landi" for a paper of Landi & Bhatia)
      out.push({ q: `author:${quote(c.firstAuthor)} ${co} year:${years(c.year)}`, why: "authors in any order" });
    }
  }
  if (c.journal && c.volume && c.page) {
    // by journal, volume and page: also finds a paper with a misspelt author name
    const y = c.year ? ` year:${years(c.year)}` : "";
    out.push({
      q: `bibstem:${quote(c.journal.bibstem)} volume:${c.volume} page:${c.page}${y}`,
      why: "journal, volume and page",
    });
  }
  return out;
}

/**
 * The query for a compound surname ("Hernández Vera"), used when nothing fits well: the
 * first author and the first co-author as one name, if they stand together in the text.
 */
export function compoundQuery(c: ParsedCitation): Query | null {
  const co = c.coAuthors[0];
  if (!c.firstAuthor || !co || !c.year || !c.text.includes(`${c.firstAuthor} ${co}`)) {
    return null;
  }
  return { q: `author:${quote(`^${c.firstAuthor} ${co}`)} year:${years(c.year)}`, why: "compound surname" };
}
