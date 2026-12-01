const readingPointLimit = 60;

/** Keep CodeMirror positions in their owning window; only opaque tokens cross windows. */
export function createReadingPoints<T>() {
  const positions = new Map<string, T>();
  return {
    remember(position: T): string {
      const point = crypto.randomUUID();
      positions.set(point, position);
      if (positions.size > readingPointLimit) positions.delete(positions.keys().next().value!);
      return point;
    },
    peek(point: string): T | undefined {
      return positions.get(point);
    },
    take(point: string): T | undefined {
      const position = positions.get(point);
      positions.delete(point);
      return position;
    },
    forget(point: string): void {
      positions.delete(point);
    },
    clear(): void {
      positions.clear();
    },
  };
}
