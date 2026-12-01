import { languages } from "@codemirror/language-data";
import {
  codeFenceLanguage,
  codeFenceLanguageAliases,
  isPlainCodeFenceLanguage,
  plainCodeFenceAliases,
} from "./code-fence-languages";
import "./code-fence-language-picker.css";

const tagPattern = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._+#-]{0,63}$/u;
type Choice = { label: string; tag: string; aliases: readonly string[] };
const plain: Choice = {
  label: "无语言",
  tag: "",
  aliases: [...plainCodeFenceAliases, "plain text", "纯文本"],
};
const known = languages
  .flatMap((language) => {
    const names = codeFenceLanguageAliases(language);
    const tag = names.find((name) => tagPattern.test(name) && codeFenceLanguage(name) === language);
    return tag ? [{ label: language.name, tag, aliases: names }] : [];
  })
  .sort((left, right) => left.label.localeCompare(right.label, "en"));

const pickerByDocument = new WeakMap<Document, () => void>();
let nextList = 0;

function choicesFor(text: string, initial = false): Choice[] {
  const query = text.trim().toLowerCase();
  const choices = [plain, ...known];
  const matches = (choice: Choice) => choice.aliases.some((alias) => alias.includes(query));
  const exact = (choice: Choice) => choice.aliases.includes(query);
  const ranked =
    initial || !query
      ? choices
      : [
          ...choices.filter(exact),
          ...choices.filter((choice) => !exact(choice) && matches(choice)),
        ];
  if (tagPattern.test(text) && !choices.some(exact)) {
    ranked.push({ label: `自定义标记 ${text}`, tag: text, aliases: [query] });
  }
  return ranked;
}

export function showCodeFenceLanguagePicker(
  button: HTMLButtonElement,
  scroller: HTMLElement,
  current: string,
  chooseTag: (tag: string) => void,
  restoreFocus: () => void,
  onClose: () => void,
): (restoreFocus?: boolean) => void {
  const page = button.ownerDocument;
  const window = page.defaultView;
  if (!window) return () => {};
  pickerByDocument.get(page)?.();
  const popup = page.createElement("div");
  popup.className = "qn-code-language-picker";
  const input = page.createElement("input");
  input.type = "text";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "代码块语言");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true");
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "搜索语言或输入自定义标记";
  input.value = isPlainCodeFenceLanguage(current) ? "" : current;
  const list = page.createElement("ul");
  list.id = `qn-code-language-list-${++nextList}`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "代码语言选项");
  input.setAttribute("aria-controls", list.id);
  button.setAttribute("aria-controls", list.id);
  button.setAttribute("aria-expanded", "true");
  const empty = page.createElement("div");
  empty.className = "qn-code-language-empty";
  empty.setAttribute("role", "status");
  empty.textContent = "没有匹配的语言。自定义标记不能包含空格。";
  popup.append(input, list, empty);

  let composing = false;
  let open = true;
  let options: Choice[] = [];
  let active = 0;

  function close(focus = false) {
    if (!open) return;
    open = false;
    if (pickerByDocument.get(page) === close) pickerByDocument.delete(page);
    page.removeEventListener("pointerdown", outside, true);
    window?.removeEventListener("scroll", align, true);
    window?.removeEventListener("resize", align);
    button.removeAttribute("aria-controls");
    button.setAttribute("aria-expanded", "false");
    popup.remove();
    onClose();
    if (focus) restoreFocus();
  }

  function outside(event: PointerEvent) {
    if (!popup.contains(event.target as Node) && !button.contains(event.target as Node)) close();
  }

  function align() {
    if (!window || !button.isConnected) return close();
    const edge = button.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    if (bounds.height > 0 && (edge.bottom <= bounds.top || edge.top >= bounds.bottom))
      return close();
    const gap = 6;
    const inset = 8;
    const below = window.innerHeight - edge.bottom - gap - inset;
    const above = edge.top - gap - inset;
    const up = below < 230 && above > below;
    popup.style.maxHeight = `${Math.max(36, Math.min(290, up ? above : below))}px`;
    popup.style.left = `${Math.max(inset, Math.min(edge.left, window.innerWidth - popup.offsetWidth - inset))}px`;
    popup.style.top = `${up ? edge.top - gap : edge.bottom + gap}px`;
    popup.style.transform = up ? "translateY(-100%)" : "";
  }

  function setActive(index: number) {
    active = index;
    for (const [index, option] of Array.from(list.children).entries()) {
      option.setAttribute("aria-selected", String(index === active));
    }
    const selected = list.children[active];
    if (selected) {
      input.setAttribute("aria-activedescendant", selected.id);
      selected.scrollIntoView?.({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }

  function choose(index: number) {
    const option = options[index];
    if (!open || composing || !option) return;
    // An exact alias typed by the user is already a valid language token.
    const typed = input.value.trim();
    const tag =
      option !== plain && tagPattern.test(typed) && option.aliases.includes(typed.toLowerCase())
        ? typed
        : option.tag;
    close();
    chooseTag(tag);
  }

  function render(initial = false) {
    options = choicesFor(input.value.trim(), initial);
    const currentAlias = input.value.toLowerCase();
    const initialIndex =
      initial && currentAlias
        ? options.findIndex((option) => option.aliases.includes(currentAlias))
        : 0;
    list.replaceChildren();
    for (const [index, option] of options.entries()) {
      const item = page.createElement("li");
      item.id = `${list.id}-${index}`;
      item.setAttribute("role", "option");
      item.textContent = option.label;
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", (event) => {
        if (event.button === 0) choose(index);
      });
      list.appendChild(item);
    }
    empty.hidden = options.length > 0;
    setActive(Math.max(0, initialIndex));
    align();
  }

  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    render();
  });
  input.addEventListener("input", () => {
    if (!composing) render();
  });
  input.addEventListener("keydown", (event) => {
    if (!["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) return;
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || composing) return;
    event.preventDefault();
    if (event.key === "Escape") close(true);
    else if (event.key === "Enter") choose(active);
    else if (options.length)
      setActive((active + options.length + (event.key === "ArrowDown" ? 1 : -1)) % options.length);
  });
  input.addEventListener("focusout", () =>
    queueMicrotask(() => {
      if (open && !popup.contains(page.activeElement)) close();
    }),
  );
  page.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", align, true);
  window.addEventListener("resize", align);
  pickerByDocument.set(page, close);
  page.body.appendChild(popup);
  render(true);
  if (open) {
    input.focus({ preventScroll: true });
    input.select();
  }
  return close;
}
