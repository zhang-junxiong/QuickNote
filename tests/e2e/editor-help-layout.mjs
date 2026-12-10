import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Run from the repository root with: node tests/e2e/editor-help-layout.mjs
const server = await createServer({
  cacheDir: "node_modules/.cache/editor-help-layout",
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [
    {
      name: "editor-help-test-page",
      transformIndexHtml: {
        order: "pre",
        handler: () => `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <div id="app"></div><script type="module">
          import { createApp } from "vue";
          import Help from "/src/features/editor/EditorHelpDialog.vue";
          import "/src/styles/tokens.css";
          import "/src/styles/base.css";
          createApp(Help).mount("#app");
        </script></html>`,
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge" });
  for (const [width, height] of [
    [2560, 1370],
    [1280, 720],
    [800, 480],
    [390, 520],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0]);
    const dialog = page.getByRole("dialog", { name: "编辑使用说明" });
    const search = dialog.getByRole("searchbox");
    const nav = dialog.getByRole("navigation", { name: "帮助分类" });
    const content = dialog.getByRole("region", { name: "使用说明内容" });
    await search.waitFor();
    const geometry = () => Promise.all([dialog, search, nav].map((el) => el.boundingBox()));
    const initial = await geometry();
    const box = initial[0];
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
    );

    const article = content.locator("article:visible");
    const groups = await article.locator("details").all();
    assert.ok(groups.length > 1);
    for (const group of groups) {
      if (!(await group.evaluate((el) => el.open))) await group.locator("summary").click();
    }
    const last = article.locator("p").last();
    await last.scrollIntoViewIfNeeded();
    const [reader, ending] = await Promise.all([content.boundingBox(), last.boundingBox()]);
    assert.ok(
      ending.y + ending.height <= reader.y + reader.height + 1 &&
        ending.y + ending.height > reader.y,
    );
    assert.ok(
      await content.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1),
    );
    assert.deepEqual(await geometry(), initial, "阅读长分类");

    for (const name of ["链接与目录", "标签和副本"]) {
      await nav.getByRole("button", { name, exact: true }).click();
      await content.getByRole("heading", { name, exact: true }).waitFor();
      assert.deepEqual(await geometry(), initial, name);
      assert.equal(await content.evaluate((el) => el.scrollTop), 0);
    }

    await search.fill("Ctrl+F");
    await content.getByRole("button").first().waitFor();
    assert.deepEqual(await geometry(), initial, "搜索命中");
    await search.fill("无此操作xyz173964");
    await content.getByText(/没有找到相关操作/).waitFor();
    assert.deepEqual(await geometry(), initial, "搜索无结果");
    await page.close();
    console.log(`PASS 编辑帮助布局 ${width}×${height}`);
  }
} finally {
  await browser?.close();
  await server.close();
}
