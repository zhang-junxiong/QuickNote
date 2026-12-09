<script setup lang="ts">
import PortableNoteExport from "./PortableNoteExport.vue";
import { computed, onMounted, ref } from "vue";
import { documentHeadings } from "@/features/notes/document-outline";
import { normalizeApiError } from "@/services/ipc";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import {
  defaultPdfExportOptions,
  exportNote,
  printNote,
  type DocumentExportFormat,
  type ExportNoteSnapshot,
  type PdfExportOptions,
} from "./export-note";
import {
  getLastExportSettings,
  rememberExportSettings,
  type DocumentExportPreset,
} from "./export-settings-history";
import { PDF_RUNNING_TEXT_MAX_LENGTH } from "./pdf-running-text";

const props = withDefaults(
  defineProps<{ note: ExportNoteSnapshot; locked: boolean; repeat?: boolean; print?: boolean }>(),
  { repeat: false, print: false },
);
const emit = defineEmits<{ close: [printOpened?: boolean] }>();
const toast = useToastStore();
const includeHeadingNumbers = ref(useAppStore().editorHeadingNumbering === true);
const dialog = ref<HTMLDialogElement | null>(null);
const working = ref<DocumentExportFormat | "print" | null>(null);
const error = ref("");
const portableBusy = ref(false);
const previousSettings = computed(() => getLastExportSettings(props.note));
const paper = ref(defaultPdfExportOptions.paper);
const orientation = ref(defaultPdfExportOptions.orientation);
const verticalMargin = ref<number | string>(defaultPdfExportOptions.marginVerticalMm);
const horizontalMargin = ref<number | string>(defaultPdfExportOptions.marginHorizontalMm);
const pageBreakBeforeHeadings = ref(false);
const includeBookmarks = ref(false);
const hasHeadings = computed(() => documentHeadings(props.note.markdown).length > 0);
const header = ref("");
const footer = ref("");
const titleVariable = "${title}";
const pageNumberExample = "第 ${pageNo} / ${pageCount} 页";
const runningTextSupported = supportsRunningText();
const minimumVerticalMargin = computed(() => (header.value.trim() || footer.value.trim() ? 8 : 0));

function supportsRunningText() {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("@page { @bottom-center { content: counter(page); } }");
    const page = sheet.cssRules[0];
    return page instanceof CSSPageRule && page.cssRules.length > 0;
  } catch {
    return false;
  }
}

function validMargin(value: number | string): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 40;
}

function validVerticalMargin(value: number | string): value is number {
  return validMargin(value) && value >= minimumVerticalMargin.value;
}

const marginError = computed(() => {
  if (!validMargin(verticalMargin.value) || !validMargin(horizontalMargin.value)) {
    return "请输入 0 到 40 毫米的边距。";
  }
  if (verticalMargin.value < minimumVerticalMargin.value) {
    return "使用页眉或页脚时，上下边距至少为 8 毫米。";
  }
  return "";
});

const pdfOptions = computed<PdfExportOptions | null>(() => {
  const marginVerticalMm = verticalMargin.value;
  const marginHorizontalMm = horizontalMargin.value;
  if (!validVerticalMargin(marginVerticalMm) || !validMargin(marginHorizontalMm)) return null;
  return {
    paper: paper.value,
    orientation: orientation.value,
    marginVerticalMm,
    marginHorizontalMm,
    pageBreakBeforeHeadings: pageBreakBeforeHeadings.value,
    includeBookmarks: !props.print && hasHeadings.value && includeBookmarks.value,
    pdfRunningText: runningTextSupported
      ? { header: header.value, footer: footer.value }
      : undefined,
  };
});

onMounted(() => {
  dialog.value?.showModal();
  if (props.repeat && !props.print) reusePreviousSettings(true);
});

function close() {
  if (!working.value && !portableBusy.value) emit("close");
}

function choose(format: DocumentExportFormat) {
  const headingNumbers = includeHeadingNumbers.value;
  if (format !== "pdf") {
    void exportWithSettings({ format, includeHeadingNumbers: headingNumbers });
  } else if (pdfOptions.value) {
    void exportWithSettings({
      format,
      includeHeadingNumbers: headingNumbers,
      pdfOptions: pdfOptions.value,
    });
  }
}

async function choosePrint() {
  const options = pdfOptions.value;
  if (!options || working.value || props.locked) return;
  working.value = "print";
  error.value = "";
  try {
    const { skippedAttachments } = await printNote(props.note, options, {
      includeHeadingNumbers: includeHeadingNumbers.value,
    });
    if (skippedAttachments) toast.info("部分本地图片无法嵌入，打印预览保留了图片说明");
    emit("close", true);
  } catch (cause) {
    error.value = normalizeApiError(cause).message;
  } finally {
    working.value = null;
  }
}

function reusePreviousSettings(automatic = false) {
  const preset = previousSettings.value;
  if (!preset || working.value || props.locked) return;
  includeHeadingNumbers.value = preset.includeHeadingNumbers;
  if (preset.format === "pdf") {
    const options = preset.pdfOptions;
    paper.value = options.paper;
    orientation.value = options.orientation;
    verticalMargin.value = options.marginVerticalMm;
    horizontalMargin.value = options.marginHorizontalMm;
    pageBreakBeforeHeadings.value = options.pageBreakBeforeHeadings ?? false;
    includeBookmarks.value = options.includeBookmarks ?? false;
    header.value = options.pdfRunningText?.header ?? "";
    footer.value = options.pdfRunningText?.footer ?? "";
  }
  void exportWithSettings(preset, automatic);
}

async function exportWithSettings(preset: DocumentExportPreset, automatic = false) {
  if (working.value || props.locked) return;
  const note = props.note;
  const { format, includeHeadingNumbers } = preset;
  const options = preset.format === "pdf" ? preset.pdfOptions : undefined;
  working.value = format;
  error.value = "";
  try {
    const { path, skippedAttachments } = await exportNote(note, format, options, {
      includeHeadingNumbers,
    });
    if (!path) {
      if (automatic) emit("close");
      return;
    }
    rememberExportSettings(note, preset);
    toast.success(`已导出到 ${path}`);
    if (skippedAttachments) toast.info("部分本地图片无法嵌入，导出文档保留了图片说明");
    emit("close");
  } catch (cause) {
    error.value = normalizeApiError(cause).message;
  } finally {
    working.value = null;
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="export-dialog"
      aria-labelledby="document-export-title"
      aria-modal="true"
      @cancel.prevent="close"
    >
      <h2 id="document-export-title">{{ print ? "打印笔记" : "导出笔记" }}</h2>
      <p class="muted document-title">{{ note.title }}</p>
      <label class="heading-number-option">
        <input v-model="includeHeadingNumbers" type="checkbox" :disabled="!!working || locked" />
        包含标题层级编号
      </label>
      <fieldset class="pdf-options" :disabled="!!working || locked">
        <legend>{{ print ? "页面设置" : "PDF 页面" }}</legend>
        <div class="page-fields">
          <label>
            纸张
            <select v-model="paper">
              <option value="a4">A4</option>
              <option value="a5">A5</option>
              <option value="letter">Letter</option>
            </select>
          </label>
          <label>
            方向
            <select v-model="orientation">
              <option value="portrait">纵向</option>
              <option value="landscape">横向</option>
            </select>
          </label>
          <label>
            上下边距（毫米）
            <input
              v-model.number="verticalMargin"
              type="number"
              :min="minimumVerticalMargin"
              max="40"
              step="any"
              :aria-invalid="!validVerticalMargin(verticalMargin)"
            />
          </label>
          <label>
            左右边距（毫米）
            <input
              v-model.number="horizontalMargin"
              type="number"
              min="0"
              max="40"
              step="any"
              :aria-invalid="!validMargin(horizontalMargin)"
            />
          </label>
        </div>
        <label class="page-break-option">
          <input v-model="pageBreakBeforeHeadings" type="checkbox" />
          一级标题另起一页
        </label>
        <label v-if="!print" class="page-break-option">
          <input v-model="includeBookmarks" type="checkbox" :disabled="!hasHeadings" />
          生成 PDF 书签
        </label>
        <details class="running-text">
          <summary>页眉与页脚</summary>
          <template v-if="runningTextSupported">
            <div class="running-text-field">
              <label>
                页眉
                <input v-model="header" type="text" :maxlength="PDF_RUNNING_TEXT_MAX_LENGTH" />
              </label>
              <button class="btn" type="button" @click="header = titleVariable">
                使用笔记标题
              </button>
            </div>
            <div class="running-text-field">
              <label>
                页脚
                <input v-model="footer" type="text" :maxlength="PDF_RUNNING_TEXT_MAX_LENGTH" />
              </label>
              <button class="btn" type="button" @click="footer = pageNumberExample">
                使用页码
              </button>
            </div>
            <p class="muted running-text-help">可在填入的标题、页码变量前后添加文字。</p>
          </template>
          <p v-else class="running-text-help">更新 Microsoft Edge WebView2 后可设置页眉和页脚。</p>
        </details>
        <p v-if="marginError" class="export-error" role="status">{{ marginError }}</p>
      </fieldset>
      <div v-if="print" class="export-options">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="!!working || locked || !pdfOptions"
          @click="choosePrint"
        >
          打开打印预览
        </button>
      </div>
      <div v-else class="export-options" :inert="portableBusy">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="!!working || locked"
          @click="choose('html')"
        >
          导出 HTML
        </button>
        <button class="btn" type="button" :disabled="!!working || locked" @click="choose('docx')">
          导出 Word (.docx)
        </button>
        <button
          class="btn"
          type="button"
          :disabled="!!working || locked || !pdfOptions"
          @click="choose('pdf')"
        >
          导出 PDF
        </button>
        <button
          v-if="previousSettings"
          class="btn btn-ghost"
          type="button"
          :disabled="!!working || locked"
          @click="reusePreviousSettings()"
        >
          沿用上次 {{ previousSettings.format.toUpperCase() }} 设置
        </button>
      </div>
      <PortableNoteExport
        v-if="!print"
        :note="note"
        :locked="locked || !!working"
        @busy="portableBusy = $event"
        @done="emit('close')"
      />
      <p v-if="working" role="status">
        {{ working === "print" ? "正在准备打印预览…" : `正在准备 ${working.toUpperCase()} 导出…` }}
      </p>
      <p v-if="error" class="export-error" role="alert">{{ error }}</p>
      <div class="export-actions">
        <button class="btn btn-ghost" type="button" :disabled="!!working" @click="close">
          取消
        </button>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.export-dialog {
  width: min(410px, calc(100vw - 32px));
  padding: 18px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
}

.export-dialog::backdrop {
  background: rgb(15 23 42 / 38%);
}

.export-dialog h2 {
  margin: 0;
  font-size: 16px;
}

.document-title {
  margin-block: 6px 16px;
  overflow-wrap: anywhere;
}

.pdf-options {
  min-width: 0;
  margin: 0 0 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.page-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}

.page-fields label,
.running-text-field label {
  display: grid;
  gap: 4px;
}

.page-fields :is(input, select),
.running-text-field input {
  width: 100%;
  min-width: 0;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
}

.page-fields select:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

:is(.page-break-option, .heading-number-option) {
  display: flex;
  align-items: center;
  gap: 6px;
}

.heading-number-option {
  margin-bottom: 12px;
}

.page-break-option {
  margin-top: 10px;
}

.running-text {
  margin-top: 10px;
}

.running-text summary {
  cursor: pointer;
}

.running-text-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 8px;
  margin-top: 8px;
}

.running-text-help {
  margin-block: 6px 0;
}

.export-options,
.export-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.export-actions {
  justify-content: flex-end;
  margin-top: 16px;
}

.export-error {
  color: var(--color-danger);
}
</style>
