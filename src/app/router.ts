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
      path: "/editor-lab",
      name: "editor-lab",
      component: () => import("@/features/editor/EditorLab.vue"),
    },
    {
      path: "/quick-capture",
      name: "quick-capture",
      component: () => import("@/features/quick-capture/QuickCapturePlaceholder.vue"),
    },
    {
      path: "/:pathMatch(.*)*",
      redirect: "/",
    },
  ],
});
