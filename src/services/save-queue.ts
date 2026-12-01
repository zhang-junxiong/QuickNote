/**
 * 串行保存队列。
 *
 * 约束：
 * - 同一时刻最多执行一个保存请求；
 * - 保存进行中产生的新快照只保留最新一份，等待当前保存结束后按顺序写入；
 * - 任何一次保存失败都会停止本轮队列，并把错误抛给调用者，绝不静默丢弃。
 */
export class SerialSaveQueue<T> {
  private pending: T | null = null;
  private hasPending = false;
  private current: Promise<boolean> | null = null;

  constructor(private readonly save: (value: T) => Promise<void>) {}

  get busy(): boolean {
    return this.current !== null;
  }

  get waiting(): boolean {
    return this.hasPending;
  }

  enqueue(value: T): Promise<boolean> {
    this.pending = value;
    this.hasPending = true;
    return this.start();
  }

  flush(): Promise<boolean> {
    return this.current ?? Promise.resolve(true);
  }

  private start(): Promise<boolean> {
    if (this.current) return this.current;

    const run = (async () => {
      try {
        while (this.hasPending) {
          const value = this.pending as T;
          this.pending = null;
          this.hasPending = false;
          await this.save(value);
        }
        return true;
      } catch (error) {
        this.pending = null;
        this.hasPending = false;
        throw error;
      } finally {
        this.current = null;
      }
    })();

    this.current = run;
    return run;
  }
}
