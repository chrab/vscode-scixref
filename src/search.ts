/**
 * Find the papers of a parsed citation: queries, reference service, scores, proposal.
 *
 * No `vscode` import; the client is passed in (a fake one in tests).
 */

import { ParsedCitation } from "./parse";
import { buildQueries, compoundQuery, Query } from "./query";
import { BEST_MIN_SCORE, Candidate, Doc, FIELDS, propose, rank, score } from "./score";
import { ScixClient } from "./scix";

/** When to ask the SciX reference service. */
export type ReferenceServiceMode = "auto" | "always" | "never";

export interface SearchOptions {
  maxResults?: number;
  referenceService?: ReferenceServiceMode;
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

/** Whether the reference service is asked for this citation. */
export function useReferenceService(c: ParsedCitation, mode: ReferenceServiceMode): boolean {
  if (mode === "never" || Object.keys(c.ids).length > 0) {
    return false;
  }
  return mode === "always" || (c.journal !== null && c.volume !== null && c.page !== null);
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
  const docs = new Map<string, Doc>();
  const queries: Query[] = [];
  const notes: string[] = [];
  const run = async (q: Query): Promise<void> => {
    queries.push(q);
    for (const d of await client.search(q.q, FIELDS, rows, opt.signal)) {
      if (!docs.has(d.bibcode)) {
        docs.set(d.bibcode, d);
      }
    }
  };

  for (const q of buildQueries(c)) {
    await run(q);
  }
  const scored = (): Candidate[] => [...docs.values()].map((d) => score(c, d));
  const best = (): number => Math.max(0, ...scored().map((x) => x.score));
  const compound = compoundQuery(c);
  if (compound && best() < BEST_MIN_SCORE) {
    await run(compound);
  }

  // the reference service: its paper gets a bonus (and is fetched if no query found it)
  let resolved: { bibcode: string; score: number } | null = null;
  if (useReferenceService(c, opt.referenceService ?? "auto")) {
    try {
      const [r] = await client.resolve([c.text], opt.signal);
      if (r?.bibcode) {
        resolved = { bibcode: r.bibcode, score: r.score };
        notes.push(`reference service: ${r.bibcode} (score ${r.score})`);
        if (!docs.has(r.bibcode)) {
          await run({ q: `bibcode:"${r.bibcode}"`, why: "named by the reference service" });
        }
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
