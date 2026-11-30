/**
 * Parse text that looks like one or more citations into structured citations.
 *
 * Pure functions, no `vscode` import. The rules are ported from pylamda
 * (`catalogue.py`: `parse`, `split_segments`, `_author_names`) and generalised:
 * Unicode names, two-letter surnames, the astronomy short form "Rab+ 2021" / "Rab+21",
 * identifiers (DOI, arXiv ID, bibcode, SciX/ADS link), comment markers of source code.
 *
 * What the parser makes of a text is the {@link ParsedCitation}; the command
 * "SciX: Show parsed citation" shows it, and `test/parse-cases.json` fixes it.
 */

import { JOURNALS } from "./journals";

/** Identifiers found in the text of a citation. */
export interface Ids {
  doi?: string;
  arxiv?: string;
  bibcode?: string;
}

/** One citation, as the parser understands it. */
export interface ParsedCitation {
  /** The part of the (cleaned) text this citation comes from. */
  text: string;
  /** Surname of the first author, as written ("Müller", "van der Tak"). */
  firstAuthor: string | null;
  /** Further surnames, in text order. */
  coAuthors: string[];
  /** "et al.", "+" (astronomy short form), "and co-workers". */
  etAl: boolean;
  /** The number of authors if the text names all of them (no "et al."), else null. */
  nAuthorsExact: number | null;
  year: number | null;
  /** "a" in "2010a". */
  yearSuffix: string | null;
  journal: { text: string; bibstem: string } | null;
  volume: string | null;
  /** First page or article ID ("1062", "L161", "A12"), without leading zeros. */
  page: string | null;
  ids: Ids;
  /** What the parser assumed or could not find. */
  notes: string[];
}

export interface ParseOptions {
  /** More journals: name (lower case) → bibstem. */
  journals?: Record<string, string>;
  /** For two-digit years ("Rab+21"): years up to (this year + 1) are 20xx, the others 19xx. */
  currentYear?: number;
}

// ------------------------------------------------------------------ patterns

const LETTER = "\\p{L}\\p{M}";
/** A four-digit year 1800-2099, with an optional letter ("2010a"). */
const YEAR = /(?<![\p{L}\p{N}])(1[89]\d\d|20\d\d)([a-z])?(?![\p{L}\p{N}])/gu;
/** A two-digit year after "name+" ("Rab+21", "Rab+ 21"). */
const SHORT_YEAR = /(?<=[\p{L}\p{M}]\+\s?)(\d\d)(?![\p{N}])/gu;

const PARTICLE =
  "(?:(?:[Vv]an [Dd]e[nr]?|[Vv]on [Dd]er|[Dd]e [Ll]a|[Dd]e [Ll]os|[Dd]ella|[Dd]el|[Dd]e|[Dd]i|[Dd]u|[Dd]a|[Dd]os|" +
  "[Vv]an|[Vv]on|[Ll]e|[Ll]a|[Tt]en|[Tt]er)\\s+)?";
/** A surname core: "Smith", "McCarthy", "D'Alessio", "O'Brien", "Smith-Jones", "Müller". */
const CORE = "(?:[DLO]['’]\\s?)?\\p{Lu}\\p{Ll}+(?:\\p{Lu}\\p{Ll}+)?(?:[-'’]\\p{Lu}?\\p{Ll}+)*";
const SURNAME = new RegExp(`(?<![${LETTER}'’-])${PARTICLE}${CORE}(?![${LETTER}])`, "gu");

/** What may follow an author name (pylamda `_AFTER_AUTHOR`, plus "+"). */
const AFTER_AUTHOR = /^\s*(?:et\.?\s*al|&|and(?![\p{L}])|,|\+|\p{Lu}\.|\(?(?:1[89]|20)\d\d|$)/u;
/** The same for two-letter surnames ("Li", "Wu"): no "+" ("He+OH" is not an author). */
const AFTER_SHORT_AUTHOR = /^\s*(?:et\.?\s*al|&|and(?![\p{L}])|,|\p{Lu}\.|\(?(?:1[89]|20)\d\d)/u;

/** "et al.", "and co-workers", or "+" right after a name and before a year, separator or the end ("Rab+ 2021"). */
const ET_AL = /et\.?\s*al|(?<=[\p{L}\p{M}])\+(?=\s*(?:\d|[,;)]|$))|\band\s+(?:co-?workers|collaborators)\b/iu;

/** Capitalised words that are not surnames (lower case). */
const NOT_NAMES = new Set(
  (
    // from pylamda
    "from rates rate collision collisions coll downward data scaled using the rotational vibrational excitation " +
    "quantum mechanical study transitions induced atoms molecules by of and with in astron astrophys phys chem rev " +
    "lett mon not soc astrophysical journal vol priv comm private communication see also table extrapolation " +
    "computed calculations ref note notes hyperfine levels spectroscopy corrected transmitted selected points same " +
    "temperatures strictly valid " +
    // general
    "a an as at be by do he if is it me my no on or so to up us we she they this that these those there here " +
    "for but are was were has have had been our its their which who what when where how why paper papers model " +
    "models based taken values value following given adopted prep press submitted accepted erratum arxiv doi " +
    "eq eqs fig figs figure figures sect section sections refs cf ie eg et al appendix chapter " +
    "jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august " +
    "september october november december"
  ).split(/\s+/),
);

/** Words that are journals only when capitalised ("Nature", not "the nature of"). */
const CAPITALISED_JOURNALS = new Set(["nature", "science", "icarus", "atoms", "nature astronomy"]);

const NOTE_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/\bin\s+prep(?:aration)?\b/i, "in preparation: probably not in SciX"],
  [/\bsubmitted\b/i, "submitted: maybe only as a preprint in SciX"],
  [/\bin\s+press\b/i, "in press"],
  [/\bpriv(?:ate)?\.?\s*comm(?:unication)?\b/i, "private communication: not in SciX"],
];

// identifiers
const ID_LINK =
  /https?:\/\/(?:scixplorer\.org|ui\.adsabs\.harvard\.edu|adsabs\.harvard\.edu)\/(?:#?abs\/|cgi-bin\/nph-bib_query\?bibcode=)([^\s/?#]+)\S*/gi;
const ID_DOI = /(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?\b(10\.\d{4,9}\/[^\s"<>]+)/gi;
const ID_ARXIV =
  /(?:arXiv:\s*|https?:\/\/arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)\S*/gi;
const ID_BIBCODE = /(?<![\w.&%])((?:1[89]|20)\d\d[A-Za-z&.]{5}[\dA-Za-z.]{4}[A-Za-z.][\dA-Za-z.]{4}[A-Z.])(?![\w.&])/g;

/** Comment markers at line starts: `//`, `!`, `#`, `%`, `;`, `*`, `--`. */
const COMMENT_LEADER = /^[ \t]*(?:\/\/+|[!#%;*]+|--)[ \t]?/gm;

// ------------------------------------------------------------------ helpers

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface JournalTable {
  re: RegExp;
  map: Map<string, string>;
}

const tableCache = new Map<string, JournalTable>();

/** The journal regex and map, with the user's extra journals. */
function journalTable(extra?: Record<string, string>): JournalTable {
  const key = extra ? JSON.stringify(extra) : "";
  const hit = tableCache.get(key);
  if (hit) {
    return hit;
  }
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries({ ...JOURNALS, ...(extra ?? {}) })) {
    map.set(k.toLowerCase(), v);
  }
  const alts = [...map.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const table = { re, map };
  tableCache.set(key, table);
  return table;
}

interface Match {
  start: number;
  end: number;
  text: string;
}

/** The journal names in a text (capitalisation rule applied). */
function journalsIn(text: string, table: JournalTable): Match[] {
  const out: Match[] = [];
  for (const m of text.matchAll(table.re)) {
    const k = m[0].toLowerCase();
    if (CAPITALISED_JOURNALS.has(k) && !/^\p{Lu}/u.test(m[0])) {
      continue;
    }
    out.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  return out;
}

interface YearMatch extends Match {
  year: number;
  suffix: string | null;
  short: boolean;
}

/** The years of a text, in order: four-digit years and "name+NN". */
function yearsIn(text: string, currentYear: number): YearMatch[] {
  const out: YearMatch[] = [];
  for (const m of text.matchAll(YEAR)) {
    out.push({ start: m.index, end: m.index + m[0].length, text: m[0], year: Number(m[1]), suffix: m[2] ?? null, short: false });
  }
  const pivot = (currentYear % 100) + 1;
  for (const m of text.matchAll(SHORT_YEAR)) {
    const yy = Number(m[1]);
    const year = (yy <= pivot ? 2000 : 1900) + yy;
    out.push({ start: m.index, end: m.index + m[0].length, text: m[0], year, suffix: null, short: true });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Remove trailing punctuation from an identifier (keeps balanced brackets of DOIs). */
function trimId(id: string): string {
  let s = id;
  for (;;) {
    const last = s.slice(-1);
    const unbalanced = (open: string, close: string): boolean => s.split(close).length > s.split(open).length;
    if (".,;:\"'".includes(last) || (last === ")" && unbalanced("(", ")")) || (last === "]" && unbalanced("[", "]"))) {
      s = s.slice(0, -1);
    } else {
      return s;
    }
  }
}

interface FoundId {
  kind: keyof Ids;
  value: string;
  start: number;
}

/**
 * The identifiers of a text, and the text with each identifier replaced by blanks of the
 * same length (so that positions stay the same).
 */
export function extractIds(text: string): { text: string; ids: FoundId[] } {
  const ids: FoundId[] = [];
  let out = text;
  const blank = (start: number, len: number): void => {
    out = out.slice(0, start) + " ".repeat(len) + out.slice(start + len);
  };
  const take = (re: RegExp, kind: keyof Ids, value: (m: RegExpMatchArray) => string): void => {
    for (const m of out.matchAll(re)) {
      const v = value(m);
      if (v) {
        ids.push({ kind, value: v, start: m.index! });
      }
      blank(m.index!, m[0].length);
    }
  };
  take(ID_LINK, "bibcode", (m) => {
    try {
      return decodeURIComponent(trimId(m[1]));
    } catch {
      return trimId(m[1]);
    }
  });
  take(ID_ARXIV, "arxiv", (m) => m[1]);
  take(ID_DOI, "doi", (m) => trimId(m[1]));
  take(ID_BIBCODE, "bibcode", (m) => m[1]);
  return { text: out, ids: ids.sort((a, b) => a.start - b.start) };
}

/** The text without comment markers at line starts, on one line. */
export function cleanText(text: string): string {
  return text.normalize("NFC").replace(COMMENT_LEADER, "").replace(/\s+/g, " ").trim();
}

/** Surnames in the text before the year; author-like ones first (pylamda `_author_names`). */
export function authorNames(head: string, table: JournalTable = journalTable()): string[] {
  const j = journalsIn(head, table)[0];
  const part = j ? head.slice(0, j.start) : head;
  const found: Match[] = [];
  for (const m of part.matchAll(SURNAME)) {
    const words = m[0].toLowerCase().split(/[-'’ ]/);
    if (words.some((w) => NOT_NAMES.has(w)) && !/\s/.test(m[0])) {
      continue;
    }
    if (NOT_NAMES.has(m[0].toLowerCase())) {
      continue;
    }
    found.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  const authorish = (m: Match): boolean => {
    const rest = part.slice(m.end);
    const letters = m.text.replace(/[^\p{L}]/gu, "");
    return letters.length <= 2 ? AFTER_SHORT_AUTHOR.test(rest) : AFTER_AUTHOR.test(rest);
  };
  const named = found.filter(authorish);
  if (named.length === 0) {
    return found.filter((m) => m.text.replace(/[^\p{L}]/gu, "").length >= 3).map((m) => m.text);
  }
  let first = found.indexOf(named[0]);
  // "Storzer Hollenbach 2000": a name directly before the author-like one is the first author
  while (first > 0 && part.slice(found[first - 1].end, found[first].start).trim() === "") {
    first -= 1;
  }
  return found.slice(first).map((m) => m.text);
}

/** Where the text between two cited years splits (pylamda `_cut`; "+" only with blanks around it). */
function cut(between: string, table: JournalTable): number | null {
  const patterns: RegExp[] = [/;|\s\+\s/g, /,\s(?=\p{Lu}\p{Ll})/gu, /&|\band\b/g];
  for (const [k, re] of patterns.entries()) {
    for (const m of between.matchAll(re)) {
      if (k === 1) {
        const rest = between.slice(m.index + m[0].length);
        if (journalsIn(rest, table).some((j) => j.start === 0)) {
          continue; // ", A&A": a journal, not a new author
        }
      }
      if (k === 2 && between[m.index] === "&") {
        // "&" inside a journal name ("A&A") is not a split
        if (journalsIn(between, table).some((j) => j.start <= m.index && m.index < j.end)) {
          continue;
        }
      }
      return m.index;
    }
  }
  return null;
}

/** Parts of a text that cite one paper each, with their start in the text (pylamda `split_segments`). */
export function splitCitations(text: string, opt: ParseOptions = {}): Match[] {
  const table = journalTable(opt.journals);
  const years = yearsIn(text, opt.currentYear ?? new Date().getFullYear());
  const parts: Match[] = [];
  if (years.length <= 1) {
    parts.push({ start: 0, end: text.length, text });
  } else {
    let start = 0;
    years.forEach((y, i) => {
      let end: number;
      if (i + 1 < years.length) {
        const next = years[i + 1].start;
        const c = cut(text.slice(y.end, next), table);
        end = c !== null ? y.end + c : next;
      } else {
        end = text.length;
      }
      parts.push({ start, end, text: text.slice(start, end) });
      start = end;
    });
  }
  // a part without an author-like name is not a citation of its own: merge it into the one before
  const merged: Match[] = [];
  for (const p of parts) {
    const y = yearsIn(p.text, opt.currentYear ?? new Date().getFullYear())[0];
    const head = y ? p.text.slice(0, y.start) : p.text;
    const prev = merged[merged.length - 1];
    if (prev && authorNames(head, table).length === 0) {
      prev.end = p.end;
      prev.text = text.slice(prev.start, prev.end);
    } else {
      merged.push({ ...p });
    }
  }
  // trim separators at both ends
  const out: Match[] = [];
  for (const p of merged) {
    const lead = p.text.length - p.text.replace(/^[\s,;&+]+/, "").length;
    const body = p.text.replace(/^[\s,;&+]+/, "").replace(/[\s,;&]+$|\s\+$/, "");
    if (body.trim()) {
      out.push({ start: p.start + lead, end: p.start + lead + body.length, text: body });
    }
  }
  return out;
}

/**
 * Parse one citation (pylamda `parse`).
 *
 * @param segment The text of one citation.
 * @param opt Extra journals, current year.
 * @returns The citation; `ids` is empty (identifiers are found by {@link parseCitations}).
 */
export function parseCitation(segment: string, opt: ParseOptions = {}): ParsedCitation {
  const table = journalTable(opt.journals);
  const notes: string[] = [];
  const years = yearsIn(segment, opt.currentYear ?? new Date().getFullYear());
  const y = years[0];
  const head = y ? segment.slice(0, y.start) : segment;
  const names = authorNames(head, table);
  const etAl = ET_AL.test(head);

  if (y?.short) {
    notes.push(`two-digit year ${y.text} read as ${y.year}`);
  }
  if (!y) {
    notes.push("no year found");
  }
  if (names.length === 0) {
    notes.push("no author found");
  }
  for (const [re, note] of NOTE_WORDS) {
    if (re.test(segment)) {
      notes.push(note);
    }
  }

  // the journal: the first one after the year, else the last one before it
  const journals = journalsIn(segment, table);
  const after = y ? journals.filter((j) => j.start >= y.end) : [];
  const j = after[0] ?? journals[journals.length - 1] ?? null;
  let volume: string | null = null;
  let page: string | null = null;
  if (j) {
    const vp = /^[\s,.:;]*(?:vol(?:ume)?\.?\s*)?(\d{1,4})(?:\s*\(\d{1,3}\))?\s*(?:[:,]\s*|\s+)(?:pp?\.?\s*)?([A-Z]?\d{1,6})/u.exec(
      segment.slice(j.end),
    );
    if (vp && !(y && vp[1] === String(y.year))) {
      volume = vp[1];
      page = vp[2].replace(/^([A-Z]?)0+(?=\d)/, "$1");
    }
  }

  return {
    text: segment,
    firstAuthor: names[0] ?? null,
    coAuthors: names.slice(1),
    etAl,
    nAuthorsExact: etAl || names.length === 0 ? null : names.length,
    year: y?.year ?? null,
    yearSuffix: y?.suffix ?? null,
    journal: j ? { text: j.text, bibstem: table.map.get(j.text.toLowerCase()) ?? j.text } : null,
    volume,
    page,
    ids: {},
    notes,
  };
}

/**
 * Parse a selected text into citations.
 *
 * Comment markers are removed, identifiers are taken out (each goes to the citation it is
 * in or follows), the rest is split into citations (one year each) and parsed.
 *
 * @param text The selected text.
 * @param opt Extra journals, current year.
 * @returns The citations in text order; empty if the text has neither a citation nor an identifier.
 */
export function parseCitations(text: string, opt: ParseOptions = {}): ParsedCitation[] {
  const clean = cleanText(text);
  const { text: rest, ids } = extractIds(clean);
  const parts = rest.trim() ? splitCitations(rest, opt) : [];
  const out = parts.map((p) => ({ ...parseCitation(p.text.trim(), opt), text: clean.slice(p.start, p.end).trim() }));
  // identifiers: to the citation they are in, or the last one before them
  for (const id of ids) {
    let k = parts.findIndex((p) => id.start >= p.start && id.start < p.end);
    if (k < 0) {
      k = parts.reduce((best, p, i) => (p.start <= id.start ? i : best), parts.length > 0 ? 0 : -1);
    }
    if (k < 0) {
      out.push({ ...parseCitation("", opt), text: id.value, notes: [] });
      k = out.length - 1;
    }
    const c = out[k];
    if (c.ids[id.kind] === undefined) {
      c.ids[id.kind] = id.value;
    }
  }
  for (const c of out) {
    if (Object.keys(c.ids).length > 0) {
      c.notes = c.notes.filter((n) => n !== "no year found" && n !== "no author found");
    }
  }
  return out.filter((c) => c.firstAuthor || c.year || c.journal || Object.keys(c.ids).length > 0);
}

/** Whether a citation has enough for a search: an identifier, author and year, or journal, volume and page. */
export function isSearchable(c: ParsedCitation): boolean {
  return (
    Object.keys(c.ids).length > 0 ||
    (c.firstAuthor !== null && c.year !== null) ||
    (c.journal !== null && c.volume !== null && c.page !== null)
  );
}

/** A one-line summary of a citation: "Rab · et al. · 2020 · A&A 638 A80". */
export function summary(c: ParsedCitation): string {
  const parts: string[] = [];
  if (c.firstAuthor) {
    parts.push([c.firstAuthor, ...c.coAuthors].join(", "));
  }
  if (c.etAl) {
    parts.push("et al.");
  }
  if (c.year) {
    parts.push(`${c.year}${c.yearSuffix ?? ""}`);
  }
  if (c.journal) {
    parts.push([c.journal.bibstem, c.volume, c.page].filter(Boolean).join(" "));
  }
  for (const [k, v] of Object.entries(c.ids)) {
    parts.push(`${k}:${v}`);
  }
  return parts.join(" · ") || "(nothing recognised)";
}
