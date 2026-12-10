// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import EditorContextMenu from "@/features/editor/EditorContextMenu.vue";

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function key(target: Element, name: string) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  );
}

function mountMenu() {
  const dismiss = vi.fn();
  const run = vi.fn();
  const readOnly = ref(false);
  app = createApp({
    render: () =>
      h(EditorContextMenu, {
        x: 16,
        y: 30,
        onDismiss: dismiss,
        groups: [
          [
            { id: "copy", label: "复制", run },
            {
              id: "format",
              label: "文字格式",
              children: [
                { id: "italic", label: "斜体", run, disabled: true },
                { id: "bold", label: "加粗", run, shortcut: "Ctrl+B", disabled: readOnly.value },
              ],
            },
          ],
        ],
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const root = document.querySelector<HTMLElement>('[aria-label="文档编辑菜单"]')!;
  const parent = root.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  const child = () => document.getElementById(parent.getAttribute("aria-controls") ?? "");
  return { root, parent, child, dismiss, run, readOnly };
}

it("一级键盘打开分类，跳过禁用项目，收回到原分类后再退出", async () => {
  const { root, parent, child, dismiss, run } = mountMenu();
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("复制"));
  expect(root.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
  expect(child()).toBeNull();
  key(root, "End");
  expect(document.activeElement).toBe(parent);
  key(parent, "ArrowRight");
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("加粗"));
  expect(parent.getAttribute("aria-expanded")).toBe("true");
  expect(child()?.getAttribute("aria-label")).toBe("文字格式");
  key(document.activeElement!, "Home");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("加粗");
  key(document.activeElement!, "Escape");
  await vi.waitFor(() => expect(document.activeElement).toBe(parent));
  expect(child()).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  key(parent, "Escape");
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(true);
});

it("已打开分类在文档进入只读时立即禁用编辑命令", async () => {
  const { parent, child, readOnly, run } = mountMenu();
  parent.click();
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("加粗"));
  readOnly.value = true;
  await nextTick();
  const bold = child()!.querySelector<HTMLButtonElement>('[aria-label="加粗"]')!;
  expect(bold.disabled).toBe(true);
  bold.click();
  expect(run).not.toHaveBeenCalled();
});

it("窄窗口就地展开，可点击返回再选择命令；子菜单内点击不触发外部关闭", async () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(340);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(16, 30, this.classList.contains("submenu") ? 230 : 208, 100);
  });
  const { root, parent, child, dismiss, run } = mountMenu();
  parent.click();
  await vi.waitFor(() => expect(child()?.querySelector(".back")).toBeTruthy());
  expect(root.hasAttribute("inert")).toBe(true);
  const back = child()!.querySelector<HTMLButtonElement>(".back")!;
  back.click();
  await vi.waitFor(() => expect(document.activeElement).toBe(parent));
  expect(root.hasAttribute("inert")).toBe(false);
  parent.click();
  await vi.waitFor(() => expect(child()?.querySelector('button[aria-label="加粗"]')).toBeTruthy());
  const bold = child()!.querySelector<HTMLButtonElement>('[aria-label="加粗"]')!;
  bold.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  bold.click();
  expect(run).toHaveBeenCalledOnce();
  expect(dismiss).not.toHaveBeenCalled();
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(false);
});
