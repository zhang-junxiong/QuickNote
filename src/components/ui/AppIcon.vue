<script setup lang="ts">
import { computed } from "vue";

export type IconName =
  | "inbox"
  | "clock"
  | "star"
  | "pin"
  | "folder"
  | "settings"
  | "plus"
  | "search"
  | "sync"
  | "sun"
  | "moon"
  | "file"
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
  | "capture"
  | "back"
  | "chevron"
  | "trash";

const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), {
  size: 18,
});

const icons: Record<IconName, string[]> = {
  inbox: ["M4 13h4l2 3h4l2-3h4", "M4 13V6h16v7", "M4 13v5h16v-5"],
  clock: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 8v4.5l3 2"],
  pin: ["M8 3h8M9 3v6l-4 5h14l-4-5V3M12 14v7"],
  star: ["M12 3.5l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"],
  folder: ["M3.5 6.5h5.2l2 2h9.8v9.5h-17z"],
  settings: [
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    "M12 2.5v2.2",
    "M12 19.3v2.2",
    "M4.2 7.2l1.9 1.1",
    "M17.9 15.7l1.9 1.1",
    "M4.2 16.8l1.9-1.1",
    "M17.9 8.3l1.9-1.1",
  ],
  plus: ["M12 5v14", "M5 12h14"],
  search: ["M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.5 15.5L20 20"],
  sync: ["M4 12a8 8 0 0 1 13.6-5.6", "M20 3.5v5h-5", "M20 12a8 8 0 0 1-13.6 5.6", "M4 20.5v-5h5"],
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
  file: ["M6 3h8l4 4v14H6z", "M14 3v4.5h4.5"],
  panel: ["M4 5h16v14H4z", "M9.5 5v14"],
  lock: ["M7 10V7a5 5 0 0 1 10 0v3", "M5 10h14v11H5z", "M12 14v3"],
  list: ["M4 6h1m4 0h11", "M4 12h1m4 0h11", "M4 18h1m4 0h11"],
  more: [
    "M5 12h.01M12 12h.01M19 12h.01",
    "M5 11a1 1 0 1 0 .01 0M12 11a1 1 0 1 0 .01 0M19 11a1 1 0 1 0 .01 0",
  ],
  save: ["M4 4h13l3 3v13H4z", "M8 4v6h8V4", "M8 20v-6h8v6"],
  reopen: ["M4 5v6h6", "M4 11a8 8 0 1 1 2 7"],
  sparkles: ["M10 4l2.1 6L18 12l-5.9 2L10 20l-2.1-6L2 12l5.9-2z", "M19 2v6M16 5h6"],
  refresh: ["M20 12a8 8 0 1 1-2.3-5.6", "M20 3.5v5h-5"],
  edit: ["M4 20h4l10-10-4-4L4 16z", "M13.5 5.5l4 4"],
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
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(path, index) in paths" :key="index" :d="path" />
  </svg>
</template>
