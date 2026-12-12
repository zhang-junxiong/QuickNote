import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

const key = "quicknote.layout.page-width.v1";

export function validPageWidth(value: number) {
  return Number.isInteger(value) && value >= 480 && value <= 2200;
}

function savedPageWidth() {
  try {
    const value = Number(localStorage.getItem(key));
    return validPageWidth(value) ? value : 0;
  } catch {
    return 0;
  }
}

export function useWritingLayout(available: () => boolean, finishInput: () => boolean) {
  const width = ref(savedPageWidth());
  const immersive = ref(false);
  const choosingWidth = ref(false);
  const pageStyle = computed(() => ({
    "--qn-page-width": width.value ? width.value + "px" : "none",
  }));
  function saveWidth(value: number) {
    if (value !== 0 && !validPageWidth(value)) return;
    width.value = value;
    choosingWidth.value = false;
    try {
      localStorage.setItem(key, String(value));
    } catch {
      /* Session only */
    }
  }
  function onStorage(e: StorageEvent) {
    if (e.key === key) width.value = savedPageWidth();
  }
  function toggleImmersive() {
    if (immersive.value || (available() && finishInput())) immersive.value = !immersive.value;
  }
  function onKey(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.repeat ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.altKey ||
      (event.key !== "F7" && !(event.key === "Escape" && immersive.value)) ||
      document.querySelector(
        '[role="dialog"][aria-modal="true"],dialog[open],[role="menu"],.cm-panels .qn-find,.cm-tooltip-autocomplete',
      )
    )
      return;
    if (!immersive.value && !available()) return;
    event.preventDefault();
    toggleImmersive();
  }
  watch(available, (active) => {
    if (!active) immersive.value = false;
  });
  onMounted(() => {
    window.addEventListener("keydown", onKey);
    window.addEventListener("storage", onStorage);
  });
  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("storage", onStorage);
  });
  return { width, immersive, choosingWidth, pageStyle, saveWidth, toggleImmersive };
}
