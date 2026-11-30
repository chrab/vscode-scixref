/**
 * A small client for the SciX REST API (search, reference resolver, BibTeX export).
 *
 * No `vscode` import; `fetch` can be replaced for tests. The token is never put into
 * messages or logs.
 */

import { Doc } from "./score";

export const DEFAULT_API = "https://api.scixplorer.org/v1";

/** An error of the SciX API, with a message for the user. */
export class ScixError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ScixError";
  }
}

/** One result of the reference resolver (`/reference/text`). */
export interface Resolved {
  refstring: string;
  bibcode: string | null;
  score: number;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  apiUrl?: string;
  fetch?: FetchFn;
  /** Gets each request (method, URL path with query, HTTP status and time), for a log. */
  log?: (line: string) => void;
  /** Time limit of each request in milliseconds (default 30 s); 0 for no limit. */
  timeoutMs?: number;
}

/** The default time limit of a request. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** SciX API client. */
export class ScixClient {
  private readonly api: string;
  private readonly fetchFn: FetchFn;
  private readonly log?: (line: string) => void;
  private readonly timeoutMs: number;
  /** Rate limit of the last response, if SciX sent it. */
  rateLimit?: { remaining: number; reset: Date };

  constructor(
    private readonly token: string,
    opt: ClientOptions = {},
  ) {
    this.api = (opt.apiUrl ?? DEFAULT_API).replace(/\/+$/, "");
    this.fetchFn = opt.fetch ?? ((url, init) => fetch(url, init));
    this.log = opt.log;
    this.timeoutMs = opt.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted(); // cancelled before the request: send nothing
    const t0 = Date.now();
    const name = path.split("?")[0];
    // one controller for the caller's cancellation and the time limit
    const ctrl = new AbortController();
    let timedOut = false;
    const timer =
      this.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            ctrl.abort();
          }, this.timeoutMs)
        : undefined;
    const cancel = (): void => ctrl.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      let r: Response;
      try {
        r = await this.fetchFn(`${this.api}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/json",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,
        });
      } catch (err) {
        // a cancellation or the time limit (converted below): as is; else a network error
        if (timedOut || (err as Error).name === "AbortError") {
          throw err;
        }
        throw new ScixError(`SciX request failed: ${(err as Error).message}`);
      }
      this.log?.(`${method} ${path} → ${r.status} (${Date.now() - t0} ms)`);
      const remaining = r.headers.get("x-ratelimit-remaining");
      const reset = r.headers.get("x-ratelimit-reset");
      if (remaining !== null && reset !== null) {
        this.rateLimit = { remaining: Number(remaining), reset: new Date(Number(reset) * 1000) };
      }
      if (r.status === 401) {
        throw new ScixError("SciX rejected the API token (HTTP 401). Set a valid token: 'SciX: Set API token'.", 401);
      }
      if (r.status === 429) {
        const when = this.rateLimit ? ` until ${this.rateLimit.reset.toISOString()}` : "";
        throw new ScixError(`SciX rate limit reached (HTTP 429)${when}.`, 429);
      }
      if (!r.ok) {
        throw new ScixError(`SciX request ${name} failed: HTTP ${r.status}`, r.status);
      }
      return await r.json();
    } catch (err) {
      if (timedOut) {
        this.log?.(`${method} ${path} → no answer within ${this.timeoutMs / 1000} s`);
        throw new ScixError(`SciX did not answer within ${this.timeoutMs / 1000} s (${name}).`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  /**
   * Search SciX.
   *
   * @param q The query.
   * @param fields The fields (`fl`).
   * @param rows The number of documents.
   */
  async search(q: string, fields: string, rows = 25, signal?: AbortSignal): Promise<Doc[]> {
    const params = new URLSearchParams({ q, fl: fields, rows: String(rows) });
    const out = (await this.request("GET", `/search/query?${params}`, undefined, signal)) as {
      response?: { docs?: Doc[] };
    };
    return out.response?.docs ?? [];
  }

  /**
   * Resolve reference strings with the SciX reference service (`POST /reference/text`).
   *
   * @param refs Up to 16 reference strings.
   * @returns One result per resolved string (bibcode null if not resolved).
   */
  async resolve(refs: string[], signal?: AbortSignal): Promise<Resolved[]> {
    const out = (await this.request("POST", "/reference/text", { reference: refs.slice(0, 16) }, signal)) as {
      resolved?: unknown;
    };
    const list = Array.isArray(out.resolved) ? out.resolved : out.resolved ? [out.resolved] : [];
    return list.map((x) => parseResolved(x));
  }

  /** BibTeX of bibcodes (`POST /export/bibtex`). */
  async bibtex(bibcodes: string[], signal?: AbortSignal): Promise<string> {
    const out = (await this.request("POST", "/export/bibtex", { bibcode: bibcodes }, signal)) as { export?: string };
    return out.export ?? "";
  }
}

/**
 * One entry of the reference service's answer: an object `{refstring, score, bibcode}` or
 * the text form `"0.9 1986A&A...170....1G -- Giraud et al., ..."`.
 */
export function parseResolved(x: unknown): Resolved {
  if (typeof x === "string") {
    const m = /^\s*([\d.]+)\s+(\S+)\s+--\s*(.*)$/.exec(x);
    return m ? { score: Number(m[1]), bibcode: valid(m[2]), refstring: m[3] } : { score: 0, bibcode: null, refstring: x };
  }
  const o = (x ?? {}) as Record<string, unknown>;
  return {
    refstring: String(o.refstring ?? o.refstr ?? ""),
    bibcode: valid(typeof o.bibcode === "string" ? o.bibcode : null),
    score: Number(o.score ?? 0),
  };
}

/** A bibcode, or null for the resolver's "not found" values. */
function valid(b: string | null): string | null {
  return b && b.length === 19 && !/^\.+$/.test(b) ? b : null;
}
