import {
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type INumberingOptions,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from "docx";

type Block = Paragraph | Table;
type Numbering = INumberingOptions["config"][number];
const headings = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

async function embeddedImage(element: Element): Promise<ImageRun> {
  const source = element.getAttribute("src") ?? "";
  const match = /^data:image\/(png|jpeg|gif|bmp|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(source);
  if (!match) throw new Error("图片格式不支持");
  let bytes = Uint8Array.from(atob(match[2]!), (c) => c.charCodeAt(0));
  const format = match[1]!;
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/" + format }));
  try {
    let type: "png" | "jpg" | "gif" | "bmp" = "png";
    if (format === "webp") {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法转换本地图片");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]!), (c) =>
        c.charCodeAt(0),
      );
    } else {
      type = format === "jpeg" ? "jpg" : (format as "png" | "gif" | "bmp");
    }
    const width = Math.max(
      1,
      Math.min(
        Number(element.getAttribute("width")) || bitmap.width,
        600,
        (850 * bitmap.width) / bitmap.height,
      ),
    );
    const alt = element.getAttribute("alt") || "笔记图片";
    return new ImageRun({
      type,
      data: bytes,
      transformation: { width, height: Math.max(1, (width * bitmap.height) / bitmap.width) },
      altText: { title: alt, name: alt, description: alt },
    });
  } finally {
    bitmap.close();
  }
}

export async function createWordDocument(html: string, title: string) {
  const main = new DOMParser()
    .parseFromString(html, "text/html")
    .querySelector(".qn-export-document");
  if (!main) throw new Error("找不到要导出的笔记正文");
  const numbering: Numbering[] = [];
  let skippedImages = false;

  async function inline(nodes: Iterable<Node>, style: IRunOptions = {}): Promise<ParagraphChild[]> {
    const result: ParagraphChild[] = [];
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        result.push(new TextRun({ ...style, text: node.textContent ?? "" }));
        continue;
      }
      if (!(node instanceof Element)) continue;
      const tag = node.tagName.toLowerCase();
      const tex =
        node.classList.contains("katex") &&
        node.querySelector('annotation[encoding="application/x-tex"]');
      if (tex) result.push(new TextRun({ ...style, text: tex.textContent ?? "" }));
      else if (tag === "br") result.push(new TextRun({ break: 1 }));
      else if (tag === "img") {
        try {
          result.push(await embeddedImage(node));
        } catch {
          skippedImages = true;
          result.push(
            new TextRun({ text: "[图片：" + (node.getAttribute("alt") || "无法嵌入") + "]" }),
          );
        }
      } else if (tag === "a" && /^(https?:\/\/|mailto:)/i.test(node.getAttribute("href") || "")) {
        result.push(
          new ExternalHyperlink({
            link: node.getAttribute("href")!,
            children: await inline(node.childNodes, { ...style, style: "Hyperlink" }),
          }),
        );
      } else {
        const next = {
          ...style,
          bold: style.bold || tag === "strong" || tag === "b",
          italics: style.italics || tag === "em" || tag === "i",
          strike: style.strike || tag === "s" || tag === "del",
          font: tag === "code" ? "Consolas" : style.font,
        };
        result.push(...(await inline(node.childNodes, next)));
      }
    }
    return result;
  }

  async function blocks(nodes: Iterable<Node>, depth = 0): Promise<Block[]> {
    const result: Block[] = [];
    let pending: Node[] = [];
    const flush = async () => {
      if (pending.some((n) => n.nodeType !== Node.TEXT_NODE || n.textContent?.trim()))
        result.push(new Paragraph({ children: await inline(pending) }));
      pending = [];
    };
    for (const node of nodes) {
      const tag = node instanceof Element ? node.tagName.toLowerCase() : "";
      if (
        !(node instanceof Element) ||
        !/^(h[1-6]|p|pre|blockquote|div|ol|ul|table|figure|hr|section|nav)$/.test(tag)
      ) {
        pending.push(node);
        continue;
      }
      await flush();
      if (tag === "table") {
        const rows: TableRow[] = [];
        for (const row of (node as HTMLTableElement).rows) {
          const cells: TableCell[] = [];
          for (const cell of row.cells) {
            const content = await blocks(cell.childNodes, depth);
            if (!(content.at(-1) instanceof Paragraph)) content.push(new Paragraph(""));
            cells.push(new TableCell({ children: content }));
          }
          if (cells.length)
            rows.push(
              new TableRow({
                children: cells,
                tableHeader: row.parentElement?.tagName === "THEAD",
              }),
            );
        }
        if (rows.length)
          result.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
      } else if (tag === "ul" || tag === "ol") {
        const reference = "list-" + numbering.length;
        const level = Math.min(depth, 8);
        const start = Number.parseInt(node.getAttribute("start") || "1", 10);
        numbering.push({
          reference,
          levels: [
            {
              level,
              format: tag === "ol" ? LevelFormat.DECIMAL : LevelFormat.BULLET,
              start: Number.isSafeInteger(start) && start > 0 ? start : 1,
              text: tag === "ol" ? "%" + (level + 1) + "." : "•",
              style: { paragraph: { indent: { left: (level + 1) * 360, hanging: 240 } } },
            },
          ],
        });
        for (const item of node.children) {
          const children = await blocks(item.childNodes, depth + 1);
          const first = children[0];
          const marker = { reference, level };
          if (first instanceof Paragraph) children[0] = first.with({ numbering: marker });
          else children.unshift(new Paragraph({ numbering: marker }));
          result.push(...children);
        }
      } else if (tag === "pre") {
        for (const line of (node.textContent ?? "").replace(/\n$/, "").split("\n"))
          result.push(new Paragraph({ children: [new TextRun({ text: line, font: "Consolas" })] }));
      } else if (tag === "p" || /^h[1-6]$/.test(tag)) {
        const options: IParagraphOptions = {
          heading: headings[Number(tag[1]) - 1],
          children: await inline(node.childNodes),
        };
        result.push(new Paragraph(options));
      } else if (tag === "hr") result.push(new Paragraph({ thematicBreak: true }));
      else result.push(...(await blocks(node.childNodes, depth)));
    }
    await flush();
    return result;
  }

  const children = await blocks(main.childNodes);
  const file = new Document({
    title,
    creator: "QuickNote",
    numbering: { config: numbering },
    sections: [{ children: children.length ? children : [new Paragraph("")] }],
  });
  return { base64: await Packer.toBase64String(file), skippedImages };
}
