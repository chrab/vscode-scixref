/**
 * Probe: what the parser, the queries and the reference service make of citations.
 *
 *   SCIX_API_TOKEN=... npm run probe -- "Rab+ 2021" "Müller, A. and Franz, B. 2010"
 *
 * For each text: the parsed citations, the top papers of the search without the reference
 * service, and what the reference service alone resolves. Used to tune the scores and the
 * default of `scixref.referenceService`. Not part of the extension package.
 */

import { parseCitations, summary } from "./parse";
import { ScixClient } from "./scix";
import { findPapers } from "./search";

async function main(texts: string[]): Promise<void> {
  const token = process.env.SCIX_API_TOKEN;
  if (!token) {
    console.error("probe: set SCIX_API_TOKEN");
    process.exit(1);
  }
  const client = new ScixClient(token, { apiUrl: process.env.SCIX_API_URL });
  for (const text of texts) {
    console.log(`\n=== ${JSON.stringify(text)}`);
    for (const c of parseCitations(text)) {
      console.log(`parsed: ${summary(c)}${c.notes.length ? `  [${c.notes.join("; ")}]` : ""}`);
      const res = await findPapers(c, client, { maxResults: 5, referenceService: "never" });
      for (const q of res.queries) {
        console.log(`  query (${q.why}): ${q.q}`);
      }
      for (const cand of res.candidates) {
        const star = res.proposal?.bibcode === cand.doc.bibcode ? "*" : " ";
        console.log(`  ${star} ${cand.score.toFixed(2)} ${cand.doc.bibcode}  ${cand.why.join(", ")}`);
      }
      try {
        const [r] = await client.resolve([c.text]);
        console.log(`  reference service: ${r ? `${r.bibcode ?? "-"} (score ${r.score}) ${r.refstring}` : "no answer"}`);
      } catch (err) {
        console.log(`  reference service failed: ${(err as Error).message}`);
      }
    }
  }
  if (client.rateLimit) {
    console.log(`\nrate limit: ${client.rateLimit.remaining} left, reset ${client.rateLimit.reset.toISOString()}`);
  }
}

void main(process.argv.slice(2));
