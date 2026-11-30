# vscode-scixref

Search for the reference in SciX by simply marking a reference-like text in your source
code (or any text file).

Select a citation such as `Rab, C. et al. (2020)`, `Rab+ 2021`,
`Müller, A. and Franz, B. 2010` or `Kelly & Lacy 1995 ApJ 454, L161`, right click and
choose **Search in SciX**. The extension shows the best papers from
[SciX](https://scixplorer.org) (NASA Science Explorer, the successor of NASA ADS). Pick one
and:

- **insert its link after the citation** (`https://scixplorer.org/abs/<bibcode>`; undo with `Ctrl+Z`),
- open it on SciX, or open its DOI,
- copy the bibcode, the DOI or the BibTeX entry.

★ marks the proposal: the only paper whose volume and page match, or a clear best match.
Each paper shows its score and why it scores ("volume, page, first author, refereed").

## Setup

The search needs a SciX API token (free): log in at SciX and generate one under
[Settings → API Token](https://scixplorer.org/user/settings/token). Then run
**SciX: Set API token**; VS Code keeps it in its secret storage. Without a stored token, the
environment variable `SCIX_API_TOKEN` is used. **SciX: Remove API token** deletes it.

## What the parser recognises

Run **SciX: Show parsed citation** on any selection to see exactly what the parser makes of it
(JSON beside the editor). The parser finds:

- **authors**: surnames with particles (`van der Tak`, `de la Fuente`, `Le Bourlot`),
  `McCarthy`, `D'Alessio`, `O'Brien`, `Smith-Jones`, non-ASCII names (`Müller`, `Šimečková`),
  two-letter names (`Li`, `Wu`); initials before or after the name; `et al.`, `+`
  (`Rab+ 2021`), `and co-workers`; the number of authors when all are named;
- **year**: `2010`, `(2010)`, `2010a`, and the two-digit short form `Rab+21`;
- **journal, volume, page**: 80 journal names and abbreviations (`ApJ`, `Ap. J.`,
  `A&A`, `MNRAS`, `J. Chem. Phys.`, `Nature`, ...), `A&A 638, A80`, `ApJ 454, L161`,
  `MNRAS 450(3), 1234`; add more with the setting `scixref.journals`;
- **identifiers**: DOIs, arXiv IDs, bibcodes and SciX/ADS links are looked up directly;
- **several citations**: `(Rab+ 2021; Müller+ 2020)` or `Flower (2001) & Wernli et al. (2006)`:
  you pick the one to search, and its link goes after it;
- **comments**: comment markers at line starts (`!`, `#`, `//`, `%`, `;`, `*`, `--`) are
  removed, so a citation can span several comment lines;
- **notes**: `in prep.`, `submitted`, `in press`, `priv. comm.` are reported.

A search needs an identifier, the first author and the year, or journal, volume and page.
The parser rules come from [pylamda](https://github.com/chrab/pylamda) (reference catalogue
of LAMDA files), generalised. `test/parse-cases.json` holds the expected result for each
example.

## How it searches

1. Identifiers: `doi:`, `identifier:"arXiv:..."`, `bibcode:`.
2. `author:"^First" year:Y`, also only in the first preferred collection
   (`collection:astrophysics`); with co-authors `author:"^First" author:"Co" year:Y-(Y+1)`
   (and in any order); with journal, volume and page `bibstem:"A&A" volume:638 page:A80`.
3. Optionally the SciX reference service (`/reference/text`), see `scixref.referenceService`.
   All queries and the reference service run at the same time; a second round (compound
   surname, the paper named by the reference service) runs only when needed.
4. The papers are scored (volume, page, journal, first author, co-authors, number of authors,
   refereed, year, collection) and the best `scixref.maxResults` are shown.

The output channel **SciX** shows the queries and scores (never the token).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `scixref.maxResults` | `5` | Papers shown per citation. |
| `scixref.insertFormat` | `"{url}"` | Text inserted after the citation, always with one blank before and after it; `{url}`, `{bibcode}`, `{doi}`, `{doiUrl}`. Can differ per language, e.g. `"[markdown]": {"scixref.insertFormat": "[{bibcode}]({url})"}`. |
| `scixref.referenceService` | `auto` | Also ask the SciX reference resolver: `auto` (full references with journal, volume and page), `always`, `never`. |
| `scixref.collections` | `["astrophysics", "astronomy", "physics"]` | Preferred SciX collections, most preferred first: their papers rank higher, and first author and year are also searched in the first one only. `[]` switches this off. |
| `scixref.journals` | `{}` | More journals: name as written (lower case) → SciX bibstem. |
| `scixref.apiUrl` | `https://api.scixplorer.org/v1` | SciX API. |

## Development

```bash
npm install
npm test                                        # compile and run the unit tests
SCIX_API_TOKEN=... npm run probe -- "Rab+ 2021"  # live: parse, queries, scores, reference service
```

Press `F5` in VS Code to start an Extension Development Host. Build a package with
`npx @vscode/vsce package`.

Code layout (all modules except `extension.ts` are free of `vscode` and unit-tested):

- `src/parse.ts`, `src/journals.ts`: the parser;
- `src/query.ts`, `src/score.ts`, `src/search.ts`: queries, scores, proposal;
- `src/scix.ts`: the REST client;
- `src/format.ts`: links and the inserted text;
- `src/extension.ts`: commands and the user interface;
- `src/probe.ts`: the live probe (not packaged).
