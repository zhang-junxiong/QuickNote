const INVALID_FILENAME_CHARS = /[<>:"/\\|?*]/;

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

/**
 * 快速记录默认文件名：`快速记录 YYYY-MM-DD HH-mm-ss`。
 * 不含 Windows 非法字符与冒号，便于直接作为 Markdown 文件名。
 */
export function buildQuickNoteTitle(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `快速记录 ${day} ${time}`;
}

export function isValidQuickNoteTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed.length > 0 && !INVALID_FILENAME_CHARS.test(trimmed);
}
