<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import { editorHelpTopics, type EditorHelpTopic } from "./editor-help-topics";
import {
  getEditorFormatShortcut,
  type EditorFormatShortcutAction,
  type EditorFormatShortcuts,
} from "./format-shortcuts";

const props = withDefaults(
  defineProps<{ initialTopic?: EditorHelpTopic; formatShortcuts?: EditorFormatShortcuts }>(),
  {
    initialTopic: "editing",
  },
);
const emit = defineEmits<{ close: [] }>();

const dialog = ref<HTMLDialogElement | null>(null);
const search = ref<HTMLInputElement | null>(null);
const content = ref<HTMLElement | null>(null);
const topic = ref(props.initialTopic);
const query = ref("");
type HelpEntry = {
  paragraph: HTMLParagraphElement;
  text: string;
  searchText: string;
};
const entries = shallowRef(new Map<EditorHelpTopic, HelpEntry[]>());
const shortcut = (action: EditorFormatShortcutAction) =>
  getEditorFormatShortcut(action, props.formatShortcuts);

function normalizeSearch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s*\+\s*/g, "+")
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "")
    .trim();
}

const terms = computed(() => normalizeSearch(query.value).split(/\s+/).filter(Boolean));
const results = computed(() => {
  if (!terms.value.length) return [];
  return editorHelpTopics.flatMap(({ id, title }) => {
    const matches = entries.value
      .get(id)
      ?.filter((entry) => terms.value.every((term) => entry.searchText.includes(term)));
    return matches?.length ? [{ id, title, matches }] : [];
  });
});

function selectTopic(id: EditorHelpTopic): void {
  topic.value = id;
  query.value = "";
  if (content.value) content.value.scrollTop = 0;
}

function updateSearch(): void {
  if (content.value) content.value.scrollTop = 0;
}

function revealSelectedCategory() {
  dialog.value
    ?.querySelector<HTMLElement>('nav [aria-pressed="true"]')
    ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

async function openResult(id: EditorHelpTopic, entry: HelpEntry) {
  selectTopic(id);
  await nextTick();
  revealSelectedCategory();
  const { paragraph } = entry;
  const group = paragraph.closest("details");
  if (group) group.open = true;
  paragraph.tabIndex = -1;
  paragraph.focus({ preventScroll: true });
  if (content.value) {
    content.value.scrollTop +=
      paragraph.getBoundingClientRect().top - content.value.getBoundingClientRect().top - 16;
  }
}

function onEscape(event: KeyboardEvent): void {
  if (event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  emit("close");
}

function indexArticles() {
  const indexed = new Map<EditorHelpTopic, HelpEntry[]>();
  for (const { id, title } of editorHelpTopics) {
    const article = content.value?.querySelector(`[data-help-instructions="${id}"]`);
    if (!article) continue;
    indexed.set(
      id,
      Array.from(article.querySelectorAll("p"), (paragraph) => {
        const text = paragraph.textContent.trim();
        const section = paragraph.closest("details")?.querySelector("summary")?.textContent ?? "";
        return { paragraph, text, searchText: normalizeSearch(`${title} ${section} ${text}`) };
      }),
    );
  }
  entries.value = indexed;
}

watch(() => props.formatShortcuts, indexArticles, { deep: true, flush: "post" });
onMounted(() => {
  indexArticles();
  dialog.value?.showModal();
  revealSelectedCategory();
  search.value?.focus();
});
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="editor-help"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-help-title"
      @cancel.prevent="emit('close')"
      @keydown.esc="onEscape"
    >
      <div class="editor-help-layout">
        <header>
          <h2 id="editor-help-title">编辑使用说明</h2>
          <button type="button" class="icon-btn" aria-label="关闭使用说明" @click="emit('close')">
            ×
          </button>
        </header>
        <div class="editor-help-search">
          <input
            ref="search"
            v-model="query"
            type="search"
            aria-label="搜索使用说明"
            placeholder="搜索操作或快捷键"
            @input="updateSearch"
          />
        </div>
        <div class="editor-help-body">
          <nav aria-label="帮助分类">
            <button
              v-for="item in editorHelpTopics"
              :key="item.id"
              type="button"
              :aria-pressed="terms.length === 0 && item.id === topic"
              @click="selectTopic(item.id)"
            >
              {{ item.title }}
            </button>
          </nav>
          <section ref="content" class="editor-help-content" aria-label="使用说明内容" tabindex="0">
            <p v-if="terms.length" class="editor-help-status" role="status">
              {{
                results.length
                  ? `在 ${results.length} 个相关分类中找到以下操作`
                  : "没有找到相关操作，试试其他关键词或快捷键。"
              }}
            </p>
            <article
              v-for="result in results"
              :key="`result-${result.id}`"
              :data-help-topic="result.id"
            >
              <h3>{{ result.title }}</h3>
              <ul class="editor-help-results">
                <li v-for="entry in result.matches" :key="entry.text">
                  <button
                    class="editor-help-result"
                    type="button"
                    @click="openResult(result.id, entry)"
                  >
                    {{ entry.text }}
                  </button>
                </li>
              </ul>
            </article>
            <article
              v-for="item in editorHelpTopics"
              v-show="!terms.length && item.id === topic"
              :key="item.id"
              :data-help-topic="item.id"
              :data-help-instructions="item.id"
            >
              <h3>{{ item.title }}</h3>
              <template v-if="item.id === 'table'">
                <details open>
                  <summary>创建表格与换行</summary>
                  <p>
                    创建表格时，把光标放在正文，点「插入 → 插入表格」，也可用右键菜单或按
                    <kbd>{{ shortcut("table") }}</kbd>。
                    在尺寸网格选择列数和数据行数，或直接输入数字。光标在单元格时，工具栏按钮和
                    <kbd>{{ shortcut("table") }}</kbd> 都会调整当前表格。 在空白段落输入
                    <code>| 列一 | 列二 |</code> 后按 <kbd>Enter</kbd>，也能生成表格。 表格里按
                    <kbd>Tab</kbd> 移到下一格，末格按下时新增一行。<kbd>Ctrl+Enter</kbd>
                    在当前行下方插入一行。 右键可调整尺寸或插入、删除行列。
                  </p>
                  <p>
                    在当前单元格内按 <kbd>Shift+Enter</kbd> 换行，也可以粘贴多行文字。 源码会用
                    <code>&lt;br&gt;</code> 保留格内换行。
                  </p>
                  <p>
                    在表格中按
                    <kbd>Ctrl+Shift+Enter</kbd>
                    可从表格后继续写正文。也可右键选择「在表格前插入段落」或「在表格后插入段落」。
                  </p>
                </details>
                <details>
                  <summary>粘贴表格与填充数据</summary>
                  <p>
                    从 Excel 或网页复制矩形数据后，在正文空行按
                    <kbd>Ctrl+V</kbd> 可直接建表，第一行用作表头。
                    网页表格的合并单元格会展开，内容留在左上角的一格。
                    只有一行的制表符数据可右键选「粘贴为表格」。<kbd>Ctrl+Shift+V</kbd>
                    可作为普通文字插入。
                  </p>
                  <p>
                    用富文本粘贴建表时，新表格会保留一致的列对齐。粘贴到已有单元格时使用目标表格的列对齐。
                  </p>
                  <p>
                    从 Excel 或网页复制多格后，点击表格中要开始填入的单元格，再按
                    <kbd>Ctrl+V</kbd>。需要时会扩展行列， 整次粘贴可用
                    <kbd>Ctrl+Z</kbd> 撤销。若要粘在当前一格，使用 <kbd>Ctrl+Shift+V</kbd>。
                  </p>
                  <p>
                    把复制出的 Markdown 表格粘到现有表格时，用
                    <kbd>Ctrl+V</kbd> 从当前单元格填入，表头也作为首行粘贴。用
                    <kbd>Ctrl+Shift+V</kbd> 可将文字和换行都粘在一格。
                  </p>
                  <p>
                    选中多格后粘贴单个值，可一次填满这块区域，支持跨页。用
                    <kbd>Ctrl+Z</kbd> 撤销填充。
                  </p>
                </details>
                <details>
                  <summary>选中和复制单元格</summary>
                  <p>
                    先点起始单元格，必要时翻页，再按住 <kbd>Shift</kbd> 点另一角可选中矩形区域。
                    <kbd>Alt+Shift+方向键</kbd> 也可扩展选区，跨页时会自动翻页。用
                    <kbd>Ctrl+C</kbd> 复制多格，用
                    <kbd>Delete</kbd> 清空矩形选区。也可以右键打开这些操作。
                  </p>
                  <p>
                    复制表格的 Markdown 时，按
                    <kbd>Ctrl+Shift+C</kbd> 复制选中部分。只在一个单元格里时，复制选中文字或整格。
                    选中整行或多格时，复制带表头和对齐的 Markdown 表格。右键「复制整张表格为
                    Markdown」包含所有页。
                  </p>
                </details>
                <details>
                  <summary>插入、移动和删除行列</summary>
                  <p>
                    鼠标移到行左侧或列表头，点 <code>+</code> 在前面插入。只有表头时，点左上角的
                    <code>+</code>
                    增加第一条数据行。右键也能选择插入方向。点击点状把手可选中行或列，拖动可移动。
                  </p>
                  <p>
                    在数据单元格里按 <kbd>Alt+↑</kbd> 或 <kbd>Alt+↓</kbd> 可上移或下移当前行。
                    也可拖动把手或右键重排行列。表头固定在顶部。
                  </p>
                  <p>
                    右键「选择当前行」或「选择当前列」，再用 <kbd>Ctrl+C</kbd> 复制。在其他单元格按
                    <kbd>Ctrl+V</kbd>
                    会插入整行或整列。先选中同类整行或整列时会替换它。表头不能被整行覆盖，整列会保留列名和对齐。用
                    <kbd>Ctrl+Z</kbd> 撤销。
                  </p>
                  <p>
                    选中整行或整列后按 <kbd>Ctrl+X</kbd> 或右键「剪切」，再用
                    <kbd>Ctrl+V</kbd> 移到新位置。剪贴板写入失败时会保留原行列。
                  </p>
                  <p>
                    选中整行或整列后按 <kbd>Delete</kbd> 删除，用
                    <kbd>Ctrl+Z</kbd> 恢复。表头和唯一的一列受保护。
                  </p>
                </details>
                <details>
                  <summary>查找内容与插入链接</summary>
                  <p>
                    使用表格查找时，在单元格内选中文字，按 <kbd>Ctrl+F</kbd> 查找或按
                    <kbd>Ctrl+H</kbd> 替换，查找框会填入所选内容。按 <kbd>Ctrl+Home</kbd> 或
                    <kbd>Ctrl+End</kbd> 可从表格跳到文档开头或结尾。
                  </p>
                  <p>
                    主窗口的单元格内按
                    <kbd>{{
                      shortcut("link")
                    }}</kbd>，或右键选「插入或编辑链接」，可以选择笔记、章节或填写地址。 按
                    <kbd>Esc</kbd> 回到单元格的原选区。
                  </p>
                </details>
                <details>
                  <summary>整理表格源码</summary>
                  <p>
                    右键选择「整理表格源码」可对齐 Markdown
                    的列分隔符。包含其他分页，保留单元格文字和列对齐。用 <kbd>Ctrl+Z</kbd> 撤销。
                  </p>
                </details>
              </template>
              <template v-else-if="item.id === 'links'">
                <details open>
                  <summary>插入和打开链接</summary>
                  <p>
                    在主窗口的行内正文或表格单元格放置光标或选中文字，再点「插入 →
                    插入链接」。也可按
                    <kbd>{{ shortcut("link") }}</kbd> 或用右键菜单。可以从当前工作区选择笔记和章节，
                    也可以手工输入地址。按住
                    <kbd>Ctrl</kbd> 点击链接，或右键选择「打开链接」即可跳转。 右键标题仍可复制
                    <code>#标题</code> 地址。 选择「插入文档目录」 或单独写一行
                    <code>[TOC]</code>，可生成可点击的标题目录。
                  </p>
                  <p>
                    在行内正文或表格中把鼠标停在链接上，可预览地址，并点「打开链接」或「复制链接地址」。
                  </p>
                  <p>
                    多处引用同一个链接地址时，可右键选择「跳到链接定义」。例如
                    <code>[说明][指南]</code> 会定位到 <code>[指南]: 地址</code>，并选中地址。按
                    <kbd>Alt+←</kbd> 返回原处。
                  </p>
                </details>
                <details>
                  <summary>链接到其他笔记</summary>
                  <p>
                    手工填写相对链接时可省略扩展名，例如
                    <code>../资料/手册#检查</code>。同时存在同名的 <code>.md</code> 和
                    <code>.markdown</code> 笔记时，需要写明扩展名。
                    <code>#检查点</code> 也可以跳到文中的 HTML 具名锚点。
                  </p>
                  <p>
                    相对笔记链接的目标尚未创建时，可核对路径并选择「创建并打开」。
                    省略扩展名时会创建
                    <code>.md</code>。目标文件夹须已存在于当前工作区。
                  </p>
                  <p>
                    工作区笔记可以用相对路径链接到工作区外已存在的 Markdown。
                    打开时先核对目标路径。目标属于其他工作区时会切换工作区，其他文件在独立窗口打开。
                  </p>
                  <p>
                    在同一工作区的笔记之间用 <kbd>Ctrl+C</kbd>、<kbd>Ctrl+V</kbd>
                    复制行内正文或表格。 相对链接和图片会按粘贴位置调整，继续指向原来的文件。
                  </p>
                  <p>
                    外部 Markdown 的正文或表格也可点「插入 → 插入链接」或按
                    <kbd>{{ shortcut("link") }}</kbd>。
                    选「本文章节」链接到当前文档，或用「输入链接」填写网址和相对 Markdown 路径。
                    按住 <kbd>Ctrl</kbd> 点击相对链接可打开目标，地址带
                    <code>#标题</code> 时会跳到该章节。
                  </p>
                </details>
                <details>
                  <summary>链接到附件</summary>
                  <p>
                    工作区里的 PDF、文档、图片和音视频可用相对路径链接。
                    在链接选择器中点「选择附件…」可自动填写路径。<kbd>Ctrl</kbd>
                    点击或右键「打开链接」，会交给系统默认应用打开。
                  </p>
                  <p>
                    外部 Markdown 也可用「选择附件…」引用文档同目录及子目录中的文件。
                    所选文件保留原位置，链接写入相对路径。例如
                    <code>[报告](assets/报告.pdf)</code>。
                  </p>
                </details>
                <details>
                  <summary>跳转、返回和前进</summary>
                  <p>
                    把光标放在正文或表格单元格的链接内，或在同一个链接中选中文字，按
                    <kbd>Alt+Enter</kbd> 跳转。返回时会恢复原位置和选区。
                  </p>
                  <p>
                    跳转后用 <kbd>Alt+←</kbd> 返回、<kbd>Alt+→</kbd>
                    前进。从表格链接返回时，会回到原来的表格页和链接。
                  </p>
                  <p>
                    在主窗口跳到另一篇笔记或章节后，可用工具栏左右箭头或 <kbd>Alt+←</kbd> /
                    <kbd>Alt+→</kbd> 返回或前往。
                  </p>
                  <p>
                    外部 Markdown 中点击本文章节链接、文档目录或大纲后，也可用工具栏左右箭头或
                    <kbd>Alt+←</kbd> / <kbd>Alt+→</kbd> 返回或前往本篇的阅读位置。
                    从外部文档打开另一篇文档或工作区笔记后，也可用同样的操作返回原窗口并前进。
                  </p>
                </details>
                <details>
                  <summary>使用目录与大纲定位章节</summary>
                  <p>
                    在「设置 →
                    编辑器」开启「显示标题层级编号」，行内标题、大纲和文档目录会同步显示编号。
                    编号按实际标题层级排列，复制标题链接仍使用原来的锚点。
                  </p>
                  <p>
                    侧栏「大纲」会高亮当前章节，也可以按标题筛选。同名结果显示上级章节。树形大纲可逐级折叠，
                    点「定位当前标题」可展开它的上级。
                  </p>
                  <p>
                    主窗口和外部文档都可以点「视图 → 文档大纲」或按
                    <kbd>Ctrl+Shift+1</kbd> 浏览标题。
                  </p>
                  <p>
                    在主窗口按 <kbd>Ctrl+P</kbd>，选「当前文档标题」或输入
                    <code>@</code> 加关键词，可跳到当前笔记的章节。
                  </p>
                  <p>
                    独立窗口按 <kbd>Ctrl+P</kbd> 或点「视图 → 定位标题」可直接查找本篇章节。按
                    <kbd>Enter</kbd> 跳转，按 <kbd>Esc</kbd> 回到原编辑位置。
                  </p>
                </details>
                <details>
                  <summary>对照阅读两篇笔记</summary>
                  <p>
                    点击「视图 → 对照阅读」或按 <kbd>Ctrl+Alt+\</kbd> 查看旁边的只读参考。
                    可以在参考区独立滚动、点击章节链接。工作区中可选另一篇笔记，与当前编辑内容对照。
                  </p>
                </details>
              </template>
              <template v-else-if="item.id === 'images'">
                <p>
                  在 <code>![说明][图示]</code> 中填写图片引用，并用
                  <code>[图示]: assets/图示.png</code>
                  定义路径，可以在多处显示同一张图片。调整一处的大小会保留其他引用。
                </p>
                <p>
                  在外部 Markdown 窗口点「插入 → 插入图片」或按 <kbd>Ctrl+Shift+I</kbd>。
                  文档所在目录及子目录内的图片直接引用，其他目录的图片复制到文档旁的
                  <code>assets/images</code>。
                </p>
                <p>
                  将图片文件拖到外部文档正文，或在正文按 <kbd>Ctrl+V</kbd> 粘贴剪贴板图片。
                  也可以点「插入 → 粘贴图片」。剪贴板图片保存到文档旁的 <code>assets/images</code>。
                </p>
                <p>
                  在主笔记正文按
                  <kbd>Ctrl+Shift+I</kbd>，或选「插入 → 插入图片」，可选择一张或多张本地图片。
                  图片会复制到工作区，笔记使用相对路径。
                </p>
                <p>
                  在本地图片上右键选「调整图片大小」，也可以用图片右上角的按钮。输入宽度后会等比缩放，
                  可用
                  <kbd>Ctrl+Z</kbd> 撤销或选择「恢复原尺寸」。
                </p>
                <p>
                  工作区图片的「编辑图片信息」可修改替代文字、标题和相对于当前笔记的路径。改动图片路径时，应用前会检查文件能否读取。
                </p>
                <p>
                  「查看大图」可用滚轮缩放，按 <kbd>←</kbd> / <kbd>→</kbd> 翻图，按
                  <kbd>Esc</kbd> 返回编辑。
                </p>
              </template>
              <template v-else-if="item.id === 'editing'">
                <details open>
                  <summary>编辑模式与常用快捷键</summary>
                  <p>
                    行内模式直接编辑，切换「源码」可查看 Markdown。右键可复制为 Markdown。
                    「粘贴纯文本」会把 <code>**示例**</code> 等符号作为普通字符显示。
                    <kbd>Ctrl+F</kbd> 查找正文，<kbd>Ctrl+H</kbd> 替换，<kbd>Ctrl+Shift+1</kbd>
                    打开大纲， <kbd>F1</kbd> 打开此说明。<kbd>Ctrl+Shift+P</kbd>
                    打开编辑命令面板。也可以在编辑栏「…」中找到编辑命令和帮助。
                  </p>
                  <p>
                    「设置 → 编辑器 →
                    格式快捷键」可改加粗、斜体、下划线、删除线、行内代码、清除格式、链接和表格的键位。右键菜单和本页说明显示当前键位。
                  </p>
                </details>
                <details>
                  <summary>插入片段与复制格式</summary>
                  <p>
                    在行内模式的新空白段落输入
                    <code>/</code>，就能按关键字找到表格、图片、链接或代码块。试试
                    <code>/表格</code> 或 <code>/h2</code>。用方向键和 <kbd>Enter</kbd> 选择，<kbd
                      >Esc</kbd
                    >
                    保留输入并关闭菜单。
                  </p>
                  <p>
                    正文右键选「插入片段」，可预览并插入待办、行动项、问题记录或本地 Markdown 片段。
                    行内空白段也可输入 <code>/行动项</code> 直接插入。用 <kbd>Tab</kbd> 和
                    <kbd>Shift+Tab</kbd> 在占位项之间切换，<kbd>Esc</kbd> 结束填写。
                  </p>
                  <p>
                    行内模式选中文字后，右键或从编辑命令面板选「复制为 HTML
                    代码」，可把标签作为纯文本粘贴到 HTML 编辑器。表格还可复制所选单元格或整张表格的
                    HTML 代码。
                  </p>
                </details>
                <details>
                  <summary>查找、选词与字数统计</summary>
                  <p>
                    在行内模式按 <kbd>Ctrl+F</kbd>，打开「选项 →
                    可见文字」，可跨过加粗和斜体查找整句。
                    「全部替换」遇到跨格式或受保护内容会提示并保留原文。
                  </p>
                  <p>
                    在命令面板输入 <code>:12</code> 跳到 Markdown 第 12 行，或输入
                    <code>:12:5</code> 定位到第 5 列。输入时可预览，按 Enter 跳转，按 Esc
                    回到原位置。
                  </p>
                  <p>
                    <kbd>Ctrl+D</kbd> 选择光标处的词，<kbd>Ctrl+Shift+D</kbd> 删除词或已选文字。
                    <kbd>Ctrl+J</kbd> 滚回选区。
                  </p>
                  <p>
                    底栏的「写作统计」显示当前笔记或选区的字词数。点击数字可查看全文和选区明细，选择底栏显示的项目。
                  </p>
                </details>
                <details>
                  <summary>文字样式与标题</summary>
                  <p>
                    行内模式可从右键或编辑命令面板选择「添加中英文空格」和「转换中文直角引号」。
                    在「设置 → 编辑器 →
                    中文输入」也可分别开启这两项自动操作，处理正文中新输入的内容。
                    选中文字时只处理选区内的正文，光标单独放在正文时处理当前段落。每次操作可一次撤销。
                  </p>
                  <p>
                    在「设置 → 编辑器」可分别开启括号和引号配对、Markdown
                    标记配对。开启后选中正文再输入符号， 可以直接包裹选区。行内模式下用
                    <kbd>=</kbd> 高亮、<kbd>~</kbd> 加删除线。
                  </p>
                  <p>
                    在正文或表格里选中文字，右键可切换高亮、上标、下标和下划线。下划线也可用
                    <kbd>{{ shortcut("underline") }}</kbd>。右键选择「清除格式」或按
                    <kbd>{{ shortcut("clearFormat") }}</kbd> 可去掉文字的行内样式。
                  </p>
                  <p>
                    在行内正文按 <kbd>Ctrl+E</kbd> 选择光标所在的样式，再按可以扩大到外层样式。
                    在表格中该键选择整格，右键的「选择样式范围」仍可选择格内的样式。
                    <kbd>Ctrl+Alt+Shift+E</kbd> 删除所在样式的文字和标记。
                  </p>
                  <p>
                    在正文或标题按 <kbd>Ctrl+1</kbd> 至 <kbd>Ctrl+6</kbd> 可直接设置标题级别，
                    <kbd>Ctrl+0</kbd> 恢复正文。也可用 <kbd>Ctrl+=</kbd> 或
                    <kbd>Ctrl+-</kbd> 逐级调整。
                    用等号或短横线标记的单行标题也能转换。选中多行时，代码围栏和 YAML
                    文档头保留原文。
                  </p>
                </details>
                <details>
                  <summary>编号与任务列表</summary>
                  <p>
                    输入 <code>1、事项</code> 后按 <kbd>Enter</kbd>，会接着生成
                    <code>2、</code>、<code>3、</code>。在空编号项再次按
                    <kbd>Enter</kbd> 结束编号。<kbd>Shift+Enter</kbd> 只换行。行内和源码模式都支持。
                  </p>
                  <p>
                    在普通段落或列表项按
                    <kbd>Ctrl+Shift+X</kbd>，也可从右键菜单或命令面板选「任务列表」。
                    选中多行可一次转换。全选中的行均为任务时，再执行可移除复选框并保留列表。
                  </p>
                  <p>
                    右键或在命令面板选择「切换任务完成状态」。选区有未完成任务时，会勾选这些任务；
                    全部已完成时，会取消勾选。每次操作可一次撤销。
                  </p>
                  <p>
                    在行内模式用 <kbd>Ctrl+C</kbd> 复制任务列表，再用 <kbd>Ctrl+V</kbd> 粘贴，
                    完成状态和嵌套会保留，粘贴后仍可勾选。用 <kbd>Ctrl+Shift+V</kbd> 粘贴纯文本。
                  </p>
                </details>
                <details>
                  <summary>插入、移动和删除段落</summary>
                  <p>
                    在列表、引用或代码块中按
                    <kbd>Ctrl+Shift+Enter</kbd>，可在整个内容块后继续写正文。
                    右键菜单和命令面板也可选择「在前方插入段落」或「在后方插入段落」。
                  </p>
                  <p>
                    在行内正文把鼠标停在段落或列表项上，拖动左侧把手可跨过多个同级内容块。列表项及其子项会一起移动。
                    看到插入线后松开鼠标，或按 <kbd>Esc</kbd> 取消。
                  </p>
                  <p>
                    行内模式按 <kbd>Alt+↑</kbd> 或
                    <kbd>Alt+↓</kbd> 可移动完整段落、代码块或当前列表项。
                    也可右键选「上移当前内容」或「下移当前内容」。<kbd>Ctrl+Z</kbd> 撤销移动。
                  </p>
                  <p>
                    行内模式按
                    <kbd>Ctrl+Alt+P</kbd>
                    可选中完整段落、当前列表项及子项、代码块或整张表格。
                    <kbd>Ctrl+Alt+Shift+P</kbd> 删除内容块。用
                    <kbd>Ctrl+Alt+Shift+L</kbd>
                    可删除普通正文中的当前句子、代码或源码中的当前行、表格中的当前数据行。
                    这些操作也可从右键和编辑命令面板找到，删除后可按 <kbd>Ctrl+Z</kbd> 恢复。
                  </p>
                </details>
              </template>
              <template v-else-if="item.id === 'tabs'">
                <p>
                  <kbd>Ctrl+N</kbd> 新建笔记时可选择模板、预览内容并指定保存位置。
                  点「打开模板文件夹」可以添加自己的 Markdown 模板。默认位置跟随当前笔记。
                  要在指定目录创建，可在左侧文件树中右键该文件夹。按
                  <kbd>F2</kbd> 重命名选中的笔记或目录。
                </p>
                <p>
                  拖动标签可调整顺序，中键单击关闭。右键可固定标签、关闭右侧未固定标签、定位文件或对照阅读。
                  固定标签只影响标签栏。置顶笔记影响笔记列表。
                </p>
                <p>
                  如需重启后恢复，在「设置 → 外观 → 启动时打开」选择上次的笔记或标签。
                  每个工作区单独设置。仅保存本机相对路径和视图信息，最多恢复 48 个标签。
                </p>
                <p>
                  在主窗口按 <kbd>Ctrl+P</kbd> 可切换文件、正文和截图搜索。输入 <code>@标题</code>、
                  <code>&gt;同步</code> 或 <code>:12:5</code> 可定位标题、查找命令或跳到第 12 行第 5
                  列。 没有打开笔记时也可以用 <kbd>Ctrl+Shift+P</kbd> 搜索全局命令。
                </p>
                <p>
                  在「文件夹 → … →
                  附件管理」查找文件和引用它的笔记。疑似未引用的图片仍有可能用于历史版本或外部文档，请核对后再回收。
                </p>
                <p>
                  <kbd>Ctrl+Tab</kbd> 切换笔记，<kbd>Ctrl+Shift+T</kbd> 重开最近关闭的笔记。
                  在本次运行期间，每篇笔记会记住编辑模式、阅读位置和撤销／重做历史。
                  <kbd>Ctrl+Shift+S</kbd> 将当前编辑内容另存为一篇笔记。
                </p>
                <p>
                  点顶栏「笔记列表」可单独收起或展开中间栏，重启后保留选择。
                  <kbd>Ctrl+Shift+2</kbd> 显示并聚焦笔记列表，<kbd>Ctrl+Shift+3</kbd>
                  展开文件夹树并聚焦当前目录。
                </p>
                <p>
                  <kbd>Ctrl+Shift+F</kbd> 跨笔记搜索。点击结果或按
                  <kbd>Enter</kbd> 打开首项，并选中正文里第一处匹配。仅匹配文件名时打开笔记。
                </p>
                <p>
                  工作区搜索框下方可组合使用「区分大小写」「整词匹配」和「正则表达式」。例如开启正则后，输入
                  <code>任务-\d+</code> 可查找带数字编号的任务。
                </p>
              </template>
              <template v-else-if="item.id === 'code'">
                <p>
                  在独立行输入 <code>```python</code> 后按 Enter，QuickNote 会补齐结束围栏。也可按
                  <kbd>Ctrl+Shift+K</kbd>
                  插入代码块。点击块顶的语言按钮，用名称或别名搜索，例如 <code>py</code>。<kbd
                    >Enter</kbd
                  >
                  确认，<kbd>Esc</kbd> 取消。
                </p>
                <p>
                  光标在行内代码块的正文时，按 <kbd>Ctrl+A</kbd> 选中块内代码，再按一次选中整篇。用
                  <kbd>Ctrl+C</kbd> 或 <kbd>Ctrl+X</kbd> 获取代码正文。
                </p>
                <p>
                  右键菜单或 <kbd>Ctrl+Shift+P</kbd> 命令面板可「复制代码」，剪贴板只包含块内代码。
                  JavaScript、TypeScript、JSON 和 CSS
                  支持「自动缩进所选代码」和「自动缩进整块代码」。
                </p>
                <p>
                  在「设置 → 编辑器」可显示行内代码块的行号，或关闭长行自动换行后横向滚动编辑区。
                  行号按块从 1 开始，显示设置只影响编辑视图。
                </p>
              </template>
              <template v-else-if="item.id === 'formulas'">
                <p>
                  在正文右键选择公式或 Mermaid 插入命令，或按
                  <kbd>Ctrl+Shift+M</kbd> 插入公式块。也可以输入 <code>$x^2$</code>、用两行
                  <code>$$</code> 围住公式，或使用 <code>mermaid</code> 代码围栏。
                  行内公式点一下可直接编辑。公式块和图表点「编辑源码」，移开光标后更新预览。
                </p>
              </template>
              <template v-else-if="item.id === 'structure'">
                <p>
                  右键选择「插入脚注」可同时创建正文编号和文末定义，点编号可跳到脚注。用「编辑 YAML
                  文档头」管理文档开头的属性。
                </p>
                <p>
                  行内右键可插入提示块、转换普通引用或更改已有提示块的类型。也可在命令面板搜索「提示块」，
                  或在空白段落输入 <code>/提示块</code> 插入。选择备注、技巧、重要、警告或谨慎，
                  可用 <kbd>Ctrl+Z</kbd> 撤销。
                </p>
                <p>
                  复制带脚注的行内正文时，会带上引用所需的脚注定义。粘贴到另一篇笔记时，定义放在文末，重名脚注使用新名称。
                  <kbd>Ctrl+Z</kbd> 可一起撤销正文和脚注。
                </p>
              </template>
              <template v-else-if="item.id === 'writing'">
                <p>
                  工作区外的文档默认只读。点「行内」或「源码」切换到编辑，点「阅读」返回只读模式。
                  阅读时单击链接即可跳转。展开「视图 →
                  正文宽度」可切换铺满、标准、紧凑或自定义宽度。
                </p>
                <p>
                  按 <kbd>F7</kbd> 进入沉浸模式，按 <kbd>Esc</kbd> 或将鼠标移到顶部中间退出。
                  拖动导航栏或笔记列表的分隔线调整宽度，双击分隔线恢复默认宽度。
                </p>
                <p>
                  在主窗口点「视图 → 专注模式」或按 <kbd>F8</kbd> 淡化其他行。点「视图 →
                  打字机模式」或按
                  <kbd>F9</kbd>
                  可在编辑时让输入位置保持在视区中间。两种模式可以同时使用。
                </p>
                <p>
                  <kbd>Ctrl+Shift+=</kbd> 放大主窗口，<kbd>Ctrl+Shift+-</kbd> 缩小，
                  <kbd>Ctrl+Shift+0</kbd> 恢复 100%。
                </p>
              </template>
              <template v-else-if="item.id === 'export'">
                <p>
                  在主窗口的「文档」或外部文档的「…」菜单中选择「打印」，也可以按
                  <kbd>Alt+Shift+P</kbd>
                  可为当前笔记设置纸张、边距、分页及页眉页脚，再打开打印预览选择打印机。
                </p>
                <p>
                  工作区笔记和外部 Markdown 窗口的「导出」支持 HTML、PDF 和可编辑的 Word 文档。Word
                  导出保留原生标题、表格和可读取的本地图片。 需要连同源文件交接时，可预览 Markdown
                  便携包，核对附件后保存 ZIP。
                </p>
                <p>
                  按
                  <kbd>Ctrl+Shift+E</kbd>
                  沿用当前笔记上次成功导出的设置，使用最新正文并重新选择保存位置。首次使用时会打开导出选项。
                </p>
                <p>
                  「包含标题层级编号」默认沿用编辑器设置，可为本次 HTML、PDF 或 Word 导出单独调整。
                  正文标题和目录使用同一组编号，链接仍跳到原章节。
                </p>
                <p>
                  PDF 导出可勾选「生成 PDF 书签」，在阅读器侧栏按标题层级浏览并跳转。
                  书签标题随本次导出的编号设置显示。
                </p>
                <p>
                  从右键菜单或编辑命令面板选「插入分页符」，可在导出 PDF 时从该位置另起一页。PDF
                  导出也可选择在一级标题之间自动分页。
                </p>
                <p>
                  在导出窗口展开「页眉与页脚」，可以添加自定义文字、笔记标题和「当前页 / 总页数」。
                </p>
              </template>
            </article>
          </section>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.editor-help {
  box-sizing: border-box;
  width: min(900px, calc(100vw - 24px));
  height: min(680px, calc(100dvh - 24px));
  max-width: none;
  max-height: none;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
}

.editor-help::backdrop {
  background: rgb(15 23 42 / 38%);
}

.editor-help-layout {
  display: grid;
  height: 100%;
  grid-template-rows: auto auto minmax(0, 1fr);
}

.editor-help header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
}

.editor-help h2 {
  margin: 0;
  font-size: 16px;
}

.editor-help-search {
  padding: 0 18px 12px;
  border-bottom: 1px solid var(--color-border);
}

.editor-help-search input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.editor-help-body {
  display: grid;
  min-height: 0;
  grid-template-columns: 174px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
}

.editor-help nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 10px;
  border-right: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.editor-help nav button {
  min-height: 32px;
  flex: 0 0 auto;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  text-align: left;
}

.editor-help nav button:hover {
  background: var(--color-surface);
}

.editor-help nav button[aria-pressed="true"] {
  border-color: var(--color-border);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.editor-help-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 18px 22px;
  overflow-wrap: anywhere;
}

.editor-help article {
  flex: 0 0 auto;
}

.editor-help h3 {
  margin: 0 0 10px;
  font-size: 16px;
}

.editor-help p,
.editor-help-result {
  margin: 0 0 10px;
  color: var(--color-text);
  font-size: 14px;
  line-height: 1.7;
}

.editor-help details {
  border-bottom: 1px solid var(--color-border);
}

.editor-help summary {
  padding: 10px 2px;
  cursor: pointer;
  color: var(--color-text);
  font-size: 14px;
  font-weight: 600;
}

.editor-help summary::marker {
  color: var(--color-text-muted);
}

.editor-help details p {
  margin-inline-start: 16px;
}

.editor-help-results {
  margin: 0;
  padding: 0;
  list-style: none;
}

.editor-help-result {
  width: 100%;
  margin: 0;
  padding: 8px 4px;
  border: 0;
  border-bottom: 1px solid var(--color-border);
  background: transparent;
  text-align: start;
  cursor: pointer;
}

.editor-help-result:hover,
.editor-help summary:hover {
  background: var(--color-surface-muted);
}

.editor-help :is(summary, button, p[tabindex]):focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

.editor-help-status {
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.editor-help :is(kbd, code) {
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: 0.92em;
}

@media (max-width: 560px) {
  .editor-help-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }

  .editor-help nav {
    flex-direction: row;
    padding: 8px 10px;
    border-right: 0;
    border-bottom: 1px solid var(--color-border);
  }

  .editor-help-content {
    padding: 12px;
  }
}
</style>
