import { createRouter, createWebHashHistory } from "vue-router";

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      name: "notes",
      component: () => import("@/features/notes/MainWindow.vue"),
    },
    {
      path: "/settings",
      name: "settings",
      component: () => import("@/features/settings/SettingsView.vue"),
    },
    {
      path: "/workspaces",
      name: "workspaces",
      component: () => import("@/features/workspace/WorkspaceManagementView.vue"),
    },
    {
      path: "/wiki",
      name: "wiki",
      component: () => import("@/features/wiki/WikiView.vue"),
    },
    {
      path: "/ai",
      name: "ai",
      component: () => import("@/features/ai/AiView.vue"),
    },
    {
      path: "/sync",
      name: "sync",
      component: () => import("@/features/cloud/CloudSyncView.vue"),
    },
    {
      // 旧「云端账户」入口保留重定向，统一落到账号与仓库标签页。
      path: "/cloud",
      redirect: { path: "/sync", query: { tab: "accounts" } },
    },
    {
      path: "/editor-lab",
      name: "editor-lab",
      component: () => import("@/features/editor/EditorLab.vue"),
    },
    {
      path: "/quick-capture",
      name: "quick-capture",
      component: () => import("@/features/quick-capture/QuickCaptureView.vue"),
    },
    {
      path: "/reader",
      name: "reader",
      component: () => import("@/features/notes/ReaderWindow.vue"),
    },
    {
      path: "/external",
      name: "external",
      component: () => import("@/features/external/ExternalDocumentView.vue"),
    },
    {
      path: "/:pathMatch(.*)*",
      redirect: "/",
    },
  ],
});
