import { computed, ref } from "vue";
import { dailyPreferences, dailyTarget, openDaily } from "@/features/notes/daily-note";

interface CaptureDraft {
  id: string;
  localStart: string;
  folder: string;
  text: string;
}
function isDraft(v: CaptureDraft | null): v is CaptureDraft {
  return (
    !!v &&
    typeof v.id === "string" &&
    typeof v.localStart === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v.localStart) &&
    !Number.isNaN(new Date(v.localStart).valueOf()) &&
    typeof v.folder === "string" &&
    typeof v.text === "string"
  );
}

export function useDailyCapture() {
  const target = ref<{ id: string; root: string } | null>(null);
  const draft = ref<CaptureDraft | null>(null);
  const key = (t: { id: string; root: string }) =>
    "quicknote.daily-capture." + JSON.stringify([t.id, t.root]);
  const running = ref(false);
  const enabled = computed(() => !!target.value);
  const text = computed(() => draft.value?.text ?? "");
  const day = computed(() => draft.value?.localStart.slice(0, 10) ?? "今日");
  function enable(id: string, root: string) {
    const prefs = dailyPreferences(id);
    // A recovered entry remains available even if the preference changed.
    const location = { id, root };
    let raw: string | null;
    try {
      raw = localStorage.getItem(key(location));
    } catch (error) {
      if (!prefs.capture) return false;
      throw error;
    }
    const stored: CaptureDraft | null = raw ? JSON.parse(raw) : null;
    if (raw && !isDraft(stored)) throw new Error("保存的每日快记草稿无法读取");
    draft.value = stored;
    target.value = stored || prefs.capture ? location : null;
    return target.value !== null;
  }
  function update(value: string) {
    if (!target.value || running.value) return;
    if (!value) {
      localStorage.removeItem(key(target.value));
      draft.value = null;
      return;
    }
    let current = draft.value;
    // Persist the local clock from the first keystroke, including across midnight or a time-zone change.
    if (!current) {
      const { date, time } = dailyTarget(new Date());
      current = {
        id: crypto.randomUUID(),
        localStart: date + "T" + time,
        folder: dailyPreferences(target.value.id).folder,
        text: "",
      };
    }
    draft.value = { ...current, text: value };
    localStorage.setItem(key(target.value), JSON.stringify(draft.value));
  }
  async function save() {
    if (running.value) throw new Error("每日快记仍在保存");
    const d = draft.value,
      t = target.value;
    if (!t || !d) return;
    if (!d.text.trim()) {
      update("");
      return;
    }
    running.value = true;
    try {
      const date = dailyTarget(new Date(d.localStart));
      await openDaily(t.id, t.root, d.folder, date, { id: d.id, time: date.time, text: d.text });
      localStorage.removeItem(key(t));
      draft.value = null;
    } finally {
      running.value = false;
    }
  }
  return { enabled, text, day, enable, update, save, running };
}
