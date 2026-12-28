import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { desktop } from "./ux-desktop.mjs";

const a = "计划.md",
  b = "结论.md";
const docs = {
  [a]: "# 计划\n\n![示意图](图/布局.png) [说明](图/说明.txt) [结论](结论.md) [别篇](未选.md) [查阅](https://example.invalid/person)\n",
  [b]: "# 结论\n\n![图](资料/布局.png) [同一文件](图/说明.txt) [缺图](遗失.png)\n",
  "未选.md": "# 内部资料",
  "图/布局.png": "image-a",
  "图/说明.txt": "随包说明",
  "资料/布局.png": "image-b",
  "单独的材料.csv": "整库才包含",
  "资料/随手记录.txt": "未被引用的普通文件",
};
await desktop(
  "delivery",
  ({ root, config }) => {
    config.noteListCollapsed = false;
    for (const [file, body] of Object.entries(docs)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
    }
  },
  async ({ page, root, temp, data, invoke, status, qa, pass, quit, launch }) => {
    const button = (name) => page.getByRole("button", { name, exact: true });
    const shot = (name) => page.screenshot({ path: path.join(qa, name + ".png") });
    const target = { workspaceId: status.id, expectedWorkspaceRoot: status.root };
    const workspaceId = status.id;
    await page.locator(".tree-note").first().waitFor();
    if (await button("不再提示").isVisible()) await button("不再提示").click();
    await button("列表操作").click();
    await page.getByRole("menuitem", { name: "打包多篇笔记" }).click();
    const select = (file) => page.getByRole("checkbox", { name: "选择 " + file, exact: true });
    await select(a).check();
    assert.ok(await button("预览交付包（1）").isDisabled());
    await select(b).check();
    await button("预览交付包（2）").click();
    const review = page.locator(".selection-review");
    await button("确认另存 ZIP…").waitFor();
    const text = await review.innerText();
    for (const expected of [
      "2 篇笔记",
      "3 个附件",
      "未选.md",
      "遗失.png",
      "同名附件",
      "含外部地址",
    ])
      assert.ok(text.includes(expected), text);
    assert.ok(!text.includes("单独的材料.csv") && !text.includes("example.invalid"));
    await shot("delivery-preview");
    await button("返回选择").click();
    assert.ok((await select(a).isChecked()) && (await select(b).isChecked()));
    await page.locator(".batch-actions").getByText("取消", { exact: true }).click();
    assert.equal(fs.readdirSync(temp).filter((f) => f.endsWith(".zip")).length, 0);
    pass("多篇包可返回修改选择，共享附件去重，标出缺图、同名、外链和未选笔记，未生成文件");

    const relativePath = a;
    const baseRevision = (await invoke("note_read", { workspaceId, relativePath })).revision;
    const content = "本机的待处理草稿";
    await invoke("recovery_put", { workspaceId, relativePath, content, baseRevision });
    await page.evaluate(() => {
      location.hash = "#/workspaces?tab=backup";
    });
    await button("创建备份…").click();
    await button("确认并选择保存位置…").waitFor();
    const preview = await page.locator(".backup-review").innerText();
    for (const expected of ["1 份", "单独的材料.csv", "资料/随手记录.txt", "识别到引用的附件 · 3"])
      assert.ok(preview.includes(expected), preview);
    await shot("backup-preview");
    await button("取消备份").click();
    const outputPath = path.join(temp, "backup.zip");
    const plan = await invoke("backup_preview", { ...target, includeGit: false });
    const run = () =>
      invoke("backup_create", {
        workspaceId,
        outputPath,
        expectedRevision: plan.revision,
        includeGit: false,
      });
    const changed = path.join(root, "单独的材料.csv");
    fs.writeFileSync(changed, "已变化");
    await assert.rejects(run);
    assert.ok(!fs.existsSync(outputPath));
    fs.writeFileSync(changed, docs["单独的材料.csv"]);
    const backup = await run();
    assert.equal(backup.entries, plan.notes.length + plan.attachments.length + plan.other.length);
    const bytes = unzipSync(fs.readFileSync(outputPath));
    assert.ok(!Object.values(bytes).some((v) => Buffer.from(v).toString("utf8").includes(content)));
    const restored = await invoke("backup_restore", {
      path: outputPath,
      targetParent: temp,
      directoryName: "恢复核对",
    });
    assert.equal(path.dirname(fs.realpathSync(restored.path)), fs.realpathSync(temp));
    assert.notEqual(fs.realpathSync(restored.path), fs.realpathSync(root));
    for (const [file, body] of Object.entries(docs))
      assert.equal(fs.readFileSync(path.join(restored.path, file), "utf8"), body);
    assert.equal((await invoke("recovery_get", { workspaceId, relativePath })).content, content);
    pass("备份展示额外文件和草稿，拒绝使用过期清单，还原 8 个样本并逐字检查，草稿留在本机");

    // Only isolated fixture data. A missing account fails before any provider request.
    const partition =
      "ws-" +
      createHash("sha256")
        .update("quicknote-workspace-id:" + workspaceId)
        .digest("hex")
        .slice(0, 32);
    const dir = path.join(data, "team-sync", partition);
    const binding = {
      id: randomUUID(),
      accountId: randomUUID(),
      accountLogin: "local-only",
      repositoryId: "qa",
      owner: "local",
      repository: "offline",
      branch: "main",
      remoteDirectory: "notes",
      remoteUrl: "https://example.invalid/local/offline.git",
    };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "binding.json"), JSON.stringify(binding));
    fs.writeFileSync(path.join(dir, "baseline-" + binding.id + ".json"), "{}");
    const overview = () => invoke("sync_local_overview", { ...target, notePath: a });
    const old = await overview();
    assert.equal(old.kind, "team");
    assert.ok(old.lastSuccess && old.fileIncluded && !old.failed);
    const sync = { ...target, bindingId: binding.id };
    await assert.rejects(() => invoke("team_sync_preview", sync));
    assert.ok((await overview()).previewFailed);
    await assert.rejects(() =>
      invoke("team_sync_execute", { ...sync, expectedRevision: "offline-fixture" }),
    );
    const after = await overview();
    assert.ok(after.failed && after.lastAttempt && !after.previewFailed);
    assert.equal(after.lastSuccess, old.lastSuccess);
    const activity = fs.readFileSync(path.join(dir, "activity-" + binding.id + ".json"), "utf8");
    assert.ok(!activity.includes(binding.accountId) && !activity.includes(binding.remoteUrl));
    await quit();
    ({ page, invoke } = await launch());
    const badge = page.locator(".sync-badge");
    await badge.filter({ hasText: "上次同步失败" }).waitFor();
    assert.match(await badge.getAttribute("title"), /工作区上次成功/);
    assert.equal((await overview()).lastSuccess, old.lastSuccess);
    for (const [file, body] of Object.entries(docs))
      assert.equal(fs.readFileSync(path.join(root, file), "utf8"), body);
    pass(
      "本地模拟已同步基线，缺失账号导致预览及执行失败，重启后显示上次失败、保留上次成功且源文件完整",
    );
  },
);
