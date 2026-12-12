import { ref, watch, onMounted, onBeforeUnmount } from "vue";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import { useOpenFilesStore } from "@/stores/open-files";
import { readResumeMode, readSessionTabs, saveSessionTabs } from "./workspace-resume";

export function useWorkspaceSession(rememberVisible: () => void) {
  const session = useNoteSessionStore();
  const workspace = useWorkspaceStore();
  const activations = useOpenFilesStore();
  const ready = ref(false);
  let alive = true;
  let restoring = false;
  let timer = 0;
  let polling = false;
  let scheduled = 0;
  let lastScan = 0;
  const seen = new Set<string>();

  function record() {
    window.clearTimeout(scheduled);
    if (restoring || !alive) return;
    const id = workspace.currentWorkspaceId;
    if (!id || readResumeMode(id) === "off") return;
    if (!session.openSessions.some((t) => t.workspaceId === id) && !seen.has(id)) return;
    seen.add(id);
    if (!session.loading && session.workspaceId === id) rememberVisible();
    saveSessionTabs(id, session.savedTabEntries(id));
  }
  function defer() {
    if (scheduled) window.clearTimeout(scheduled);
    scheduled = window.setTimeout(record, 240);
  }
  watch(() => session.openSessions, defer);
  watch(
    () => session.exitLocked,
    (locked) => {
      if (locked) record();
    },
    { flush: "sync" },
  );
  watch(
    () => workspace.currentWorkspaceId,
    (_, prev) => {
      if (prev && seen.has(prev)) saveSessionTabs(prev, session.savedTabEntries(prev));
    },
  );

  watch([ready, () => activations.startup], async ([loaded, startup]) => {
    if (!loaded || !startup || startup === "pending" || !activations.claimStartup()) return;
    const id = workspace.currentWorkspaceId,
      root = workspace.root;
    if (
      !id ||
      !root ||
      session.path ||
      session.loading ||
      !workspace.configured ||
      document.querySelector('[role="dialog"][aria-modal="true"],dialog[open]')
    )
      return;
    const entries = readSessionTabs(id, new Set(workspace.notes.map((n) => n.relativePath)));
    const active = entries.find((t) => t.active);
    if (!active || !session.seedSessionTabs(id, entries)) return;
    restoring = true;
    try {
      if (
        (await session.open(active.path, id)) &&
        alive &&
        !activations.openedCount &&
        !activations.draining &&
        id === workspace.currentWorkspaceId &&
        root === workspace.root &&
        session.path === active.path &&
        session.workspaceRoot === root
      )
        workspace.followNote(active.path);
    } finally {
      restoring = false;
    }
  });
  async function scan(force = false) {
    if (
      !alive ||
      !ready.value ||
      polling ||
      !workspace.configured ||
      document.hidden ||
      session.loading ||
      session.exitLocked ||
      session.moveLocked ||
      activations.draining
    )
      return;
    if (!force && Date.now() - lastScan < 12000) return;
    lastScan = Date.now();
    polling = true;
    try {
      if (force) await session.pollExternal();
      if (alive) await workspace.pollListing();
    } finally {
      polling = false;
    }
  }
  function resume() {
    if (!document.hidden && Date.now() - lastScan > 800) void scan(true);
  }
  function onActivity(event: Event) {
    if (
      event.target instanceof Element &&
      event.target.closest("#note-editor .cm-editor") &&
      workspace.currentWorkspaceId &&
      readResumeMode(workspace.currentWorkspaceId) !== "off"
    )
      defer();
  }
  onMounted(() => {
    timer = window.setInterval(() => void scan(), 15000);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", record);
    window.addEventListener("blur", record);
    for (const event of ["keyup", "pointerup", "scroll"])
      document.addEventListener(event, onActivity, true);
  });
  onBeforeUnmount(() => {
    record();
    alive = false;
    window.clearInterval(timer);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("pagehide", record);
    window.removeEventListener("blur", record);
    for (const event of ["keyup", "pointerup", "scroll"])
      document.removeEventListener(event, onActivity, true);
  });
  return () => {
    if (alive) ready.value = true;
  };
}
