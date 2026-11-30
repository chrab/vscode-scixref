/**
 * Links and the text inserted after a citation.
 *
 * Pure functions, no `vscode` import.
 */

import { Doc } from "./score";

/** The SciX abstract page of a bibcode ("&" encoded, as ADS links do). */
export function scixUrl(bibcode: string): string {
  return `https://scixplorer.org/abs/${bibcode.replace(/&/g, "%26")}`;
}

/** The doi.org link of a DOI. */
export function doiUrl(doi: string): string {
  return `https://doi.org/${doi}`;
}

/**
 * The text to insert after a citation, from a template.
 *
 * @param template With `{url}`, `{bibcode}`, `{doi}`, `{doiUrl}` (empty if the paper has no DOI).
 * @param bibcode The bibcode.
 * @param doi The DOI, if any.
 */
export function formatInsert(template: string, bibcode: string, doi?: string): string {
  const values: Record<string, string> = {
    url: scixUrl(bibcode),
    bibcode,
    doi: doi ?? "",
    doiUrl: doi ? doiUrl(doi) : "",
  };
  return template.replace(/\{(url|bibcode|doi|doiUrl)\}/g, (_m, k: string) => values[k]);
}

/**
 * The text to insert after a citation: the template filled in, with exactly one blank
 * before and after it (blanks of the template at its ends are dropped).
 */
export function insertText(template: string, bibcode: string, doi?: string): string {
  return ` ${formatInsert(template, bibcode, doi).trim()} `;
}

/** Whether a text has the bibcode already (as is, or "&" encoded in a link). */
export function hasBibcode(text: string, bibcode: string): boolean {
  return text.includes(bibcode) || text.includes(bibcode.replace(/&/g, "%26"));
}

/** "Rab, C.; Kamp, I.; Woitke, P. et al." (up to `max` authors). */
export function authorList(d: Doc, max = 3): string {
  const a = d.author ?? [];
  return a.slice(0, max).join("; ") + (a.length > max ? " et al." : "");
}

/** The first title of a document, without HTML tags. */
export function title(d: Doc): string {
  return (d.title?.[0] ?? "").replace(/<[^>]+>/g, "");
}

/**
 * Where a citation ends in the raw selected text, to insert its link there.
 *
 * With one citation: the end of the selection (without trailing blanks). With several:
 * after the citation's year (and a closing bracket), or after its page if a journal
 * reference follows the year ("Rab 2020, A&A 638, A80").
 *
 * @param raw The selected text, as in the document.
 * @param c The citation: first author, year, page.
 * @param many Whether the selection has several citations.
 * @returns The offset in `raw`.
 */
export function citationEnd(
  raw: string,
  c: { firstAuthor: string | null; year: number | null; page: string | null },
  many: boolean,
): number {
  const end = raw.trimEnd().length;
  if (!many) {
    return end;
  }
  const from = c.firstAuthor ? raw.indexOf(c.firstAuthor) : 0;
  if (from < 0 || c.year === null) {
    return end;
  }
  const yy = String(c.year).slice(2);
  const re = new RegExp(`(?:${c.year}[a-z]?|\\+\\s?${yy})(?![\\p{N}])`, "u");
  const m = re.exec(raw.slice(from));
  if (!m) {
    return end;
  }
  let at = from + m.index + m[0].length;
  if (c.page) {
    const p = raw.indexOf(c.page, at);
    if (p >= 0 && p - at < 40) {
      at = p + c.page.length;
    }
  }
  while (at < raw.length && ")]".includes(raw[at])) {
    at += 1;
  }
  return at;
}
