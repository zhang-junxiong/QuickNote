<script setup lang="ts">
import { computed, reactive } from "vue";
import type { TeamChoice, TeamDecisions, TeamPreview } from "@/types/api";

const props = defineProps<{ preview: TeamPreview; busy: boolean }>();
const emit = defineEmits<{ review: [decisions: TeamDecisions] }>();
const picks = reactive(new Map<string, TeamChoice>());
const conflicts = computed(() => {
  const details = new Map(props.preview.details?.map((d) => [d.path, d]));
  return props.preview.conflicts.map((c) => ({ ...c, info: details.get(c.path) }));
});
function select(path: string, e: Event) {
  const choice = (e.target as HTMLSelectElement).value;
  if (choice === "both" || choice === "local" || choice === "remote") picks.set(path, choice);
  else picks.delete(path);
}
const choices = computed(() =>
  conflicts.value.flatMap(({ path, info }) => {
    const choice = picks.get(path);
    return choice && info && !info.protected ? [{ path, choice }] : [];
  }),
);
function review() {
  if (!props.busy && choices.value.length === conflicts.value.length)
    emit("review", { originalRevision: props.preview.revision, choices: choices.value });
}
</script>

<template>
  <div class="conflicts">
    <h3>需要处理 {{ conflicts.length }} 处冲突</h3>
    <p role="status">同步已暂停。逐项选择后重新生成预览，在最后确认前不会改动任何文件。</p>
    <article v-for="item in conflicts" :key="item.path">
      <strong>{{ item.path }}</strong>
      <p v-if="!item.info">请重新预览以获取双方的版本信息。</p>
      <p v-else-if="item.info.protected" role="alert">
        保险库出现冲突。请先分别备份两份密文，在保险库中核对后手动处理，普通同步不会覆盖它。
      </p>
      <template v-else>
        <div class="versions">
          <div>
            <b>本机</b> {{ item.info.localId?.slice(0, 10) ?? "已删除" }}
            <pre v-if="item.info.localText">{{ item.info.localText }}</pre>
          </div>
          <div>
            <b>云端</b> {{ item.info.remoteId?.slice(0, 10) ?? "已删除" }}
            <pre v-if="item.info.remoteText">{{ item.info.remoteText }}</pre>
          </div>
        </div>
        <select
          :aria-label="'处理冲突 ' + item.path"
          :value="picks.get(item.path) ?? ''"
          :disabled="busy"
          @change="select(item.path, $event)"
        >
          <option value="">请选择处理方式</option>
          <option v-if="item.info.localId && item.info.remoteId" value="both">
            保留双方，云端版本另存为副本
          </option>
          <option value="local">
            {{
              !item.info.localId
                ? "接受本机删除，删除云端文件"
                : item.info.remoteId
                  ? "保留本机版本，更新云端"
                  : "保留本机修改，恢复云端文件"
            }}
          </option>
          <option value="remote">
            {{
              !item.info.remoteId
                ? "接受云端删除，删除本机文件"
                : item.info.localId
                  ? "保留云端版本，替换本机"
                  : "保留云端修改，恢复本机文件"
            }}
          </option>
        </select>
      </template>
    </article>
    <p class="muted">
      文本仅显示开头摘录，二进制附件只显示版本号。保留双方时，原路径使用本机内容，副本在两端使用相同的新文件名。原有链接保持不变。
    </p>
    <button
      class="btn btn-primary"
      type="button"
      :disabled="busy || choices.length !== conflicts.length"
      @click="review"
    >
      预览处理结果
    </button>
  </div>
</template>

<style scoped>
.conflicts {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.conflicts h3,
.conflicts p {
  margin: 0;
}
.conflicts article {
  display: grid;
  gap: 10px;
  padding: 12px;
  overflow-wrap: anywhere;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.versions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 10px;
}
.versions div {
  min-width: 0;
  padding: 8px;
  background: var(--color-surface-muted);
  border-radius: 4px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 120px;
  overflow: auto;
  margin: 5px 0 0;
}
select {
  width: min(100%, 330px);
  color: inherit;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  padding: 8px;
}
button {
  justify-self: start;
}
</style>
