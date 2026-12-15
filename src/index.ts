import { withLease } from "./lease";
import { log } from "./log";

interface Job {
  name: string;
  run: (env: Env, scheduledTime: number) => Promise<void>;
}

// キーは wrangler.jsonc の triggers.crons と同じ式にする
export const JOBS: Record<string, Job> = {};

export default {
  async scheduled(controller, env) {
    const job = JOBS[controller.cron];
    if (job === undefined) {
      log.warn("no job for cron", { cron: controller.cron });
      return;
    }
    try {
      const ran = await withLease(env.DB, job.name, () => job.run(env, controller.scheduledTime));
      if (!ran) log.info("skipped: previous run still holds the lease", { job: job.name });
    } catch (error) {
      log.error("job failed", error, { job: job.name });
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
