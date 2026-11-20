import { createApp } from "vue";
import NoteWindowView from "./NoteWindowView.vue";
import { api } from "./lib/api";
import "./style.css";

api.initWorkspace().catch(() => undefined);

createApp(NoteWindowView).mount("#app");
