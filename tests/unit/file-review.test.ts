import { createApp, nextTick, type App } from "vue";
import { afterEach, it, expect } from "vitest";
import FileReview from "@/components/ui/FileReview.vue";
let app: App;
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});
function button(text: string) {
  return [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
}
it("pages large inventories and resets the page on filtering", async () => {
  const paths = Array.from({ length: 181 }, (_, i) => i + ".csv");
  app = createApp(FileReview, { paths, label: "其他文件", expanded: true });
  app.mount(document.body.appendChild(document.createElement("div")));
  expect(document.querySelectorAll("li")).toHaveLength(60);
  button("下一页")!.click();
  await nextTick();
  expect(document.querySelector("li")?.textContent).toBe("60.csv");
  const field = document.querySelector("input")!;
  field.value = "180.CSV";
  field.dispatchEvent(new Event("input"));
  await nextTick();
  expect(document.querySelector("li")?.textContent).toBe("180.csv");
  expect(button("上一页")?.disabled).toBe(true);
});
