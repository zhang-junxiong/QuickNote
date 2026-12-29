import { documentText } from "./document-text";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { scanMarkdownMath } from "./math-syntax";
import { mathRendererReady, renderMath, renderMathAsync } from "./math-render";
import { renderMermaidDiagram } from "./diagram-render";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { flushActiveTableEdit } from "./table-widget";
import "./structured-preview.css";

type PreviewRange = {
  from: number;
  to: number;
  bodyFrom: number;
  source: string;
  kind: "inline-math" | "math" | "mermaid";
};

function scanPreviews(state: EditorState) {
  const source = documentText(state.doc);
  const inline: PreviewRange[] = [];
  const blocks: PreviewRange[] = [];
  if (source.includes("$")) {
    for (const math of scanMarkdownMath(source)) {
      const range: PreviewRange = {
        from: math.from,
        to: math.to,
        bodyFrom: math.bodyFrom,
        source: math.tex,
        kind: math.display ? "math" : "inline-math",
      };
      (math.display ? blocks : inline).push(range);
    }
  }
  if (/^ {0,3}(?:`{3,}|~{3,})[ \t]*mermaid[ \t]*$/im.test(source)) {
    const diagrams: PreviewRange[] = [];
    let formula = 0;
    quicknoteMarkdownParser.parse(source).iterate({
      enter({ name, node }) {
        if (name !== "FencedCode") return;
        if (node.parent?.name !== "Document") return false;
        const info = node.getChild("CodeInfo");
        const content = node.getChild("CodeText");
        const marks = node.getChildren("CodeMark");
        if (
          !info ||
          !content ||
          marks.length !== 2 ||
          source.slice(info.from, info.to).trim().toLowerCase() !== "mermaid"
        )
          return false;
        while (blocks[formula] && blocks[formula]!.to <= node.from) formula += 1;
        if (blocks[formula] && blocks[formula]!.from < node.to) return false;
        diagrams.push({
          from: state.doc.lineAt(node.from).from,
          to: state.doc.lineAt(node.to).to,
          bodyFrom: content.from,
          source: source.slice(content.from, content.to),
          kind: "mermaid",
        });
        return false;
      },
    });
    for (const diagram of diagrams) blocks.push(diagram);
    blocks.sort((left, right) => left.from - right.from);
  }
  return { inline, blocks };
}

export const structuredPreviewSources = StateField.define<ReturnType<typeof scanPreviews>>({
  create: scanPreviews,
  update(previous, transaction) {
    return transaction.docChanged ? scanPreviews(transaction.state) : previous;
  },
});

export function previewSources(state: EditorState) {
  return state.field(structuredPreviewSources, false) ?? scanPreviews(state);
}

export function overlapsPreview(ranges: readonly PreviewRange[], from: number, to: number) {
  return ranges.some((range) => range.from < to && from < range.to);
}

function editingSource(state: EditorState, range: PreviewRange) {
  return (
    !state.readOnly &&
    state.selection.ranges.some(
      (selection) => selection.from > range.from && selection.to < range.to,
    )
  );
}

class PreviewWidget extends WidgetType {
  constructor(
    readonly range: PreviewRange,
    readonly editable: boolean,
  ) {
    super();
  }

  eq(other: PreviewWidget) {
    return (
      this.editable === other.editable &&
      this.range.from === other.range.from &&
      this.range.to === other.range.to &&
      this.range.bodyFrom === other.range.bodyFrom &&
      this.range.kind === other.range.kind &&
      this.range.source === other.range.source
    );
  }

  toDOM(view: EditorView) {
    const { range } = this;
    const page = view.dom.ownerDocument;
    const inline = range.kind === "inline-math";
    const root = page.createElement(inline ? "span" : "figure");
    root.className = inline ? "qn-inline-formula" : "qn-structured-preview";
    root.dataset.previewKind = range.kind;
    const edit = () => {
      if (
        !root.isConnected ||
        view.state.readOnly ||
        view.compositionStarted ||
        !flushActiveTableEdit()
      )
        return;
      const current = previewSources(view.state)[inline ? "inline" : "blocks"].some(
        (candidate) =>
          candidate.from === range.from &&
          candidate.bodyFrom === range.bodyFrom &&
          candidate.to === range.to &&
          candidate.kind === range.kind &&
          candidate.source === range.source,
      );
      if (!current) return;
      view.dispatch({
        selection: { anchor: range.bodyFrom },
        effects: EditorView.scrollIntoView(range.bodyFrom),
      });
      view.focus();
    };
    if (inline && this.editable) {
      root.tabIndex = 0;
      root.setAttribute("role", "button");
      root.setAttribute("aria-label", "编辑行内公式");
      root.title = "点击编辑公式";
      root.addEventListener("click", (event) => {
        if (!(event.ctrlKey || event.shiftKey || event.altKey || event.metaKey)) edit();
      });
      root.addEventListener("keydown", (event) => {
        if (event.isComposing || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        edit();
      });
    }

    const body = page.createElement(inline ? "span" : "div");
    body.className = "qn-preview-body";
    if (!inline) {
      const header = page.createElement("figcaption");
      header.append(range.kind === "mermaid" ? "Mermaid" : "公式");
      if (this.editable) {
        const button = page.createElement("button");
        button.type = "button";
        button.textContent = "编辑源码";
        button.addEventListener("click", edit);
        header.append(button);
      }
      root.append(header);
    }
    root.append(body);
    if (range.kind === "mermaid") {
      body.textContent = "正在生成图表…";
      void renderMermaidDiagram(range.source).then((result) => {
        if (!root.isConnected) return;
        body.textContent = "";
        if (!result.ok) {
          this.showProblem(body, result.message);
        } else {
          const image = page.createElement("img");
          image.alt = "Mermaid 图表";
          image.addEventListener("load", () => {
            if (root.isConnected) view.requestMeasure();
          });
          image.src = result.dataUrl;
          body.append(image);
        }
        view.requestMeasure();
      });
    } else {
      body.textContent = range.source;
      const showMath = (html: string | null) => {
        body.textContent = "";
        if (html === null) this.showProblem(body, "公式无法渲染");
        else body.innerHTML = html;
      };
      if (mathRendererReady()) showMath(renderMath(range.source, !inline));
      else
        void renderMathAsync(range.source, !inline).then((html) => {
          if (
            !root.isConnected ||
            !previewSources(view.state)[inline ? "inline" : "blocks"].some(
              (candidate) =>
                candidate.from === range.from &&
                candidate.to === range.to &&
                candidate.source === range.source,
            )
          )
            return;
          showMath(html);
          view.requestMeasure();
        });
    }
    return root;
  }

  private showProblem(body: HTMLElement, message: string) {
    const fallback = body.ownerDocument.createElement(
      this.range.kind === "inline-math" ? "code" : "pre",
    );
    fallback.textContent = this.range.source;
    body.classList.add("qn-preview-error");
    body.title = message;
    body.append(body.ownerDocument.createTextNode(message + " "), fallback);
  }
}

export function previewDecorations(
  state: EditorState,
  ranges: readonly PreviewRange[],
  from: number,
  to: number,
): Range<Decoration>[] {
  return ranges
    .filter((range) => range.to >= from && range.from <= to && !editingSource(state, range))
    .map((range) =>
      Decoration.replace({
        block: range.kind !== "inline-math",
        widget: new PreviewWidget(range, !state.readOnly),
      }).range(range.from, range.to),
    );
}
