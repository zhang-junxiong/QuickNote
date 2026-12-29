import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

const note = "第一站\n\n湖边的树开花了。\n";
const dir = "共享材料";
await desktop(
  "agent",
  ({ root, temp }) => {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, "周会.md"), note);
    fs.writeFileSync(path.join(root, dir, ".private.md"), "排除的记录");
    fs.writeFileSync(path.join(root, "不同项目.md"), "排除的记录");
    fs.mkdirSync(path.join(temp, "其他工作区"));
  },
  async ({ root, temp, cli, qa, page, invoke, pass, quit, launch, status }) => {
    const call = (args, input = "") => {
      const result = spawnSync(cli, args, {
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: 14000,
        maxBuffer: 1024 * 1024,
      });
      assert.ifError(result.error);
      const reply = JSON.parse(result.stdout);
      assert.equal(result.status === 0, reply.ok, JSON.stringify(reply));
      return reply;
    };
    const command = (...args) => call(args);
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const enable = async (create = false) => {
      await page.getByLabel("允许访问的目录").selectOption(dir);
      if (create) await page.getByLabel("允许在选定目录新建笔记").check();
      await btn(create ? "授权读取和新建" : "授予只读权限").click();
      await btn("撤销命令行授权").waitFor();
      const info = command("status");
      assert.ok(info.ok, JSON.stringify(info));
      assert.equal(info.data.folder, dir);
      assert.equal(info.data.workspaceId, status.id);
      assert.equal(info.data.allowCreate, create);
      return info.data.session;
    };
    const create = (id, title) =>
      call(["capture", title, "--session", id, "--stdin"], "会议结论\n\n只创建一次。\n");
    await page.locator(".tree-note").first().waitFor();
    assert.equal(command("status").error.code, "NOT_GRANTED");
    await btn("工具").click();
    await page.getByRole("menuitem", { name: "命令行授权" }).click();
    await page.getByLabel("允许访问的目录").waitFor();
    assert(await btn("授予只读权限").isDisabled());
    const read = await enable();
    const items = command("list", "--session", read);
    assert.deepEqual(
      items.data.items.map((n) => n.path),
      ["周会.md"],
    );
    assert.equal(command("search", "湖边", "--session", read).data.items[0].line, 3);
    assert.equal(command("search", "排除的记录", "--session", read).data.items.length, 0);
    assert.equal(command("read", "周会.md", "--session", read).data.content, note);
    assert(!command("read", "../不同项目.md", "--session", read).ok);
    assert(!command("read", ".private.md", "--session", read).ok);
    assert(!create(read, "不能创建").ok);
    assert(!fs.existsSync(path.join(root, dir, "不能创建.md")));
    pass("默认关闭，只读授权可列出、搜索、读取已保存内容，拒绝越界、隐藏文件与写入");
    await btn("撤销命令行授权").click();
    await btn("授予只读权限").waitFor();
    assert(!command("status").ok);
    const write = await enable(true);
    assert.notEqual(read, write);
    assert(!create(read, "过期命令").ok);
    assert(!create(write, "../越界").ok);
    assert.equal(create(write, "周会").error.code, "NOTE_ALREADY_EXISTS");
    assert.equal(fs.readFileSync(path.join(root, dir, "周会.md"), "utf8"), note);
    const created = create(write, "评审纪要");
    assert.equal(created.data.path, "评审纪要.md");
    assert.equal(
      fs.readFileSync(path.join(root, dir, "评审纪要.md"), "utf8"),
      "会议结论\n\n只创建一次。\n",
    );
    assert.equal(
      command("read", "评审纪要.md", "--session", write).data.revision,
      created.data.revision,
    );
    for (const [width, height] of [
      [390, 640],
      [800, 600],
      [1180, 760],
    ]) {
      await page.setViewportSize({ width, height });
      const revoke = btn("撤销命令行授权");
      await revoke.scrollIntoViewIfNeeded();
      const rect = await revoke.boundingBox();
      assert(rect && rect.x >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height);
      assert(
        await page.locator(".agent-access").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await page.screenshot({ path: path.join(qa, "agent-authorization-" + width + ".png") });
    }
    await page.getByRole("link", { name: "返回笔记" }).click();
    await page.locator(".agent-badge").waitFor();
    await page.setViewportSize({ width: 390, height: 640 });
    await page.waitForFunction(
      () => document.querySelector(".statusbar")?.scrollWidth <= innerWidth + 1,
    );
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.locator('.tree-note[title="共享材料/评审纪要.md"]').waitFor();
    pass("授权切换后旧会话被拒，中文标准输入原样落盘，重名不覆盖，主窗口显示授权和新增笔记");
    await invoke("workspace_add_root", { path: path.join(temp, "其他工作区") });
    assert(!command("status").ok);
    await invoke("workspace_switch", { workspaceId: status.id });
    assert(!command("read", "周会.md", "--session", write).ok);
    await page.evaluate(() => {
      location.hash = "#/workspaces?tab=agent";
    });
    await enable();
    await quit();
    assert(!command("status").ok);
    ({ page, invoke } = await launch());
    await page.locator(".tree-note").first().waitFor();
    assert(!command("status").ok);
    assert.equal(await invoke("agent_status"), null);
    pass("切库、退出与重新启动后均不继承授权");
  },
);
