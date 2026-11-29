/** 每次只传一个文件；失败后后台重试，调用方不等待网络。队列内容由本机文件与待传索引恢复。 */
export function createBackgroundUploadQueue(
  upload: (account: string, id: string) => Promise<void>,
  retryDelay = 30_000
) {
  type Job = { account: string; id: string; attempts: number; cancelled: boolean; timer?: ReturnType<typeof setTimeout>; running?: Promise<void> };
  const jobs = new Map<string, Job>();
  let busy = false;
  let disposed = false;
  const keyOf = (account: string, id: string) => `${account}:${id}`;

  function drain(): void {
    if (disposed || busy) return;
    const entry = [...jobs].find(([, job]) => !job.cancelled && !job.timer && !job.running);
    if (!entry) return;
    const [key, job] = entry;
    busy = true;
    job.running = Promise.resolve().then(() => {
      if (!job.cancelled && !disposed) return upload(job.account, job.id);
    }).then(() => {
      jobs.delete(key);
    }).catch((error) => {
      if (job.cancelled || disposed) return;
      console.warn('[小抄背景] 已保留本机背景，稍后重试上传', error);
      const delay = Math.min(retryDelay * 2 ** Math.min(job.attempts++, 4), 5 * 60_000);
      job.timer = setTimeout(() => { job.timer = undefined; drain(); }, delay);
      (job.timer as unknown as { unref?: () => void }).unref?.();
    }).finally(() => {
      job.running = undefined;
      busy = false;
      drain();
    });
  }

  function retry(): void {
    for (const job of jobs.values()) {
      if (job.timer) clearTimeout(job.timer);
      job.timer = undefined;
    }
    drain();
  }
  if (typeof window !== 'undefined') window.addEventListener('online', retry);

  return {
    enqueue(account: string, id: string) {
      if (disposed) return;
      const key = keyOf(account, id);
      if (!jobs.has(key)) jobs.set(key, { account, id, attempts: 0, cancelled: false });
      drain();
    },
    /** 等正在上传的请求结束后再删云端，避免删除后被在途请求重新创建。 */
    async cancel(account: string, id: string) {
      const key = keyOf(account, id);
      const job = jobs.get(key);
      if (!job) return;
      job.cancelled = true;
      if (job.timer) clearTimeout(job.timer);
      await job.running;
      jobs.delete(key);
    },
    retry,
    async dispose() {
      disposed = true;
      const running = [...jobs.values()].map((job) => job.running).filter(Boolean);
      for (const job of jobs.values()) {
        job.cancelled = true;
        if (job.timer) clearTimeout(job.timer);
      }
      jobs.clear();
      if (typeof window !== 'undefined') window.removeEventListener('online', retry);
      await Promise.allSettled(running);
    }
  };
}
