<script setup lang="ts">
import AppIcon from "@/components/ui/AppIcon.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import { useAppStore } from "@/stores/app";
defineProps<{ busy: boolean }>();
defineEmits<{ choose: [] }>();
const workspace = useWorkspaceStore();
const app = useAppStore();
const portable = import.meta.env.VITE_QUICKNOTE_PORTABLE === "1";
</script>
<template>
  <main class="start-page" aria-labelledby="welcome-title">
    <div class="start-layout">
      <section class="start-intro">
        <div class="welcome-brand">
          <span aria-hidden="true">Q</span>QuickNote <small v-if="portable">免安装版</small>
        </div>
        <template v-if="workspace.root">
          <h1 id="welcome-title">重新找到你的笔记</h1>
          <p class="muted">原文件夹暂时不可用。检查磁盘是否已连接，或在工作区管理中重新定位。</p>
          <p class="old-path">{{ workspace.root }}</p>
          <RouterLink to="/workspaces" class="btn btn-primary welcome-primary"
            >管理已有工作区</RouterLink
          >
          <button class="btn btn-ghost" type="button" :disabled="busy" @click="$emit('choose')">
            选择其他文件夹
          </button>
        </template>
        <template v-else>
          <h1 id="welcome-title">从一个文件夹开始</h1>
          <p class="muted">
            选择已有的 Markdown 文件夹，或在选择窗口里新建一个空文件夹。笔记保存在本机，离线也能写。
          </p>
          <button
            class="btn btn-primary welcome-primary"
            type="button"
            :disabled="busy"
            @click="$emit('choose')"
          >
            <AppIcon name="folder-open" :size="18" />{{ busy ? "正在检查…" : "选择本地文件夹" }}
          </button>
          <small>先预览，再确认。无需登录。</small>
        </template>
      </section>
      <nav class="start-choices" aria-label="接入已有资料">
        <h2>已有笔记？</h2>
        <RouterLink to="/workspaces?tab=import">
          <AppIcon name="file" :size="21" /><span
            >导入 Obsidian 库<small>预览双链和附件，创建独立副本</small></span
          ><AppIcon name="chevron" :size="16" />
        </RouterLink>
        <RouterLink to="/sync?tab=open">
          <AppIcon name="sync" :size="21" /><span
            >从另一台电脑接入笔记库<small>手动接入 Gitee 或 GitHub 仓库</small></span
          ><AppIcon name="chevron" :size="16" />
        </RouterLink>
        <RouterLink to="/workspaces?tab=backup">
          <AppIcon name="reopen" :size="21" /><span
            >从 QuickNote 备份恢复<small>检查 ZIP 清单，恢复到新文件夹</small></span
          ><AppIcon name="chevron" :size="16" />
        </RouterLink>
        <RouterLink v-if="workspace.workspaces.length && !workspace.root" to="/workspaces">
          <AppIcon name="list" :size="21" /><span>管理已登记的工作区</span
          ><AppIcon name="chevron" :size="16" />
        </RouterLink>
      </nav>
      <footer>
        <RouterLink to="/settings"><AppIcon name="settings" :size="16" />设置</RouterLink>
        <span>QuickNote v{{ app.version }}</span>
      </footer>
    </div>
  </main>
</template>
<style scoped>
.start-page {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  padding: clamp(16px, 4vw, 60px);
  background: var(--color-bg);
  overflow-wrap: anywhere;
}
.start-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(285px, 0.9fr);
  width: min(100%, 930px);
  margin: auto;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  padding: clamp(24px, 4.4vw, 60px);
  gap: 36px clamp(20px, 5vw, 70px);
  align-items: center;
}
.welcome-brand {
  font-weight: 650;
  display: flex;
  gap: 10px;
  align-items: center;
  line-height: 1.25;
  color: var(--color-text);
  font-size: 18px;
  flex-wrap: wrap;
}
.welcome-brand span {
  border-radius: 10px;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 22px;
  font-weight: 750;
  width: 38px;
  height: 38px;
}
h1 {
  font-size: clamp(24px, 2.7vw, 34px);
  letter-spacing: -0.02em;
  margin: 26px 0 10px;
  line-height: 1.35;
}
p {
  line-height: 1.8;
  font-size: 14px;
  margin: 0 0 22px;
  max-width: 37em;
}
.old-path {
  font-size: 12px;
  font-family: monospace;
}
.welcome-primary {
  font-size: 15px;
  min-height: 42px;
  padding-inline: 20px;
  gap: 10px;
  max-width: 100%;
  white-space: normal;
}
small,
footer {
  font-size: 12px;
  line-height: 1.65;
  color: var(--color-text-muted);
  font-weight: 400;
}
.start-intro > small {
  display: block;
  margin-top: 10px;
}
h2 {
  margin: 0 0 8px 12px;
  font-size: 14px;
  color: var(--color-text-muted);
  font-weight: 500;
}
.start-choices a {
  display: grid;
  grid-template-columns: 24px 1fr 18px;
  align-items: center;
  gap: 12px;
  padding: 15px 12px;
  font-size: 14px;
  line-height: 1.55;
  font-weight: 550;
  color: var(--color-text);
  text-decoration: none;
  border-radius: var(--radius-md);
}
.start-choices a:hover,
.start-choices a:focus-visible {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.start-choices a svg:first-child {
  color: var(--color-accent);
}
.start-choices a small {
  display: block;
  margin-top: 3px;
}
footer {
  grid-column: 1/-1;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 16px;
  border-top: 1px solid var(--color-border);
}
footer a {
  display: flex;
  align-items: center;
  gap: 6px;
  text-decoration: none;
  color: inherit;
}
footer a:hover {
  color: var(--color-accent);
}
@media (max-width: 720px) {
  .start-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 22px;
    max-width: 490px;
    padding: 22px;
  }
  .start-choices a {
    padding: 9px 0;
    gap: 8px;
  }
  h1 {
    margin-top: 16px;
  }
  h2 {
    margin-left: 0;
  }
  .start-intro > p {
    margin-bottom: 14px;
  }
  .welcome-primary {
    width: 100%;
  }
}
</style>
