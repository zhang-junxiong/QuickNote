<script setup lang="ts">
import { paragraphStyles, type ParagraphStyle } from "./markdown/paragraph-style";

const props = defineProps<{ current?: ParagraphStyle; disabled?: boolean }>();
const emit = defineEmits<{ choose: [value: string] }>();
function choose(event: Event) {
  const field = event.currentTarget as HTMLSelectElement;
  const choice = field.value;
  field.value = props.current?.id ?? "protected";
  emit("choose", choice);
}
</script>

<template>
  <label class="paragraph-style" :title="current?.label ?? '段落样式'">
    <span aria-hidden="true">{{ current?.label ?? "段落样式" }} ▾</span>
    <select
      aria-label="段落样式"
      :value="current?.id ?? 'protected'"
      :disabled="disabled || !current || current.id === 'protected'"
      @change="choose"
    >
      <option v-if="!current || current.id === 'protected'" value="protected">
        {{ current?.label ?? "段落样式" }}
      </option>
      <option v-for="style in paragraphStyles" :key="style.id" :value="style.id">
        {{ style.label
        }}{{
          style.id === "body" && (current?.id === "ordered" || current?.id === "bullet")
            ? "（退出列表）"
            : "  " + style.shortcut
        }}
      </option>
    </select>
  </label>
</template>

<style scoped>
.paragraph-style {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: 0.8rem;
}
.paragraph-style select {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.paragraph-style:focus-within {
  outline: 2px solid var(--color-accent);
}
.paragraph-style:has(select:disabled) {
  color: var(--color-text-muted);
}
</style>
