import { isolateHistory } from "@codemirror/commands";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  SearchQuery,
  selectMatches,
  setSearchQuery,
  search,
  searchPanelOpen,
} from "@codemirror/search";
import {
  EditorSelection,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  runScopeHandlers,
  type Command,
  type DecorationSet,
  type Panel,
  type ViewUpdate,
} from "@codemirror/view";
import {
  decodeTablePipes,
  encodeTablePipes,
  escapeCellText,
  findTables,
  parseTableAt,
  splitCells,
  tableCellBreakSpans,
  tableCellLiteralSpans,
  unescapeCellText,
  type CellRange,
  type TableData,
} from "./table-model";
import { visibleSearchDocument, type VisibleMatch } from "./visible-search-text";
import { prepareVisibleSearchReplacements } from "./visible-search-replace";

const panels = new WeakMap<EditorView, DocumentFindPanel>();
const panelScope = "document-search";
const searchScopes = `editor ${panelScope}`;
const COUNT_LIMIT = 10_000;
export const revealTableRowEvent = "quicknote-find-reveal-table-row";
export const inlineTableSearchReplacement = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

const setVisibleSearch = StateEffect.define<boolean>();
const visibleSearchChoice = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setVisibleSearch)) value = effect.value;
    return value;
  },
});

function searchesVisibleText(state: EditorState, query = getSearchQuery(state)): boolean {
  return Boolean(
    state.field(visibleSearchChoice, false) &&
    state.facet(inlineTableSearchReplacement) &&
    !query.regexp,
  );
}

function samePattern(left: SearchQuery, right: SearchQuery) {
  return (
    left.search === right.search &&
    left.caseSensitive === right.caseSensitive &&
    left.wholeWord === right.wholeWord &&
    left.regexp === right.regexp &&
    left.literal === right.literal
  );
}

type VisibleResults = { query: SearchQuery; matches: VisibleMatch[]; truncated: boolean };
const visibleResultsByDocument = new WeakMap<EditorState["doc"], VisibleResults>();

function visibleResults(state: EditorState, query = getSearchQuery(state)): VisibleResults {
  const previous = visibleResultsByDocument.get(state.doc);
  if (previous && samePattern(previous.query, query)) return previous;
  const results: VisibleResults = { query, matches: [], truncated: false };
  if (query.valid) {
    const projection = visibleSearchDocument(state);
    const cursor = query.getCursor(projection.text);
    for (let entry = cursor.next(); !entry.done; entry = cursor.next()) {
      const match = projection.mapMatch(entry.value.from, entry.value.to);
      if (!match) continue;
      if (results.matches.length === COUNT_LIMIT) {
        results.truncated = true;
        break;
      }
      const precise = !("precise" in entry.value && entry.value.precise === false);
      results.matches.push(precise ? match : { ...match, replaceable: false });
    }
  }
  visibleResultsByDocument.set(state.doc, results);
  return results;
}

function selectSearchMatch(view: EditorView, match: CellRange) {
  view.dispatch({
    selection: { anchor: match.from, head: match.to },
    effects: EditorView.scrollIntoView(match.from),
    userEvent: "select.search",
  });
}

function locateTableMatch(view: EditorView, { from, to }: CellRange, reveal: boolean) {
  const { state, dom } = view;
  for (const table of dom.querySelectorAll<HTMLElement>(".cm-table-widget[data-table-end]")) {
    const start = Number(table.dataset.tableStart);
    if (start > from || to > Number(table.dataset.tableEnd)) continue;
    const line = state.doc.lineAt(from);
    const offset = line.number - state.doc.lineAt(start).number;
    const col = splitCells(line.text, line.from).findIndex(
      (cell) => from >= cell.from && to <= cell.to,
    );
    if (col < 0 || offset === 1) return table;
    const row = offset > 1 ? offset - 1 : 0;
    const selector = `.cm-table-cell[data-row="${row}"][data-col="${col}"]`;
    const cell = table.querySelector<HTMLElement>(selector);
    if (cell) return cell;
    if (reveal) table.dispatchEvent(new CustomEvent(revealTableRowEvent, { detail: row }));
    return table.querySelector<HTMLElement>(selector) ?? table;
  }
  return null;
}

function revealTableMatchWithPanelClosed(view: EditorView, match: CellRange) {
  const { doc, selection } = view.state;
  const window = view.dom.ownerDocument.defaultView;
  if (!window) return;
  const reveal = (retry: boolean) => {
    if (
      !view.dom.isConnected ||
      view.state.doc !== doc ||
      !view.state.selection.eq(selection) ||
      searchPanelOpen(view.state) ||
      !searchesVisibleText(view.state)
    )
      return;
    const target = locateTableMatch(view, match, true);
    if (target) target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    else if (retry) window.requestAnimationFrame(() => reveal(false));
  };
  window.requestAnimationFrame(() => reveal(true));
}

function moveVisibleMatch(view: EditorView, forward: boolean): boolean {
  const { matches } = visibleResults(view.state);
  const { from, to } = view.state.selection.main;
  let match = forward ? (matches.find((item) => item.from >= to) ?? matches[0]) : matches.at(-1);
  if (!forward) {
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      if (matches[index]!.to <= from) {
        match = matches[index];
        break;
      }
    }
  }
  if (!match) return false;
  selectSearchMatch(view, match);
  if (match.context === "table" && !searchPanelOpen(view.state)) {
    revealTableMatchWithPanelClosed(view, match);
  }
  return true;
}

function moveSearch(view: EditorView, forward: boolean): boolean {
  return searchesVisibleText(view.state)
    ? moveVisibleMatch(view, forward)
    : (forward ? findNext : findPrevious)(view);
}

const visibleMatchMark = Decoration.mark({ class: "qn-visible-match" });
const activeVisibleMatchMark = Decoration.mark({
  class: "qn-visible-match qn-visible-match-current",
});
const visibleMatchHighlights = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.highlight(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        searchPanelOpen(update.startState) !== searchPanelOpen(update.state) ||
        searchesVisibleText(update.startState) !== searchesVisibleText(update.state) ||
        !samePattern(getSearchQuery(update.startState), getSearchQuery(update.state))
      ) {
        this.decorations = this.highlight(update.view);
      }
    }
    private highlight(view: EditorView): DecorationSet {
      const { state, visibleRanges } = view;
      if (!searchPanelOpen(state) || !searchesVisibleText(state)) return Decoration.none;
      const selection = state.selection.main;
      return Decoration.set(
        visibleResults(state).matches.flatMap((match) => {
          if (
            match.context === "table" ||
            !visibleRanges.some((range) => range.from < match.to && match.from < range.to)
          )
            return [];
          const mark =
            match.from === selection.from && match.to === selection.to
              ? activeVisibleMatchMark
              : visibleMatchMark;
          return match.parts.map((part) => mark.range(part.from, part.to));
        }),
        true,
      );
    }
  },
  { decorations: (value) => value.decorations },
);

type SearchMatch = CellRange & { precise?: boolean; match?: RegExpExecArray };
type ReplacementEdit = CellRange & { insert: string; resume: number; wrapBefore: number };
type CellEdit = {
  range: CellRange;
  source: string;
  literalSpans: CellRange[];
  breakSpans: CellRange[];
  text: string;
  next: number;
  start: number;
};

function* findMatches(state: EditorState, query: SearchQuery): Iterable<SearchMatch> {
  const cursor = query.getCursor(state);
  for (let entry = cursor.next(); !entry.done; entry = cursor.next()) yield entry.value;
}

function replacementText(
  query: SearchQuery,
  match: SearchMatch,
  decodeCapture?: (value: string) => string,
) {
  const template = query.literal
    ? query.replace
    : query.replace.replace(/\\([nrt\\])/g, (_, token: string) => {
        if (token === "n") return "\n";
        if (token === "r") return "\r";
        if (token === "t") return "\t";
        return "\\";
      });
  const captures = match.match;
  if (!captures) return template;

  const capture = (index: number) => {
    const value = captures[index] ?? "";
    return decodeCapture ? decodeCapture(value) : value;
  };
  return template.replace(/\$([$&]|\d+)/g, (token, reference: string) => {
    if (reference === "$") return "$";
    if (reference === "&" || reference === "0") return capture(0);
    // As in CodeMirror, a shorter valid group can be followed by literal digits.
    for (let width = reference.length; width > 0; width -= 1) {
      const index = Number(reference.slice(0, width));
      if (index > 0 && index < captures.length) return capture(index) + reference.slice(width);
    }
    return token;
  });
}

function tableCellFor(state: EditorState, table: TableData, match: SearchMatch) {
  const offset = state.doc.lineAt(match.from).number - state.doc.lineAt(table.start).number;
  if (offset < 0 || offset === 1) return undefined;
  const cells = table.rowRanges[offset === 0 ? 0 : offset - 1];
  return cells?.find((cell) => cell.from <= match.from && match.to <= cell.to);
}

function splitsCellEscape(source: string, offset: number, literal: boolean) {
  if (source[offset] !== "|" && (literal || source[offset] !== "\\")) return false;
  let previous = offset;
  while (previous > 0 && source[previous - 1] === "\\") previous -= 1;
  return (offset - previous) % 2 === 1;
}

function escapeLiteralReplacement(text: string, prefix: string) {
  if (!text.includes("|")) return text;
  const precedingSlashes = prefix.match(/\\+$/)?.[0] ?? "";
  const literal = precedingSlashes + text;
  const encoded = encodeTablePipes(literal);
  // An odd literal backslash run before a pipe cannot round-trip through GFM.
  return decodeTablePipes(encoded) === literal ? encoded.slice(precedingSlashes.length) : null;
}

function finishCell({ range, source, text, next, start }: CellEdit): ReplacementEdit {
  return {
    ...range,
    insert: text + source.slice(next),
    resume: range.from + text.length,
    wrapBefore: range.from + start,
  };
}

function prepareReplacements(
  state: EditorState,
  query: SearchQuery,
  matches: Iterable<SearchMatch>,
) {
  const tables = state.facet(inlineTableSearchReplacement)
    ? findTables(state, 0, state.doc.length)
    : [];
  const editedTables = new Set<TableData>();
  const edits: ReplacementEdit[] = [];
  let tableIndex = 0;
  let count = 0;
  let cellEdit: CellEdit | undefined;

  for (const match of matches) {
    if (match.precise === false) continue;
    while (tables[tableIndex] && tables[tableIndex]!.end < match.from) tableIndex += 1;
    const table = tables[tableIndex];
    if (!table || match.to < table.start) {
      if (cellEdit) edits.push(finishCell(cellEdit));
      cellEdit = undefined;
      const insert = replacementText(query, match);
      edits.push({
        from: match.from,
        to: match.to,
        insert,
        resume: match.from + state.toText(insert).length,
        wrapBefore: match.from,
      });
    } else {
      const cell = tableCellFor(state, table, match);
      if (!cell) return null;
      if (cellEdit?.range !== cell) {
        if (cellEdit) edits.push(finishCell(cellEdit));
        const source = state.sliceDoc(cell.from, cell.to);
        cellEdit = {
          range: cell,
          source,
          literalSpans: tableCellLiteralSpans(source),
          breakSpans: tableCellBreakSpans(source),
          text: "",
          next: 0,
          start: match.from - cell.from,
        };
      }
      const from = match.from - cell.from;
      const to = match.to - cell.from;
      const literal = cellEdit.literalSpans.some((span) => span.from <= from && to <= span.to);
      if (
        splitsCellEscape(cellEdit.source, from, literal) ||
        splitsCellEscape(cellEdit.source, to, literal) ||
        cellEdit.breakSpans.some(
          (span) => (span.from < from && from < span.to) || (span.from < to && to < span.to),
        )
      ) {
        return null;
      }
      const insert = replacementText(query, match, literal ? decodeTablePipes : unescapeCellText);
      const prefix = cellEdit.text + cellEdit.source.slice(cellEdit.next, from);
      const escaped = literal
        ? escapeLiteralReplacement(insert.replace(/\r\n?|\n/g, " "), prefix)
        : escapeCellText(insert);
      if (escaped === null) return null;
      cellEdit.text = prefix + escaped;
      cellEdit.next = to;
      editedTables.add(table);
    }
    count += 1;
  }
  if (cellEdit) edits.push(finishCell(cellEdit));

  const changes = state.changes(edits);
  const nextState = state.update({ changes }).state;
  for (const original of editedTables) {
    const next = parseTableAt(nextState, changes.mapPos(original.start, -1));
    if (
      !next ||
      next.end !== changes.mapPos(original.end, 1) ||
      next.columnCount !== original.columnCount ||
      next.rows.length !== original.rows.length ||
      next.rows.some((row, index) => row.length !== original.rows[index]?.length)
    ) {
      return null;
    }
  }
  return { changes, nextState, edits, count };
}

function row() {
  const element = document.createElement("div");
  element.className = "qn-find-row";
  return element;
}

function input(name: string, label: string) {
  const element = document.createElement("input");
  element.type = "text";
  element.name = name;
  element.placeholder = label;
  element.setAttribute("aria-label", label);
  return element;
}

function button(label: string, title: string, action: () => void) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.title = title;
  element.setAttribute("aria-label", title);
  element.addEventListener("click", action);
  return element;
}

function option(label: string, onChange: () => void) {
  const element = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.addEventListener("change", onChange);
  element.append(checkbox, document.createTextNode(label));
  return { element, checkbox };
}

class DocumentFindPanel implements Panel {
  readonly top = true;
  readonly dom = document.createElement("div");
  private readonly search = input("search", "在当前笔记中查找");
  private readonly replacement = input("replace", "替换为");
  private readonly replaceRow = row();
  private readonly optionsRow = row();
  private readonly status = document.createElement("span");
  private readonly replacementMessage = document.createElement("span");
  private readonly previous = button("↑", "上一个匹配（Shift+F3）", () =>
    moveSearch(this.view, false),
  );
  private readonly next = button("↓", "下一个匹配（F3）", () => moveSearch(this.view, true));
  private readonly replaceButton = button("替换", "展开替换（Ctrl+H）", () => {
    this.setReplaceExpanded(Boolean(this.replaceRow.hidden));
    if (!this.replaceRow.hidden) this.replacement.focus();
  });
  private readonly optionsButton = button("选项", "查找选项", () => {
    this.optionsRow.hidden = !this.optionsRow.hidden;
    this.optionsButton.setAttribute("aria-expanded", String(!this.optionsRow.hidden));
  });
  private readonly replaceOne = button("替换当前", "替换当前匹配", () =>
    this.replaceMatches(false),
  );
  private readonly replaceEvery = button("全部替换", "替换所有匹配", () =>
    this.replaceMatches(true),
  );
  private readonly selectEvery = button("选中全部", "选中全部匹配", () => this.selectEveryMatch());
  private readonly matchCase = option("区分大小写", () => this.commit());
  private readonly wholeWord = option("全字匹配", () => this.commit());
  private readonly regexp = option("正则表达式", () => this.commit());
  private readonly visible = option("可见文字", () => this.changeScope());
  private query: SearchQuery;
  private matches: { from: number; to: number }[] = [];
  private truncated = false;
  private composing = false;
  private tableMatch: HTMLElement | null = null;
  private tableFrame: number | null = null;
  private tableRevealRange: SelectionRange | null = null;

  constructor(private readonly view: EditorView) {
    this.dom.className = "qn-find";
    this.dom.setAttribute("role", "search");
    this.dom.setAttribute("aria-label", "查找当前笔记");
    this.search.setAttribute("main-field", "true");
    this.status.className = "qn-find-status";
    this.status.setAttribute("role", "status");
    this.replacementMessage.className = "qn-find-replacement-message";
    this.replacementMessage.setAttribute("aria-live", "polite");
    this.previous.className = this.next.className = "qn-find-icon";
    this.optionsRow.hidden = true;
    this.optionsButton.setAttribute("aria-expanded", "false");
    this.visible.element.title = "查找行内显示的文字，可跨格式标记。正则表达式按源码查找";
    this.setReplaceExpanded(false);

    const close = button("×", "关闭查找（Esc）", () => closeSearchPanel(view));
    close.className = "qn-find-icon";
    close.name = "close";
    const findRow = row();
    findRow.append(
      this.search,
      this.status,
      this.previous,
      this.next,
      this.replaceButton,
      this.optionsButton,
      close,
    );
    this.replaceRow.append(
      this.replacement,
      this.replaceOne,
      this.replaceEvery,
      this.replacementMessage,
    );
    this.optionsRow.append(
      this.matchCase.element,
      this.wholeWord.element,
      this.regexp.element,
      this.visible.element,
      this.selectEvery,
    );
    this.dom.append(findRow, this.replaceRow, this.optionsRow);
    for (const field of [this.search, this.replacement]) {
      field.addEventListener("input", (event) => {
        if (!(event as InputEvent).isComposing && !this.composing) this.commit();
      });
      field.addEventListener("compositionstart", () => {
        this.composing = true;
      });
      field.addEventListener("compositionend", () => {
        this.composing = false;
        this.commit();
      });
    }
    this.dom.addEventListener("keydown", (event) => this.keydown(event));
    this.query = getSearchQuery(view.state);
    this.applyQuery(this.query);
    this.updateScope();
    this.countMatches();
    this.updateStatus();
    this.scheduleTableMatch(false);
    panels.set(view, this);
  }

  destroy() {
    if (this.tableFrame !== null) window.cancelAnimationFrame(this.tableFrame);
    this.tableMatch?.classList.remove("qn-find-table-match");
    panels.delete(this.view);
  }

  update(update: ViewUpdate) {
    const next = getSearchQuery(update.state);
    const searchChanged = next !== this.query && this.changedPattern(next);
    const scopeChanged =
      searchesVisibleText(update.startState) !== searchesVisibleText(update.state);
    if (update.docChanged || next !== this.query || scopeChanged)
      this.replacementMessage.textContent = "";
    if (next !== this.query) {
      this.query = next;
      this.applyQuery(next);
    }
    if (
      searchChanged ||
      scopeChanged ||
      update.startState.facet(inlineTableSearchReplacement) !==
        update.state.facet(inlineTableSearchReplacement)
    ) {
      this.updateScope();
    }
    if (update.docChanged || searchChanged || scopeChanged) this.countMatches();
    if (update.docChanged || update.selectionSet || searchChanged || scopeChanged)
      this.updateStatus();
    // The inline widget's viewport update can redraw a table without changing the document.
    if (update.transactions.length || update.viewportChanged || update.geometryChanged) {
      const reveal = update.transactions.some(
        (tr) => tr.isUserEvent("select.search") || tr.isUserEvent("input.replace"),
      );
      this.scheduleTableMatch(reveal);
    }
    if (update.state.readOnly !== update.startState.readOnly) {
      this.setReplaceExpanded(!this.replaceRow.hidden);
    }
  }

  focus(replace: boolean) {
    this.setReplaceExpanded(replace);
    const field = this.replaceRow.hidden ? this.search : this.replacement;
    field.focus();
    field.select();
  }

  focusSearch() {
    this.search.focus();
  }

  private setReplaceExpanded(expanded: boolean) {
    this.replaceButton.hidden = this.view.state.readOnly;
    this.replaceRow.hidden = this.view.state.readOnly || !expanded;
    this.replaceButton.setAttribute("aria-expanded", String(!this.replaceRow.hidden));
    this.replaceButton.title = this.replaceRow.hidden ? "展开替换（Ctrl+H）" : "收起替换";
    this.replaceButton.setAttribute("aria-label", this.replaceButton.title);
    if (this.replaceRow.hidden && this.replaceRow.contains(this.view.root.activeElement)) {
      this.search.focus();
    }
  }

  private changedPattern(next: SearchQuery) {
    return !samePattern(next, this.query);
  }

  private updateScope() {
    const { state } = this.view;
    this.visible.element.hidden = !state.facet(inlineTableSearchReplacement);
    this.visible.checkbox.disabled = this.query.regexp;
    this.visible.checkbox.checked = searchesVisibleText(state);
  }

  private changeScope() {
    if (this.composing || this.view.compositionStarted) {
      this.updateScope();
      return;
    }
    this.view.dispatch({ effects: setVisibleSearch.of(this.visible.checkbox.checked) });
    this.selectNearestMatch();
  }

  private applyQuery(query: SearchQuery) {
    if (this.search.value !== query.search) this.search.value = query.search;
    if (this.replacement.value !== query.replace) this.replacement.value = query.replace;
    this.matchCase.checkbox.checked = query.caseSensitive;
    this.wholeWord.checkbox.checked = query.wholeWord;
    this.regexp.checkbox.checked = query.regexp;
  }

  private commit() {
    const query = new SearchQuery({
      search: this.search.value,
      replace: this.replacement.value,
      caseSensitive: this.matchCase.checkbox.checked,
      wholeWord: this.wholeWord.checkbox.checked,
      regexp: this.regexp.checkbox.checked,
    });
    if (query.eq(this.query)) return;
    const searchChanged = this.changedPattern(query);
    this.view.dispatch({ effects: setSearchQuery.of(query) });
    if (searchChanged) this.selectNearestMatch();
  }

  private selectNearestMatch() {
    if (!this.matches.length) return;
    const selection = this.view.state.selection.main;
    if (this.matches.some((match) => match.from === selection.from && match.to === selection.to)) {
      return;
    }
    let match = this.matches[0]!;
    if (searchesVisibleText(this.view.state)) {
      match = this.matches.find(({ from }) => from >= selection.from) ?? match;
    } else {
      const next = this.query.getCursor(this.view.state, selection.from).next();
      if (!next.done) match = next.value;
    }
    selectSearchMatch(this.view, match);
  }

  private countMatches() {
    this.matches = [];
    this.truncated = false;
    if (!this.query.valid) return;
    if (searchesVisibleText(this.view.state)) {
      const { matches, truncated } = visibleResults(this.view.state, this.query);
      this.matches = matches;
      this.truncated = truncated;
      return;
    }
    const cursor = this.query.getCursor(this.view.state);
    while (this.matches.length < COUNT_LIMIT) {
      const result = cursor.next();
      if (result.done) return;
      this.matches.push(result.value);
    }
    this.truncated = !cursor.next().done;
  }

  private updateStatus() {
    const total = this.matches.length;
    const selection = this.view.state.selection.main;
    const current = this.matches.findIndex(
      (match) => match.from === selection.from && match.to === selection.to,
    );
    const invalid = !!this.query.search && !this.query.valid;
    this.search.setAttribute("aria-invalid", String(invalid));
    const message = invalid
      ? "正则表达式无效"
      : total
        ? `${current < 0 ? "—" : current + 1} / ${total}${this.truncated ? "+" : ""}`
        : this.query.search
          ? "无匹配"
          : "";
    if (this.status.textContent !== message) this.status.textContent = message;
    for (const control of [
      this.previous,
      this.next,
      this.replaceOne,
      this.replaceEvery,
      this.selectEvery,
    ]) {
      control.disabled = total === 0;
    }
    if (searchesVisibleText(this.view.state)) {
      const { matches } = visibleResults(this.view.state);
      this.replaceEvery.disabled ||= this.truncated;
      this.selectEvery.disabled ||= this.truncated || matches.some((match) => !match.replaceable);
    }
  }

  private selectEveryMatch() {
    const { state } = this.view;
    if (!searchesVisibleText(state)) {
      selectMatches(this.view);
      return;
    }
    const { matches, truncated } = visibleResults(state);
    if (!matches.length || truncated || matches.some((match) => !match.replaceable)) return;
    this.view.dispatch({
      selection: EditorSelection.create(
        matches.map(({ from, to }) => EditorSelection.range(from, to)),
      ),
      userEvent: "select.search",
    });
  }

  private replaceVisibleMatches(all: boolean) {
    const { state } = this.view;
    const { matches, truncated } = visibleResults(state);
    if (all && truncated) return;
    const { from, to } = state.selection.main;
    const current = matches.find((match) => match.from === from && match.to === to);
    if (!all && !current) {
      moveVisibleMatch(this.view, true);
      return;
    }
    const targets = all ? matches : current ? [current] : [];
    const plan = targets.every((match) => match.replaceable)
      ? prepareVisibleSearchReplacements(state, targets, this.query.replace)
      : null;
    if (!plan) {
      this.replacementMessage.textContent =
        "匹配包含格式边界或受保护内容，未替换。可检查源码后修改。";
      return;
    }
    if (!plan.count || plan.changes.empty) return;
    const announcement = all
      ? state.phrase("replaced $ matches", plan.count)
      : state.phrase("replaced match on line $", state.doc.lineAt(from).number);
    let next: VisibleMatch | undefined;
    if (!all) {
      const { matches: remaining } = visibleResults(plan.nextState, this.query);
      next =
        remaining.find((match) => match.visibleFrom >= plan.resume) ??
        remaining.find((match) => match.visibleTo <= plan.wrapBefore);
    }
    this.view.dispatch({
      changes: plan.changes,
      selection: next ? { anchor: next.from, head: next.to } : undefined,
      effects: [
        EditorView.announce.of(announcement),
        ...(next ? [EditorView.scrollIntoView(next.from)] : []),
      ],
      annotations: isolateHistory.of("full"),
      userEvent: all ? "input.replace.all" : "input.replace",
    });
    this.replacementMessage.textContent = announcement;
  }

  private replaceMatches(all: boolean) {
    const { state } = this.view;
    if (this.composing || this.view.compositionStarted || state.readOnly || !this.query.valid)
      return;
    this.replacementMessage.textContent = "";
    if (searchesVisibleText(state)) {
      this.replaceVisibleMatches(all);
      return;
    }
    const { from, to } = state.selection.main;
    let matches: Iterable<SearchMatch>;
    if (all) {
      matches = findMatches(state, this.query);
    } else {
      const current = this.query.getCursor(state, from).next();
      const match: SearchMatch | undefined = current.done ? undefined : current.value;
      if (!match || match.from !== from || match.to !== to || match.precise === false) {
        findNext(this.view);
        return;
      }
      matches = [match];
    }

    const plan = prepareReplacements(state, this.query, matches);
    if (!plan) {
      this.replacementMessage.textContent = "匹配涉及表格结构，未执行替换。可在源码模式中编辑。";
      return;
    }
    if (!plan.count) return;

    const announcement = all
      ? state.phrase("replaced $ matches", plan.count)
      : state.phrase("replaced match on line $", state.doc.lineAt(from).number);
    const effects: StateEffect<unknown>[] = [EditorView.announce.of(announcement)];
    let selection: { anchor: number; head: number } | undefined;
    const edit = !all ? plan.edits[0] : undefined;
    if (edit) {
      const resume = from === to && edit.resume === edit.wrapBefore ? edit.resume + 1 : edit.resume;
      const after =
        resume <= plan.nextState.doc.length
          ? this.query.getCursor(plan.nextState, resume).next()
          : { done: true as const, value: undefined };
      const next = after.done
        ? this.query.getCursor(plan.nextState, 0, edit.wrapBefore).next()
        : after;
      if (!next.done) {
        selection = { anchor: next.value.from, head: next.value.to };
        effects.push(EditorView.scrollIntoView(next.value.from));
      }
    }
    this.view.dispatch({
      changes: plan.changes,
      effects,
      selection,
      annotations: isolateHistory.of("full"),
      userEvent: all ? "input.replace.all" : "input.replace",
    });
    this.replacementMessage.textContent = announcement;
  }

  private scheduleTableMatch(reveal: boolean) {
    const selection = this.view.state.selection.main;
    if (reveal) this.tableRevealRange = selection;
    else if (!this.tableRevealRange?.eq(selection)) this.tableRevealRange = null;
    if (this.tableFrame !== null) return;
    this.tableFrame = window.requestAnimationFrame(() => {
      this.tableFrame = null;
      const target = this.findTableMatch(this.tableRevealRange !== null);
      if (target !== this.tableMatch) {
        this.tableMatch?.classList.remove("qn-find-table-match");
        target?.classList.add("qn-find-table-match");
        this.tableMatch = target;
      }
      if (target && this.tableRevealRange) {
        target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        this.tableRevealRange = null;
      }
    });
  }

  private findTableMatch(reveal: boolean): HTMLElement | null {
    const { from, to } = this.view.state.selection.main;
    if (!this.matches.some((match) => match.from === from && match.to === to)) return null;
    return locateTableMatch(this.view, { from, to }, reveal);
  }

  private keydown(event: KeyboardEvent) {
    if (this.composing || event.isComposing || event.keyCode === 229) return;
    if (handleDocumentSearchShortcut(this.view, event) || event.key !== "Enter") return;
    if (event.target === this.search) {
      event.preventDefault();
      moveSearch(this.view, !event.shiftKey);
    } else if (event.target === this.replacement) {
      event.preventDefault();
      this.replaceMatches(false);
    }
  }
}

export function openDocumentSearch(
  view: EditorView,
  replace: boolean,
  cellSelection?: CellRange | null,
): boolean {
  if (view.compositionStarted) return false;
  const visible = searchesVisibleText(view.state);
  const priorQuery = cellSelection !== undefined || visible ? getSearchQuery(view.state) : null;
  const selected = cellSelection === undefined ? view.state.selection.main : cellSelection;
  const selectionText =
    visible && selected && selected.from < selected.to && selected.to - selected.from <= 100
      ? visibleSearchDocument(view.state).selectionText(selected.from, selected.to)
      : null;
  if (!searchPanelOpen(view.state)) openSearchPanel(view);
  if (priorQuery) {
    // The native cell selection is independent of CodeMirror's last body selection.
    const selectedText =
      selectionText ??
      (cellSelection ? view.state.sliceDoc(cellSelection.from, cellSelection.to) : null);
    const queryText = selectedText?.replace(/\\(?=[nrt\\])/g, "\\\\").replace(/\n/g, "\\n");
    const query = queryText
      ? new SearchQuery({
          ...priorQuery,
          search: queryText,
          literal: false,
          regexp: false,
          wholeWord: false,
        })
      : priorQuery;
    if (cellSelection || !query.eq(getSearchQuery(view.state))) {
      view.dispatch({
        effects: setSearchQuery.of(query),
        ...(cellSelection
          ? {
              selection: { anchor: cellSelection.from, head: cellSelection.to },
              userEvent: "select.search",
            }
          : {}),
      });
    }
  }
  panels.get(view)?.focus(replace);
  return true;
}

function showSearch(replace: boolean): Command {
  return (view) => openDocumentSearch(view, replace);
}

const find = showSearch(false);

function navigateSearch(forward: boolean): Command {
  return (view) => {
    if (view.compositionStarted) return false;
    if (!getSearchQuery(view.state).valid) return find(view);
    moveSearch(view, forward);
    return true;
  };
}

/** Cell editors and the find panel handle a limited shortcut scope outside the main editor. */
export function handleDocumentSearchShortcut(view: EditorView, event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (
    event.key === "F3" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event.target instanceof HTMLElement &&
    event.target.classList.contains("cm-table-cell")
  ) {
    const panel = panels.get(view);
    if (panel) panel.focusSearch();
    else find(view);
  }
  if (!runScopeHandlers(view, event, panelScope)) return false;
  event.preventDefault();
  return true;
}

export const documentSearchExtensions = [
  visibleSearchChoice,
  search({ top: true, createPanel: (view) => new DocumentFindPanel(view) }),
  visibleMatchHighlights,
  EditorView.editorAttributes.of((view) =>
    searchesVisibleText(view.state) ? { class: "qn-visible-find" } : null,
  ),
  keymap.of([
    { key: "Mod-f", scope: searchScopes, run: find },
    { key: "Mod-h", scope: searchScopes, run: showSearch(true) },
    {
      key: "F3",
      scope: searchScopes,
      run: navigateSearch(true),
      shift: navigateSearch(false),
    },
    { key: "Escape", scope: searchScopes, run: closeSearchPanel },
  ]),
  EditorState.phrases.of({
    "current match": "当前匹配",
    "on line": "行号",
    "replaced match on line $": "已替换第 $ 行的匹配项",
    "replaced $ matches": "已替换 $ 项",
  }),
  EditorView.theme({
    ".cm-panels-top": {
      backgroundColor: "var(--color-surface-muted)",
      borderBottom: "1px solid var(--color-border)",
      color: "var(--color-text)",
    },
    ".qn-find": {
      display: "grid",
      gap: "6px",
      maxWidth: "590px",
      marginLeft: "auto",
      padding: "6px 12px",
      fontFamily: "var(--font-ui)",
      fontSize: "13px",
    },
    ".qn-find-row": {
      display: "flex",
      alignItems: "center",
      justifyContent: "flex-end",
      flexWrap: "wrap",
      gap: "5px",
    },
    ".qn-find [hidden]": { display: "none" },
    ".qn-find-replacement-message": { color: "var(--color-text-muted)" },
    ".qn-find-replacement-message:empty": { display: "none" },
    ".qn-find input[type=text]": {
      minWidth: "120px",
      flex: "1 1 140px",
      height: "30px",
      boxSizing: "border-box",
      padding: "0 8px",
      font: "inherit",
      color: "var(--color-text)",
      backgroundColor: "var(--color-surface)",
      border: "1px solid var(--color-border)",
      borderRadius: "6px",
    },
    ".qn-find input[aria-invalid=true]": { borderColor: "var(--color-danger)" },
    ".qn-find label": {
      display: "inline-flex",
      alignItems: "center",
      gap: "4px",
      whiteSpace: "nowrap",
    },
    ".qn-find-status": {
      minWidth: "48px",
      textAlign: "center",
      color: "var(--color-text-muted)",
      fontVariantNumeric: "tabular-nums",
      whiteSpace: "nowrap",
    },
    ".qn-find button": {
      height: "30px",
      padding: "0 7px",
      font: "inherit",
      color: "var(--color-text)",
      background: "transparent",
      border: "1px solid transparent",
      borderRadius: "6px",
      cursor: "pointer",
      whiteSpace: "nowrap",
    },
    ".qn-find button.qn-find-icon": {
      width: "30px",
      padding: "0",
      fontSize: "17px",
    },
    ".qn-find button[aria-expanded=true], .qn-find button:hover:not(:disabled)": {
      backgroundColor: "var(--color-accent-soft)",
      color: "var(--color-accent)",
    },
    ".qn-find button:disabled": { opacity: ".45", cursor: "default" },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--color-warning) 28%, transparent)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "var(--color-selection)",
      outline: "1px solid var(--color-accent)",
    },
    "&.qn-visible-find .cm-searchMatch": {
      backgroundColor: "transparent",
      outline: "none",
    },
    ".qn-visible-match": {
      backgroundColor: "color-mix(in srgb, var(--color-warning) 28%, transparent)",
    },
    ".qn-visible-match-current": {
      backgroundColor: "var(--color-selection)",
      outline: "1px solid var(--color-accent)",
    },
    ".qn-find-table-match": {
      backgroundColor: "var(--color-accent-soft)",
      outline: "2px solid var(--color-accent)",
      outlineOffset: "-2px",
    },
  }),
];
