import { createWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import { runRedditScanSchedulerLoop } from "@/services/reddit-scan-scheduler";

async function main(): Promise<void> {
  const client = createWorkerSupabaseClient();
  let stopping = false;

  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.info("Reddit scan scheduler started.");

  await runRedditScanSchedulerLoop(
    { client },
    {
      pollIntervalMs: Number(process.env.SCAN_SCHEDULER_POLL_MS ?? 30000),
      shouldStop: () => stopping,
    },
  );

  console.info("Reddit scan scheduler stopped.");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "The scan scheduler failed to start.";
  console.error(message);
  process.exitCode = 1;
});
