export const WINDOW_ZOOM_MIN = 50;
export const WINDOW_ZOOM_MAX = 300;
export const WINDOW_ZOOM_DEFAULT = 100;
export const WINDOW_ZOOM_STEP = 10;

export const windowZoomLevels = Array.from(
  { length: (WINDOW_ZOOM_MAX - WINDOW_ZOOM_MIN) / WINDOW_ZOOM_STEP + 1 },
  (_, index) => WINDOW_ZOOM_MIN + index * WINDOW_ZOOM_STEP,
);

export function isWindowZoom(percent: unknown): percent is number {
  return (
    typeof percent === "number" &&
    Number.isInteger(percent) &&
    percent >= WINDOW_ZOOM_MIN &&
    percent <= WINDOW_ZOOM_MAX
  );
}

export function steppedWindowZoom(percent: number, direction: -1 | 1): number {
  return Math.min(
    WINDOW_ZOOM_MAX,
    Math.max(WINDOW_ZOOM_MIN, percent + direction * WINDOW_ZOOM_STEP),
  );
}

export function windowZoomAction(event: KeyboardEvent): "in" | "out" | "reset" | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    !(event.ctrlKey || event.metaKey) ||
    !event.shiftKey
  ) {
    return null;
  }
  if (event.code === "Equal" || event.key === "=" || event.key === "+") return "in";
  if (event.code === "Minus" || event.key === "-" || event.key === "_") return "out";
  if (event.code === "Digit0" || event.key === "0" || event.key === ")") return "reset";
  return null;
}
