import { createApp } from "vue";
import QuickCapture from "./QuickCapture.vue";
import { api } from "./lib/api";
import "./style.css";

// 快速窗口可能在主窗口初始化完成前打开，这里幂等初始化
api.initWorkspace().catch(() => undefined);

createApp(QuickCapture).mount("#app");
