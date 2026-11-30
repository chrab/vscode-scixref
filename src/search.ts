/**
 * Find the papers of a parsed citation: queries, reference service, scores, proposal.
 *
 * No `vscode` import; the client is passed in (a fake one in tests).
 */

import { ParsedCitation } from "./parse";
import { buildQueries, compoundQuery, Query } from "./query";
import { BEST_MIN_SCORE, Candidate, DEFAULT_COLLECTIONS, Doc, FIELDS, propose, rank, score } from "./score";
import { ScixClient } from "./scix";

/** When to ask the SciX reference service. */
export type ReferenceServiceMode = "auto" | "always" | "never";

export interface SearchOptions {
  maxResults?: number;
  /** When to ask the SciX reference service (default `never`). */
  referenceService?: ReferenceServiceMode;
  /** The preferred SciX collections, most preferred first (default astrophysics, astronomy, physics). */
  collections?: string[];
  /** Documents per query. */
  rows?: number;
  signal?: AbortSignal;
}

export interface SearchResult {
  /** The best candidates, best first (at most `maxResults`). */
  candidates: Candidate[];
  proposal: { bibcode: string; reason: string } | null;
  /** The queries made, in order. */
  queries: Query[];
  /** What happened besides the queries (reference service, ...). */
  notes: string[];
}

/** Score bonus of the paper the reference service names. */
export const REFERENCE_SERVICE_BONUS = 0.3;

/**
 * When the reference service is asked for this citation.
 *
 * - `"parallel"`: at the same time as the queries (mode `always`);
 * - `"fallback"`: only if no paper of the queries matches volume and page (mode `auto`,
 *   for a full reference with journal, volume and page);
 * - `"no"`: not at all (mode `never`, a citation with identifiers, or too little for `auto`).
 */
export function referenceServicePlan(c: ParsedCitation, mode: ReferenceServiceMode): "parallel" | "fallback" | "no" {
  if (mode === "never" || Object.keys(c.ids).length > 0) {
    return "no";
  }
  if (mode === "always") {
    return "parallel";
  }
  return c.journal !== null && c.volume !== null && c.page !== null ? "fallback" : "no";
}

type Client = Pick<ScixClient, "search" | "resolve">;

/**
 * Search the papers of a citation.
 *
 * @param c The citation.
 * @param client The SciX client.
 * @param opt Number of results, reference service mode, cancellation.
 * @returns The best candidates, the proposal, the queries made and notes.
 */
export async function findPapers(c: ParsedCitation, client: Client, opt: SearchOptions = {}): Promise<SearchResult> {
  const rows = opt.rows ?? 25;
  const collections = opt.collections ?? DEFAULT_COLLECTIONS;
  const docs = new Map<string, Doc>();
  const queries: Query[] = [];
  const notes: string[] = [];
  const add = (found: Doc[]): void => {
    for (const d of found) {
      if (!docs.has(d.bibcode)) {
        docs.set(d.bibcode, d);
      }
    }
  };
  /** Run queries at the same time; merge their documents in query order. */
  const runAll = async (qs: Query[]): Promise<void> => {
    queries.push(...qs);
    const found = await Promise.all(qs.map((q) => client.search(q.q, FIELDS, rows, opt.signal)));
    found.forEach(add);
  };

  const scored = (): Candidate[] => [...docs.values()].map((d) => score(c, d, collections));
  const resolve = () => client.resolve([c.text], opt.signal).then((r) => r[0] ?? null);

  // "parallel": the reference service runs at the same time as the queries
  const plan = referenceServicePlan(c, opt.referenceService ?? "never");
  let resolving = plan === "parallel" ? resolve() : null;
  resolving?.catch(() => undefined); // handled below; avoids an unhandled rejection if a query fails first
  await runAll(buildQueries(c, collections));

  // "fallback": only if no paper matches volume and page
  if (plan === "fallback") {
    const matched = scored().some((x) => x.why.includes("volume") && x.why.includes("page"));
    if (matched) {
      notes.push("reference service: not needed (volume and page match)");
    } else {
      resolving = resolve();
    }
  }

  let resolved: { bibcode: string; score: number } | null = null;
  if (resolving) {
    try {
      const r = await resolving;
      if (r?.bibcode) {
        resolved = { bibcode: r.bibcode, score: r.score };
        notes.push(`reference service: ${r.bibcode} (score ${r.score})`);
      } else {
        notes.push("reference service: not resolved");
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw err;
      }
      notes.push(`reference service failed: ${(err as Error).message}`);
    }
  }

  // second round, only if needed: a compound surname, the paper of the reference service
  const best = Math.max(0, ...scored().map((x) => x.score));
  const more: Query[] = [];
  const compound = compoundQuery(c);
  if (compound && best < BEST_MIN_SCORE) {
    more.push(compound);
  }
  if (resolved && !docs.has(resolved.bibcode)) {
    more.push({ q: `bibcode:"${resolved.bibcode}"`, why: "named by the reference service" });
  }
  await runAll(more);

  const cands = scored().map((x) =>
    resolved && x.doc.bibcode === resolved.bibcode
      ? {
          ...x,
          score: Math.round((x.score + REFERENCE_SERVICE_BONUS) * 100) / 100,
          why: [...x.why, `reference service ${resolved.score}`],
        }
      : x,
  );
  const ranked = rank(cands);
  return { candidates: ranked.slice(0, opt.maxResults ?? 5), proposal: propose(ranked), queries, notes };
}
