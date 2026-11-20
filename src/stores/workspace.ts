import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { noteService } from "@/services/note.service";
import { workspaceService } from "@/services/workspace.service";
import { ApiError, normalizeApiError } from "@/services/ipc";
import type { NoteDocument, NoteSummary, WorkspaceScan, WorkspaceStatus } from "@/types/api";

export const useWorkspaceStore = defineStore("workspace", () => {
  const status = ref<WorkspaceStatus | null>(null);
  const notes = ref<NoteSummary[]>([]);
  const scan = ref<WorkspaceScan | null>(null);
  const selectedPath = ref<string | null>(null);
  const selectedNote = ref<NoteDocument | null>(null);
  const statusLoading = ref(false);
  const notesLoading = ref(false);
  const noteLoading = ref(false);
  const error = ref<ApiError | null>(null);

  const configured = computed(() => status.value?.configured === true && status.value.exists);
  const root = computed(() => status.value?.root ?? null);
  const selectedSummary = computed(
    () => notes.value.find((note) => note.relativePath === selectedPath.value) ?? null,
  );

  function captureError(unknownError: unknown) {
    const apiError = normalizeApiError(unknownError);
    error.value = apiError;
    return apiError;
  }

  async function refreshStatus() {
    statusLoading.value = true;
    try {
      status.value = await workspaceService.getStatus();
      error.value = null;
    } catch (unknownError) {
      captureError(unknownError);
    } finally {
      statusLoading.value = false;
    }
  }

  async function refreshNotes() {
    if (!configured.value) {
      notes.value = [];
      return;
    }
    notesLoading.value = true;
    try {
      notes.value = await noteService.list();
      error.value = null;
    } catch (unknownError) {
      notes.value = [];
      captureError(unknownError);
    } finally {
      notesLoading.value = false;
    }
  }

  async function refreshScan() {
    if (!configured.value) {
      scan.value = null;
      return;
    }
    try {
      scan.value = await workspaceService.scan();
    } catch (unknownError) {
      captureError(unknownError);
    }
  }

  async function refreshAll() {
    await refreshStatus();
    if (configured.value) {
      await Promise.all([refreshNotes(), refreshScan()]);
    } else {
      notes.value = [];
      scan.value = null;
      clearSelection();
    }
  }

  async function chooseRoot(): Promise<boolean> {
    try {
      const next = await workspaceService.selectRoot();
      if (!next) return false;
      status.value = next;
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  async function setRoot(path: string): Promise<boolean> {
    try {
      status.value = await workspaceService.setRoot(path);
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  async function openNote(relativePath: string) {
    selectedPath.value = relativePath;
    noteLoading.value = true;
    try {
      selectedNote.value = await noteService.read(relativePath);
      error.value = null;
    } catch (unknownError) {
      selectedNote.value = null;
      captureError(unknownError);
    } finally {
      noteLoading.value = false;
    }
  }

  function clearSelection() {
    selectedPath.value = null;
    selectedNote.value = null;
  }

  return {
    status,
    notes,
    scan,
    selectedPath,
    selectedNote,
    selectedSummary,
    statusLoading,
    notesLoading,
    noteLoading,
    error,
    configured,
    root,
    refreshStatus,
    refreshNotes,
    refreshScan,
    refreshAll,
    chooseRoot,
    setRoot,
    openNote,
    clearSelection,
  };
});
