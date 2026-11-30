import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { authorList, formatInsert, hasBibcode, insertText, scixUrl, title } from "../format";
import { parseCitations } from "../parse";
import { buildQueries, compoundQuery } from "../query";
import { collectionBonus, Doc, isAuthor, propose, rank, score } from "../score";
import { parseResolved, Resolved, ScixClient, ScixError } from "../scix";
import { findPapers, referenceServicePlan } from "../search";

const OPT = { currentYear: 2026 };
const cite = (t: string) => parseCitations(t, OPT)[0];

const RAB2020: Doc = {
  bibcode: "2020A&A...638A..80R",
  title: ["The chemistry of episodic accretion"],
  author: ["Rab, Ch.", "Kamp, I.", "Woitke, P."],
  year: "2020",
  pub: "Astronomy and Astrophysics",
  volume: "638",
  page: ["A80"],
  doi: ["10.1051/0004-6361/201936990"],
  doctype: "article",
  property: ["REFEREED"],
  citation_count: 20,
};
const RAB2020B: Doc = {
  bibcode: "2020arXiv200101234R",
  title: ["Another <i>paper</i>"],
  author: ["Rab, C."],
  year: "2020",
  doctype: "eprint",
  citation_count: 1,
};
const RAB2021: Doc = { ...RAB2020, bibcode: "2021ApJ...900...12R", year: "2021", volume: "900", page: ["12"] };

describe("queries", () => {
  it("first author and year, co-authors, journal", () => {
    assert.deepEqual(
      buildQueries(cite("Rab, C., Kamp, I. et al. 2020, A&A, 638, A80")).map((q) => q.q),
      [
        'author:"^Rab" year:2020',
        'author:"^Rab" author:"Kamp" year:2020-2021',
        'author:"Rab" author:"Kamp" year:2020-2021',
        'bibstem:"A&A" volume:638 page:A80 year:2020-2021',
      ],
    );
  });

  it("first author and year also in the first preferred collection", () => {
    assert.deepEqual(
      buildQueries(cite("Yang et al. (2010)"), ["astronomy", "physics"]).map((q) => q.q),
      ['author:"^Yang" year:2010', 'author:"^Yang" year:2010 collection:astronomy'],
    );
    assert.deepEqual(
      buildQueries(cite("doi:10.1234/x"), ["astronomy"]).map((q) => q.q),
      ['doi:"10.1234/x"'],
      "identifiers need no collection",
    );
  });

  it("only identifiers when there are some", () => {
    assert.deepEqual(
      buildQueries(cite("Rab+ 2021 arXiv:2103.01234v2 doi:10.1234/x")).map((q) => q.q),
      ['doi:"10.1234/x"', 'identifier:"arXiv:2103.01234"'],
    );
  });

  it("a compound surname", () => {
    assert.equal(compoundQuery(cite("Hernández Vera et al. 2017"))?.q, 'author:"^Hernández Vera" year:2017-2018');
    assert.equal(compoundQuery(cite("Wu & Li 2019")), null);
  });
});

describe("collections", () => {
  const yang = (database: string[]): Doc => ({ bibcode: `2010X${database.join("")}`, author: ["Yang, B."], year: "2010", database });

  it("gives the preferred collections a bonus, the first the most", () => {
    const order = ["astronomy", "physics"];
    assert.deepEqual(collectionBonus(yang(["astronomy"]), order), { bonus: 0.1, collection: "astronomy" });
    assert.deepEqual(collectionBonus(yang(["physics"]), order), { bonus: 0.05, collection: "physics" });
    assert.deepEqual(collectionBonus(yang(["physics", "astronomy"]), order)?.collection, "astronomy");
    assert.equal(collectionBonus(yang(["general"]), order), null);
    assert.equal(collectionBonus(yang(["astronomy"]), []), null);
  });

  it("ranks astronomy first, physics second, then the rest", () => {
    const c = cite("Yang et al. (2010)");
    const docs = [yang(["general"]), yang(["physics"]), yang(["earthscience"]), yang(["astronomy"])];
    const ranked = rank(docs.map((d) => score(c, d)));
    assert.deepEqual(
      ranked.slice(0, 2).map((x) => x.doc.database?.[0]),
      ["astronomy", "physics"],
    );
    assert.ok(ranked[0].why.includes("astronomy"));
  });
});

describe("scores", () => {
  it("matches authors with accents, umlauts and particles", () => {
    assert.ok(isAuthor("Müller", "Mueller, A."));
    assert.ok(isAuthor("Mueller", "Müller, A."));
    assert.ok(isAuthor("Hernandez", "Hernández Vera, M."));
    assert.ok(isAuthor("van der Tak", "van der Tak, F. F. S."));
    assert.ok(isAuthor("Tak", "van der Tak, F. F. S."));
    assert.ok(!isAuthor("Rab", "Rabli, D."));
  });

  it("scores volume, page, journal and authors", () => {
    const s = score(cite("Rab, C., Kamp, I. et al. 2020, A&A, 638, A80"), RAB2020);
    assert.deepEqual(s.why, ["volume", "page", "journal", "first author", "co-authors Kamp", "refereed", "journal article"]);
    assert.equal(s.score, 1.05);
  });

  it("uses the number of authors", () => {
    assert.ok(score(cite("Rab 2020"), RAB2020B).why.includes("number of authors"));
    assert.ok(score(cite("Rab 2020"), RAB2020).why.includes("3 authors, 1 cited"));
    assert.ok(score(cite("Rab et al. 2020"), RAB2020B).why.includes("single author, et al. cited"));
  });

  it("ranks and proposes", () => {
    const c = cite("Rab et al. 2020, A&A 638, A80");
    const ranked = rank([score(c, RAB2020B), score(c, RAB2020)]);
    assert.equal(ranked[0].doc.bibcode, RAB2020.bibcode);
    assert.deepEqual(propose(ranked), { bibcode: RAB2020.bibcode, reason: "volume and page match" });
    // two equal papers: no proposal
    const d = cite("Rab 2020");
    assert.equal(propose([score(d, RAB2020), score(d, { ...RAB2020, bibcode: "X" })]), null);
  });
});

/** A fake fetch: answers from a function of (method, path, body). */
function fakeFetch(answer: (method: string, path: string, body: unknown) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: { method: string; url: string; auth: string | null }[] = [];
  const fn = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ method, url, auth });
    const path = url.replace("https://api.test/v1", "");
    const a = answer(method, path, init?.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(JSON.stringify(a.json ?? {}), { status: a.status ?? 200, headers: a.headers });
  };
  return { fn, calls };
}

describe("client", () => {
  it("searches with the token and reads the rate limit", async () => {
    const f = fakeFetch(() => ({
      json: { response: { docs: [RAB2020] } },
      headers: { "X-RateLimit-Remaining": "4999", "X-RateLimit-Reset": "1767225600" },
    }));
    const c = new ScixClient("secret", { apiUrl: "https://api.test/v1/", fetch: f.fn });
    const docs = await c.search('author:"^Rab" year:2020', "bibcode", 5);
    assert.equal(docs[0].bibcode, RAB2020.bibcode);
    assert.equal(f.calls[0].auth, "Bearer secret");
    assert.match(f.calls[0].url, /^https:\/\/api\.test\/v1\/search\/query\?q=author%3A%22%5ERab%22\+year%3A2020&fl=bibcode&rows=5$/);
    assert.equal(c.rateLimit?.remaining, 4999);
  });

  it("gives clear errors without the token in them", async () => {
    for (const [status, re] of [
      [401, /rejected the API token/],
      [429, /rate limit/],
      [500, /HTTP 500/],
    ] as const) {
      const c = new ScixClient("secret", { apiUrl: "https://api.test/v1", fetch: fakeFetch(() => ({ status })).fn });
      await assert.rejects(c.search("x", "bibcode"), (e: Error) => e instanceof ScixError && re.test(e.message) && !e.message.includes("secret"));
    }
  });

  /** A fetch that never answers; it rejects only when its signal aborts. */
  const silentFetch = (_url: string, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (init?.signal?.aborted) {
        abort();
      }
      init?.signal?.addEventListener("abort", abort);
    });

  it("stops a request after the time limit", async () => {
    const lines: string[] = [];
    const c = new ScixClient("secret", { apiUrl: "https://api.test/v1", fetch: silentFetch, timeoutMs: 30, log: (l) => lines.push(l) });
    const t0 = Date.now();
    await assert.rejects(c.search("x", "bibcode"), (e: Error) => e instanceof ScixError && /did not answer within 0.03 s \(\/search\/query\)/.test(e.message));
    assert.ok(Date.now() - t0 < 1000);
    assert.match(lines[0], /no answer within 0.03 s/);
  });

  it("keeps a cancellation a cancellation", async () => {
    const c = new ScixClient("secret", { apiUrl: "https://api.test/v1", fetch: silentFetch, timeoutMs: 10_000 });
    const ctrl = new AbortController();
    const pending = c.search("x", "bibcode", 5, ctrl.signal);
    ctrl.abort();
    await assert.rejects(pending, (e: Error) => e.name === "AbortError");
    // an aborted signal before the request: nothing is sent
    let sent = 0;
    const counting = new ScixClient("secret", { apiUrl: "https://api.test/v1", fetch: (u, i) => (sent++, silentFetch(u, i)) });
    await assert.rejects(counting.search("x", "bibcode", 5, ctrl.signal), (e: Error) => e.name === "AbortError");
    assert.equal(sent, 0);
  });

  it("has no time limit with 0", async () => {
    const slow = async (): Promise<Response> => {
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify({ response: { docs: [RAB2020] } }));
    };
    const c = new ScixClient("secret", { apiUrl: "https://api.test/v1", fetch: slow, timeoutMs: 0 });
    assert.equal((await c.search("x", "bibcode"))[0].bibcode, RAB2020.bibcode);
  });

  it("reads both answer forms of the reference service", () => {
    assert.deepEqual(parseResolved({ refstring: "Giraud 1986", score: "0.9", bibcode: "1986A&A...170....1G" }), {
      refstring: "Giraud 1986",
      score: 0.9,
      bibcode: "1986A&A...170....1G",
    });
    assert.deepEqual(parseResolved("0.9 1986A&A...170....1G -- Giraud et al., 1986, A&A, 170, 1"), {
      score: 0.9,
      bibcode: "1986A&A...170....1G",
      refstring: "Giraud et al., 1986, A&A, 170, 1",
    });
    assert.equal(parseResolved({ refstring: "x", score: "0", bibcode: "..................." }).bibcode, null);
  });

  it("posts references and BibTeX requests", async () => {
    const f = fakeFetch((_method, path, body) => {
      if (path === "/reference/text") {
        assert.deepEqual(body, { reference: ["Rab et al. 2020, A&A 638, A80"] });
        return { json: { resolved: [{ refstring: "r", score: "1.0", bibcode: RAB2020.bibcode }] } };
      }
      assert.deepEqual(body, { bibcode: [RAB2020.bibcode] });
      return { json: { export: "@ARTICLE{...}" } };
    });
    const c = new ScixClient("t", { apiUrl: "https://api.test/v1", fetch: f.fn });
    assert.equal((await c.resolve(["Rab et al. 2020, A&A 638, A80"]))[0].bibcode, RAB2020.bibcode);
    assert.equal(await c.bibtex([RAB2020.bibcode]), "@ARTICLE{...}");
    assert.deepEqual(
      f.calls.map((x) => x.method),
      ["POST", "POST"],
    );
  });
});

/** A fake client: documents per query prefix, and a reference service answer. */
function fakeClient(byQuery: Record<string, Doc[]>, resolved: Resolved | Error | null = null) {
  const queries: string[] = [];
  let resolveCalls = 0;
  return {
    queries,
    resolveCalls: () => resolveCalls,
    async search(q: string): Promise<Doc[]> {
      queries.push(q);
      return Object.entries(byQuery).find(([k]) => q.startsWith(k))?.[1] ?? [];
    },
    async resolve(): Promise<Resolved[]> {
      resolveCalls += 1;
      if (resolved instanceof Error) {
        throw resolved;
      }
      return resolved ? [resolved] : [];
    },
  };
}

describe("findPapers", () => {
  it("merges the queries and proposes the paper", async () => {
    const client = fakeClient({ 'author:"^Rab" year:2020': [RAB2020B, RAB2020], 'bibstem:"A&A"': [RAB2020] }, {
      refstring: "",
      score: 1,
      bibcode: RAB2020.bibcode,
    });
    const r = await findPapers(cite("Rab et al. 2020, A&A 638, A80"), client, { maxResults: 5, referenceService: "always" });
    assert.deepEqual(
      r.candidates.map((x) => x.doc.bibcode),
      [RAB2020.bibcode, RAB2020B.bibcode],
    );
    assert.ok(r.candidates[0].why.includes("reference service 1"));
    assert.equal(r.proposal?.bibcode, RAB2020.bibcode);
    assert.equal(client.resolveCalls(), 1);
  });

  it("asks the reference service only as set", () => {
    const short = cite("Rab+ 2020");
    const full = cite("Rab 2020, A&A 638, A80");
    assert.equal(referenceServicePlan(short, "auto"), "no");
    assert.equal(referenceServicePlan(full, "auto"), "fallback");
    assert.equal(referenceServicePlan(short, "always"), "parallel");
    assert.equal(referenceServicePlan(full, "never"), "no");
    assert.equal(referenceServicePlan(cite("doi:10.1234/x"), "always"), "no", "identifiers need no resolver");
  });

  it("does not ask the reference service by default", async () => {
    const client = fakeClient({}, { refstring: "", score: 1, bibcode: RAB2020.bibcode });
    await findPapers(cite("Rab et al. 2020, A&A 638, A80"), client);
    assert.equal(client.resolveCalls(), 0);
  });

  it("auto: asks the reference service only if no paper matches volume and page", async () => {
    const answer = { refstring: "", score: 1, bibcode: RAB2020.bibcode };
    // the journal query finds the paper: no need to ask
    const found = fakeClient({ 'bibstem:"A&A"': [RAB2020] }, answer);
    const r = await findPapers(cite("Rab et al. 2020, A&A 638, A80"), found, { referenceService: "auto" });
    assert.equal(found.resolveCalls(), 0);
    assert.deepEqual(r.notes, ["reference service: not needed (volume and page match)"]);
    assert.equal(r.candidates[0].doc.bibcode, RAB2020.bibcode);

    // nothing matches volume and page: ask, then fetch the paper it names
    const missed = fakeClient({ 'author:"^Rab"': [RAB2020B], 'bibcode:"2020A&A...638A..80R"': [RAB2020] }, answer);
    const r2 = await findPapers(cite("Rab et al. 2020, A&A 638, A80"), missed, { referenceService: "auto" });
    assert.equal(missed.resolveCalls(), 1);
    assert.equal(r2.candidates[0].doc.bibcode, RAB2020.bibcode);
    assert.ok(r2.candidates[0].why.includes("reference service 1"));
    assert.equal(r2.queries[r2.queries.length - 1].why, "named by the reference service");
  });

  it("fetches the paper named only by the reference service, and survives its failure", async () => {
    const client = fakeClient({ 'bibcode:"2021ApJ...900...12R"': [RAB2021] }, { refstring: "", score: 0.8, bibcode: RAB2021.bibcode });
    const r = await findPapers(cite("Rab 2021, ApJ 900, 12"), client, { referenceService: "always" });
    assert.equal(r.candidates[0].doc.bibcode, RAB2021.bibcode);
    assert.equal(r.queries[r.queries.length - 1].why, "named by the reference service");

    const failing = fakeClient({}, new Error("HTTP 503"));
    const r2 = await findPapers(cite("Rab 2021, ApJ 900, 12"), failing, { referenceService: "always" });
    assert.deepEqual(r2.notes, ["reference service failed: HTTP 503"]);
  });

  it("runs the queries and the reference service at the same time", async () => {
    let open = 0;
    let most = 0;
    const slow = async <T>(value: T): Promise<T> => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 20));
      open -= 1;
      return value;
    };
    const client = {
      search: (q: string) => slow(q.startsWith('bibstem:"A&A"') ? [RAB2020] : []),
      resolve: () => slow<Resolved[]>([{ refstring: "", score: 1, bibcode: RAB2020.bibcode }]),
    };
    const r = await findPapers(cite("Rab, Kamp et al. 2020, A&A 638, A80"), client, { referenceService: "always" });
    // first author (all, preferred collections); with co-author; any order; journal, volume, page;
    // reference service
    assert.equal(most, 6);
    assert.equal(r.candidates[0].doc.bibcode, RAB2020.bibcode);
  });

  it("limits the results", async () => {
    const many = Array.from({ length: 9 }, (_, k) => ({ ...RAB2020B, bibcode: `2020X${k}` }));
    const r = await findPapers(cite("Rab 2020"), fakeClient({ 'author:"^Rab"': many }), { maxResults: 3, referenceService: "never" });
    assert.equal(r.candidates.length, 3);
  });
});

describe("format", () => {
  it("makes links and the inserted text", () => {
    assert.equal(scixUrl("2006A&A...446..367W"), "https://scixplorer.org/abs/2006A%26A...446..367W");
    assert.equal(formatInsert(" {url}", RAB2020.bibcode), " https://scixplorer.org/abs/2020A%26A...638A..80R");
    assert.equal(
      formatInsert(" [{bibcode}]({url}) {doiUrl}", "2021ApJ...900...12R", "10.1/x"),
      " [2021ApJ...900...12R](https://scixplorer.org/abs/2021ApJ...900...12R) https://doi.org/10.1/x",
    );
    assert.equal(formatInsert(" {doi}", "B"), " ");
  });

  it("puts one blank before and after the inserted text", () => {
    const url = "https://scixplorer.org/abs/2021ApJ...900...12R";
    assert.equal(insertText("{url}", "2021ApJ...900...12R"), ` ${url} `);
    assert.equal(insertText("  {url} ", "2021ApJ...900...12R"), ` ${url} `);
    assert.equal(insertText("[{bibcode}]({url})", "2021ApJ...900...12R"), ` [2021ApJ...900...12R](${url}) `);
  });

  it("finds a bibcode already in a line", () => {
    assert.ok(hasBibcode("x https://scixplorer.org/abs/2020A%26A...638A..80R", RAB2020.bibcode));
    assert.ok(!hasBibcode("x", RAB2020.bibcode));
  });

  it("shows authors and titles", () => {
    assert.equal(authorList(RAB2020, 2), "Rab, Ch.; Kamp, I. et al.");
    assert.equal(title(RAB2020B), "Another paper");
  });
});

describe("citationEnd", () => {
  it("finds where a citation ends in the selection", async () => {
    const { citationEnd } = await import("../format");
    const raw = "(Rab+ 2021; Müller et al. 2020, A&A 638, A80) and more  ";
    const [a, b] = parseCitations(raw, OPT);
    assert.equal(raw.slice(0, citationEnd(raw, a, true)), "(Rab+ 2021");
    assert.equal(raw.slice(0, citationEnd(raw, b, true)), "(Rab+ 2021; Müller et al. 2020, A&A 638, A80)");
    assert.equal(citationEnd(raw, a, false), raw.trimEnd().length);
    const short = "Rab+21, Müller+20";
    const [c] = parseCitations(short, OPT);
    assert.equal(short.slice(0, citationEnd(short, c, true)), "Rab+21");
  });
});
