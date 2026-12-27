<script setup lang="ts">
import { computed } from "vue";

export type IconName =
  | "inbox"
  | "clock"
  | "calendar"
  | "star"
  | "pin"
  | "folder"
  | "folder-open"
  | "folder-plus"
  | "settings"
  | "plus"
  | "search"
  | "sync"
  | "cloud-alert"
  | "sun"
  | "moon"
  | "file"
  | "file-plus"
  | "panel"
  | "list"
  | "more"
  | "save"
  | "reopen"
  | "sparkles"
  | "lock"
  | "refresh"
  | "edit"
  | "alert"
  | "check"
  | "x"
  | "capture"
  | "back"
  | "chevron"
  | "trash";

const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), {
  size: 18,
});

const folderTab = "M2.5 18v-12a2 2 0 0 1 2-2H9l3 3";
const folder = folderTab + "h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z";
const file = [
  "M4.5 4.5a2 2 0 0 1 2-2H14L19.5 8v11.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z",
  "M13.5 3v4a1.5 1.5 0 0 0 1.5 1.5h4",
];

const icons: Record<IconName, string[]> = {
  inbox: ["M2.5 12.5 6 5h12l3.5 7.5v5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z", "M3 12.5h5l2 3h4l2-3h5"],
  calendar: [
    "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    "M7.5 2.5v5M16.5 2.5v5M3 10.5h18M8 15.5h2.5",
  ],
  clock: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 8v4.5l3 2"],
  pin: ["M8 3h8M9 3v6l-4 5h14l-4-5V3M12 14v7"],
  star: ["M12 3.5l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"],
  folder: [folder],
  "folder-plus": [folder, "M8.5 13.5h7M12 10v7"],
  "folder-open": [
    folderTab + "h5a2 2 0 0 1 2 2v2.5",
    "M2.5 18 5.5 11.5H22l-3 7.2a2.2 2.2 0 0 1-2 1.3H4.5a2 2 0 0 1-2-2z",
  ],
  settings: [
    "M10 2.25h4L14.7 5l2.1 1.2 2.7-.8 2 3.5-2.1 1.9v2.4l2.1 1.9-2 3.5-2.7-.8-2.1 1.2-.7 2.75h-4L9.3 19l-2.1-1.2-2.7.8-2-3.5 2.1-1.9v-2.4L2.5 8.9l2-3.5 2.7.8L9.3 5z",
    "M12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 1 0 0-6.5z",
  ],
  plus: ["M12 5v14", "M5 12h14"],
  search: ["M10.25 3a7.25 7.25 0 1 0 0 14.5 7.25 7.25 0 1 0 0-14.5z", "M15.5 15.5 21 21"],
  sync: [
    "M3.5 10a8.75 8.75 0 0 1 14.5-4.2L21 9M21 3.5V9h-5.5",
    "M20.5 14a8.75 8.75 0 0 1-14.5 4.2L3 15M3 20.5V15h5.5",
  ],
  "cloud-alert": [
    "M7 19H6a4 4 0 0 1-1-7.9 7 7 0 0 1 13.7-1.8A5 5 0 0 1 18 19h-1",
    "M12 10v4.5M12 19v.2",
  ],
  sun: [
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    "M12 2v2",
    "M12 20v2",
    "M2 12h2",
    "M20 12h2",
    "M4.9 4.9l1.4 1.4",
    "M17.7 17.7l1.4 1.4",
    "M19.1 4.9l-1.4 1.4",
    "M6.3 17.7l-1.4 1.4",
  ],
  moon: ["M20.5 14.3A8.8 8.8 0 0 1 9.7 3.5a8.8 8.8 0 1 0 10.8 10.8z"],
  file,
  "file-plus": [...file, "M8.5 14.5h7M12 11v7"],
  panel: ["M4 5h16v14H4z", "M9.5 5v14"],
  lock: ["M7 10V7a5 5 0 0 1 10 0v3", "M5 10h14v11H5z", "M12 14v3"],
  list: ["M4 6h1m4 0h11", "M4 12h1m4 0h11", "M4 18h1m4 0h11"],
  more: [
    "M5 11.25a.75 .75 0 1 0 0 1.5 .75 .75 0 1 0 0-1.5z",
    "M12 11.25a.75 .75 0 1 0 0 1.5 .75 .75 0 1 0 0-1.5z",
    "M19 11.25a.75 .75 0 1 0 0 1.5 .75 .75 0 1 0 0-1.5z",
  ],
  save: [
    "M5 3h11.5L21 7.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M7.5 3v6H15V3M7.5 21v-7h9v7",
  ],
  reopen: ["M4 5v6h6", "M4 11a8 8 0 1 1 2 7"],
  sparkles: ["M10 4l2.1 6L18 12l-5.9 2L10 20l-2.1-6L2 12l5.9-2z", "M19 2v6M16 5h6"],
  refresh: ["M20 12a8 8 0 1 1-2.3-5.6", "M20 3.5v5h-5"],
  edit: [
    "M3 21l1.1-5.2L16.3 3.6a2.2 2.2 0 0 1 3.1 0l1 1a2.2 2.2 0 0 1 0 3.1L8.2 19.9z",
    "M13.8 6.1l4.1 4.1",
  ],
  x: ["M5.5 5.5l13 13M18.5 5.5l-13 13"],
  alert: ["M12 3.5l9 16.5H3z", "M12 9v4.5", "M12 17h.01"],
  check: ["M5 12.5l4.5 4.5L19 7"],
  capture: ["M5 5h14v11H5z", "M8 19h8", "M12 16v3"],
  back: ["M15 5l-7 7 7 7"],
  chevron: ["M8.5 5l7 7-7 7"],
  trash: ["M5 7h14", "M9 7V5h6v2", "M7.5 7l1 13h7l1-13", "M10.5 10.5v6", "M13.5 10.5v6"],
};

const paths = computed(() => icons[props.name]);
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="size <= 15 ? 2 : 1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(path, index) in paths" :key="index" :d="path" />
  </svg>
</template>
