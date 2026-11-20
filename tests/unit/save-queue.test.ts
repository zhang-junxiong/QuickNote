import { describe, expect, it } from "vitest";
import { SerialSaveQueue } from "@/services/save-queue";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("SerialSaveQueue", () => {
  it("只保留最新快照，并按顺序串行保存", async () => {
    const saves: string[] = [];
    const first = deferred();
    const queue = new SerialSaveQueue<string>(async (value) => {
      saves.push(value);
      if (value === "A") await first.promise;
    });

    const runA = queue.enqueue("A");
    const runB = queue.enqueue("B");
    const runC = queue.enqueue("C");
    expect(saves).toEqual(["A"]);
    expect(queue.busy).toBe(true);

    first.resolve();
    await Promise.all([runA, runB, runC]);
    expect(saves).toEqual(["A", "C"]);
    expect(queue.busy).toBe(false);
    expect(queue.waiting).toBe(false);
  });

  it("保存失败会停止本轮队列并抛出错误", async () => {
    const saves: string[] = [];
    const queue = new SerialSaveQueue<string>(async (value) => {
      saves.push(value);
      throw new Error(`失败：${value}`);
    });

    await expect(queue.enqueue("A")).rejects.toThrow("失败：A");
    expect(saves).toEqual(["A"]);
    expect(queue.busy).toBe(false);
  });

  it("失败后可以重新排队", async () => {
    let shouldFail = true;
    const saves: string[] = [];
    const queue = new SerialSaveQueue<string>(async (value) => {
      saves.push(value);
      if (shouldFail) throw new Error("临时失败");
    });

    await expect(queue.enqueue("A")).rejects.toThrow("临时失败");
    shouldFail = false;
    await expect(queue.enqueue("B")).resolves.toBe(true);
    expect(saves).toEqual(["A", "B"]);
  });

  it("flush 在空闲时立即完成，忙时等待当前队列", async () => {
    const gate = deferred();
    const queue = new SerialSaveQueue<string>(async () => {
      await gate.promise;
    });
    await expect(queue.flush()).resolves.toBe(true);

    const run = queue.enqueue("A");
    let flushed = false;
    const flush = queue.flush().then((value) => {
      flushed = true;
      return value;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    gate.resolve();
    await expect(flush).resolves.toBe(true);
    await run;
  });
});
