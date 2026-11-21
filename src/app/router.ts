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
      path: "/sync",
      name: "sync",
      component: () => import("@/features/sync/SyncCenter.vue"),
    },
    {
      path: "/cloud",
      name: "cloud",
      component: () => import("@/features/cloud/CloudAccounts.vue"),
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
      path: "/:pathMatch(.*)*",
      redirect: "/",
    },
  ],
});
