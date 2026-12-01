import type { TableCellRegion } from "./table-model";
import "./table-region.css";

/** Paint the visible part of a logical cell range without changing the active textarea. */
export function paintTableRegion(root: HTMLElement, region: TableCellRegion | null): void {
  const previouslyPainted = new Set(root.querySelectorAll<HTMLElement>("[data-table-region]"));
  if (region) {
    const rows = root.querySelectorAll<HTMLTableRowElement>(
      ".cm-table-grid > :is(thead, tbody) > tr[data-table-row]",
    );
    for (const row of rows) {
      const index = Number(row.dataset.tableRow);
      if (!(index >= region.top && index <= region.bottom)) continue;
      for (const cell of row.cells) {
        if (cell.dataset.tableColumn === undefined) continue;
        const col = Number(cell.dataset.tableColumn);
        if (!(col >= region.left && col <= region.right)) continue;
        const edges = [
          index === region.top ? "top" : "",
          index === region.bottom ? "bottom" : "",
          col === region.left ? "left" : "",
          col === region.right ? "right" : "",
        ]
          .filter(Boolean)
          .join(" ");
        if (cell.dataset.tableRegion !== edges) cell.dataset.tableRegion = edges;
        previouslyPainted.delete(cell);
      }
    }
  }
  for (const cell of previouslyPainted) delete cell.dataset.tableRegion;
}
