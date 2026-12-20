import path from "node:path";
import { projectPathToRelativePath } from "./workspace.js";
import { assertNoClientSideSecret } from "./project-channel.js";

function canonicalPath(name) {
  if (typeof name !== "string") throw new Error("Missing file path.");
  const clean = name.startsWith("./") ? name.slice(2) : name;
  return clean.startsWith("/") ? clean : "/" + clean;
}

const READ_SIZE = 24000;
const MAX_EVIDENCE = 120000;

// Excerpts are a bounded working set of the exact server snapshot. Search
// locates offsets in long files, without copying the entire project to Codex.
export class SourceWindow {
  constructor(files) {
    this.files = files;
    this.excerpts = [];
    this.results = [];
  }

  read(rawName, start) {
    const name = canonicalPath(rawName);
    const source = this.files.get(name);
    if (source == null || !Number.isSafeInteger(start) || start < 0 || start > source.length) return false;
    const text = source.slice(start, start + READ_SIZE);
    assertNoClientSideSecret([text]);
    this.excerpts = this.excerpts.filter(e => e.path !== name || e.start !== start);
    this.excerpts.push({ path: name, start, text });
    while (this.excerpts.length > 16 || this.excerpts.reduce((n, e) => n + e.text.length, 0) > MAX_EVIDENCE) {
      this.excerpts.shift();
    }
    return true;
  }

  inspect({ reads, searches = [] }) {
    this.results = [];
    for (const term of searches.slice(0, 5)) {
      if (!term.trim() || term.length > 160) continue;
      const matches = [];
      for (const [name, source] of this.files) {
        const offset = source.toLowerCase().indexOf(term.toLowerCase());
        if (offset < 0) continue;
        const snippet = source.slice(Math.max(0, offset - 90), offset + term.length + 90);
        assertNoClientSideSecret([snippet]);
        matches.push({ path: name, start: Math.max(0, offset - READ_SIZE / 2), snippet });
        if (matches.length >= 16) break;
      }
      this.results.push({ term, matches });
    }
    const missing = [];
    for (const read of reads.slice(0, 8)) {
      if (!this.read(read.path, read.start)) missing.push(read.path);
    }
    if (missing.length) return "Unknown path or offset. Consult the file list: " + JSON.stringify(missing);
    if (!reads.length && !this.results.length) return "Inspect needs at least one file read or search term.";
    return "";
  }

  // An error can select context to show next. It can NEVER select a location
  // to write. Only the model's revised exact replacement can do that.
  recover(error) {
    const { filePath: name, before } = error;
    const text = this.files.get(name);
    if (text != null) {
      const anchor = before.split("\n").map(line => line.trim()).find(line => line && text.includes(line));
      const index = anchor ? text.indexOf(anchor) : 0;
      this.read(name, Math.max(0, index - READ_SIZE / 2));
    }
    return { path: name, error: error.message, before: before.slice(0, 500) };
  }
}

export class EditProblem extends Error {
  constructor(kind, name, before, message) {
    super(message);
    this.kind = kind;
    this.filePath = name;
    this.before = before;
  }
}

export function editDraft(files, edits, excerpts) {
  const draft = new Map(files);
  for (const { path: rawName, before, after } of edits) {
    const name = canonicalPath(rawName);
    const relative = projectPathToRelativePath(name).split(path.sep);
    if ("/" + relative.join("/") !== name || relative.some(part => part.startsWith(".") || part.includes(":")) ||
        typeof after !== "string" || typeof before !== "string") throw new Error("Invalid edit.");
    assertNoClientSideSecret([name, before, after]);
    if (!draft.has(name) && !before && after) draft.set(name, after);
    else {
      const source = draft.get(name);
      if (source == null) throw new EditProblem("unknown_path", name, before, "Unknown file. Check the path.");
      if (!before) throw new EditProblem("empty_anchor", name, before, "Existing files require an exact before excerpt.");
      const offset = source.indexOf(before);
      if (offset < 0) throw new EditProblem("missing_anchor", name, before, "Text missing. Copy the exact original text, including whitespace.");
      if (offset !== source.lastIndexOf(before)) throw new EditProblem("ambiguous_anchor", name, before, "More than one match. Include unique surrounding text.");
      if (excerpts && !excerpts.some(e => e.path === name && e.text.includes(before))) {
        throw new EditProblem("unread_anchor", name, before, "Read this section before editing it.");
      }
      draft.set(name, source.replace(before, () => after));
    }
  }
  if (![...draft].some(([name, text]) => files.get(name) !== text)) throw new EditProblem("no_change", "", "", "No changes. Supply an actual change.");
  return draft;
}
