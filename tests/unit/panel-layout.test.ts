import { expect, it } from "vitest";
import { panelLayout } from "@/features/notes/panel-layout";
import { validPageWidth } from "@/features/editor/writing-layout";

it("宽屏允许独立大纲与自定义栏宽，狭窄时只限当前显示宽度", () => {
  const sizes = { sidebar: 380, list: 500 };
  expect(panelLayout(1920, sizes, false, false, true)).toMatchObject({ ...sizes, dock: true });
  for (const width of [701, 800, 960, 1023, 1024, 1100, 1280]) {
    const { sidebar, list, style, dock } = panelLayout(width, sizes, false, false, true);
    expect(sidebar).toBeGreaterThanOrEqual(180);
    expect(list).toBeGreaterThanOrEqual(222);
    expect(width - sidebar - list - parseInt(style["--outline-width"])).toBeGreaterThanOrEqual(
      Math.min(320, width - 402),
    );
    if (width < 1024) expect(dock).toBe(false);
  }
  expect(panelLayout(1920, sizes, false, false, true)).toMatchObject({ ...sizes, dock: true });
});
it("不应用无效储存值，收起时不预留空白", () => {
  expect(panelLayout(1366, { sidebar: NaN, list: Infinity }, false, false, false)).toMatchObject({
    sidebar: 208,
    list: 286,
  });
  expect(panelLayout(1366, {}, true, true, false)).toMatchObject({ sidebar: 64, list: 0 });
  expect([0, 479, 480, 960, 999.5, 2200, 2201, Infinity].map(validPageWidth)).toEqual([
    false,
    false,
    true,
    true,
    false,
    true,
    false,
    false,
  ]);
});
