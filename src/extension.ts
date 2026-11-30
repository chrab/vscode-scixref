/**
 * VS Code extension: select a citation in any file and find the paper in SciX.
 */

import * as vscode from "vscode";
import { authorList, citationEnd, doiUrl, hasBibcode, insertText, scixUrl, title } from "./format";
import { isSearchable, parseCitations, ParsedCitation, ParseOptions, summary } from "./parse";
import { Candidate, DEFAULT_COLLECTIONS } from "./score";
import { ScixClient, ScixError } from "./scix";
import { findPapers, ReferenceServiceMode, SearchResult } from "./search";

const SECRET_KEY = "scixref.token";
const TOKEN_PAGE = "https://scixplorer.org/user/settings/token";

let log: vscode.OutputChannel;

function config(doc?: vscode.TextDocument): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("scixref", doc ? { uri: doc.uri, languageId: doc.languageId } : undefined);
}

function parseOptions(): ParseOptions {
  return { journals: config().get<Record<string, string>>("journals", {}), currentYear: new Date().getFullYear() };
}

/** The token: from the secret storage, else the environment variable SCIX_API_TOKEN. */
async function getToken(ctx: vscode.ExtensionContext): Promise<string | undefined> {
  return (await ctx.secrets.get(SECRET_KEY)) || process.env.SCIX_API_TOKEN || undefined;
}

async function setToken(ctx: vscode.ExtensionContext): Promise<boolean> {
  const token = await vscode.window.showInputBox({
    title: "SciX API token",
    prompt: `Your SciX API token (from ${TOKEN_PAGE}). It is kept in VS Code's secret storage.`,
    password: true,
    ignoreFocusOut: true,
  });
  if (!token?.trim()) {
    return false;
  }
  await ctx.secrets.store(SECRET_KEY, token.trim());
  void vscode.window.showInformationMessage("SciX: the API token is saved.");
  return true;
}

/** The selected text, or the current line if nothing is selected. */
function selectedText(editor: vscode.TextEditor): { range: vscode.Range; text: string } {
  const sel = editor.selection;
  const range = sel.isEmpty ? editor.document.lineAt(sel.active.line).range : new vscode.Range(sel.start, sel.end);
  return { range, text: editor.document.getText(range) };
}

/** Show what the parser makes of the selection, as JSON beside the editor. */
async function showParsed(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }
  const { text } = selectedText(editor);
  const parsed = parseCitations(text, parseOptions()).map((c) => ({ ...c, searchable: isSearchable(c) }));
  const doc = await vscode.workspace.openTextDocument({
    language: "json",
    content: JSON.stringify({ selection: text, citations: parsed }, null, 2),
  });
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
}

/** Choose one citation if the selection has several. */
async function chooseCitation(cites: ParsedCitation[]): Promise<ParsedCitation | undefined> {
  if (cites.length === 1) {
    return cites[0];
  }
  const pick = await vscode.window.showQuickPick(
    cites.map((c) => ({ label: summary(c), detail: c.text, c })),
    { title: "SciX: the selection has several citations", placeHolder: "Pick the citation to search" },
  );
  return pick?.c;
}

type CandItem = vscode.QuickPickItem & { cand?: Candidate };

/** The result list; returns the chosen paper. */
async function choosePaper(c: ParsedCitation, res: SearchResult): Promise<Candidate | undefined> {
  const items: CandItem[] = [{ label: `Parsed: ${summary(c)}`, kind: vscode.QuickPickItemKind.Separator }];
  for (const cand of res.candidates) {
    const d = cand.doc;
    const star = res.proposal?.bibcode === d.bibcode ? "$(star-full) " : "";
    items.push({
      label: `${star}${d.bibcode}`,
      description: `${cand.score.toFixed(2)} · ${authorList(d)} · ${d.year ?? ""}`,
      detail: `${title(d)} — ${d.pub ?? ""} — ${cand.why.join(", ")}`,
      cand,
    });
  }
  const pick = await vscode.window.showQuickPick(items, {
    title: `SciX: ${c.text.length > 60 ? `${c.text.slice(0, 57)}...` : c.text}`,
    placeHolder: res.proposal ? `★ = proposal (${res.proposal.reason})` : "No clear match: check the papers",
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return pick?.cand;
}

/** Ask what to do with the paper, and do it. */
async function act(
  ctx: vscode.ExtensionContext,
  editor: vscode.TextEditor,
  range: vscode.Range,
  c: ParsedCitation,
  many: boolean,
  cand: Candidate,
): Promise<void> {
  const doc = editor.document;
  const d = cand.doc;
  const doi = d.doi?.[0];
  type Action = vscode.QuickPickItem & { run: () => Thenable<unknown> };
  const actions: Action[] = [];
  const lines = doc.getText(new vscode.Range(range.start.line, 0, range.end.line, doc.lineAt(range.end.line).text.length));
  if (hasBibcode(lines, d.bibcode)) {
    actions.push({ label: "$(check) The link is there already", run: () => Promise.resolve() });
  } else {
    const text = insertText(config(doc).get<string>("insertFormat", "{url}"), d.bibcode, doi);
    actions.push({
      label: "$(insert) Insert link after the citation",
      description: text.trim(),
      run: () => {
        const offset = doc.offsetAt(range.start) + citationEnd(doc.getText(range), c, many);
        return editor.edit((e) => e.insert(doc.positionAt(offset), text));
      },
    });
  }
  actions.push({
    label: "$(link-external) Open on SciX",
    description: scixUrl(d.bibcode),
    run: () => vscode.env.openExternal(vscode.Uri.parse(scixUrl(d.bibcode))),
  });
  actions.push({ label: "$(copy) Copy bibcode", description: d.bibcode, run: () => vscode.env.clipboard.writeText(d.bibcode) });
  if (doi) {
    actions.push({ label: "$(copy) Copy DOI", description: doi, run: () => vscode.env.clipboard.writeText(doi) });
    actions.push({
      label: "$(link-external) Open DOI",
      description: doiUrl(doi),
      run: () => vscode.env.openExternal(vscode.Uri.parse(doiUrl(doi))),
    });
  }
  actions.push({
    label: "$(copy) Copy BibTeX",
    run: async () => {
      const token = await getToken(ctx);
      if (!token) {
        return;
      }
      const bib = await client(token).bibtex([d.bibcode]);
      await vscode.env.clipboard.writeText(bib);
      void vscode.window.showInformationMessage(`SciX: BibTeX of ${d.bibcode} copied.`);
    },
  });
  const pick = await vscode.window.showQuickPick(actions, { title: `${d.bibcode} — ${title(d)}` });
  try {
    await pick?.run();
  } catch (err) {
    void vscode.window.showErrorMessage(`SciX: ${(err as Error).message}`);
  }
}

function client(token: string): ScixClient {
  return new ScixClient(token, {
    apiUrl: config().get<string>("apiUrl"),
    timeoutMs: Math.max(0, config().get<number>("timeout", 30)) * 1000,
    // "GET /search/query?q=...&fl=...&rows=25 → 200 (420 ms)" → "  search: author:"^Rab" year:2021 → 200 (420 ms)"
    log: (line) => {
      const m = /^GET \/search\/query\?(\S+)(.*)$/.exec(line);
      log.appendLine(`  ${m ? `search: ${new URLSearchParams(m[1]).get("q")}${m[2]}` : line}`);
    },
  });
}

/** The command "Search in SciX". */
async function search(ctx: vscode.ExtensionContext): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }
  const { range, text } = selectedText(editor);
  const all = parseCitations(text, parseOptions());
  const cites = all.filter(isSearchable);
  if (cites.length === 0) {
    const what = all.length > 0 ? `${summary(all[0])}${all[0].notes.length ? ` (${all[0].notes.join("; ")})` : ""}` : "nothing";
    const choice = await vscode.window.showWarningMessage(
      `SciX: no citation to search in the selection: found ${what}. A search needs an identifier, author and year, or journal, volume and page.`,
      "Show parsed citation",
    );
    if (choice) {
      await showParsed();
    }
    return;
  }
  const c = await chooseCitation(cites);
  if (!c) {
    return;
  }
  let token = await getToken(ctx);
  if (!token) {
    const choice = await vscode.window.showWarningMessage("SciX: an API token is needed for the search.", "Set token", "Get a token");
    if (choice === "Get a token") {
      void vscode.env.openExternal(vscode.Uri.parse(TOKEN_PAGE));
    }
    if (choice !== "Set token" || !(await setToken(ctx))) {
      return;
    }
    token = await getToken(ctx);
  }

  log.appendLine(`\n${new Date().toISOString()} ${JSON.stringify(c.text)} → ${summary(c)}`);
  let res: SearchResult;
  try {
    res = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `SciX: searching ${summary(c)}`, cancellable: true },
      (_p, cancel) => {
        const ctrl = new AbortController();
        cancel.onCancellationRequested(() => ctrl.abort());
        return findPapers(c, client(token!), {
          maxResults: config().get<number>("maxResults", 5),
          referenceService: config().get<ReferenceServiceMode>("referenceService", "never"),
          collections: config().get<string[]>("collections", DEFAULT_COLLECTIONS),
          signal: ctrl.signal,
        });
      },
    );
  } catch (err) {
    if ((err as Error).name !== "AbortError") {
      const msg = err instanceof ScixError ? err.message : `search failed: ${(err as Error).message}`;
      void vscode.window.showErrorMessage(`SciX: ${msg}`);
    }
    return;
  }
  for (const n of res.notes) {
    log.appendLine(`  ${n}`);
  }
  for (const cand of res.candidates) {
    log.appendLine(`  ${cand.score.toFixed(2)} ${cand.doc.bibcode} ${cand.why.join(", ")}`);
  }
  if (res.candidates.length === 0) {
    const choice = await vscode.window.showInformationMessage(
      `SciX: no paper found for ${summary(c)} (${res.queries.length} queries).`,
      "Show log",
    );
    if (choice) {
      log.show(true);
    }
    return;
  }
  const cand = await choosePaper(c, res);
  if (cand) {
    await act(ctx, editor, range, c, cites.length > 1, cand);
  }
}

export function activate(ctx: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel("SciX");
  ctx.subscriptions.push(
    log,
    vscode.commands.registerCommand("scixref.search", () => search(ctx)),
    vscode.commands.registerCommand("scixref.showParsed", () => showParsed()),
    vscode.commands.registerCommand("scixref.setToken", () => setToken(ctx)),
    vscode.commands.registerCommand("scixref.clearToken", async () => {
      await ctx.secrets.delete(SECRET_KEY);
      void vscode.window.showInformationMessage("SciX: the API token is removed from VS Code.");
    }),
  );
}

export function deactivate(): void {}
