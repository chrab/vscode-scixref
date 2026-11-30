# Changelog

## 0.2.0 (2026-11-30)

First stable release: No functional changes since 0.1.0.

- Releases are published to the VS Code Marketplace and to Open VSX by GitHub Actions
  with trusted publishing.

## 0.1.0

First preview release.

- **Search in SciX**: select a citation in any file (`Rab, C. et al. (2020)`, `Rab+ 2021`,
  `Kelly & Lacy 1995 ApJ 454, L161`, a DOI, an arXiv ID or a bibcode), right click and see
  the best papers from SciX, with scores and reasons. ★ marks the proposal.
- Actions on a paper: insert its link after the citation, open it on SciX or by its DOI,
  copy the bibcode, the DOI or the BibTeX entry.
- **SciX: Show parsed citation** shows what the parser makes of a selection.
- Citation parser: authors with particles and non-ASCII names, `et al.` and `+`, years
  with suffix and the short form `Rab+21`, 80 journals with volume and page, identifiers,
  several citations in one selection, comment markers at line starts.
- Papers of preferred collections rank first (`scixref.collections`, default
  astrophysics, astronomy, physics).
- Optional SciX reference service (`scixref.referenceService`, off by default; `auto` uses
  it as a fallback for full references).
- All SciX requests of a search run at the same time; the output channel **SciX** shows
  each request with its time.
- Each SciX request stops after 30 s without an answer (`scixref.timeout`).
- The API token is kept in VS Code's secret storage (**SciX: Set API token**), with the
  environment variable `SCIX_API_TOKEN` as fallback.
