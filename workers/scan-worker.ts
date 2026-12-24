import { createDurableRedditScanProvider } from "@/lib/reddit/providers/create-reddit-post-search-provider";
import {
  createWorkerSupabaseClient,
  runWithWorkerSupabaseClient,
} from "@/lib/supabase/worker-client";
import { runRedditScanWorkerLoop } from "@/services/reddit-scan-worker";

function readLeaseOwner(): string {
  const configured = process.env.SCAN_WORKER_LEASE_OWNER?.trim();
  if (configured) {
    return configured;
  }
  return `scan-worker-${process.pid}`;
}

async function main(): Promise<void> {
  const client = createWorkerSupabaseClient();
  const provider = createDurableRedditScanProvider();
  let stopping = false;

  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.info("Reddit scan worker started.", { leaseOwner: readLeaseOwner() });

  await runWithWorkerSupabaseClient(client, () =>
    runRedditScanWorkerLoop(
      {
        client,
        provider,
        leaseOwner: readLeaseOwner(),
      },
      {
        pollIntervalMs: Number(process.env.SCAN_WORKER_POLL_MS ?? 5000),
        shouldStop: () => stopping,
      },
    ),
  );

  console.info("Reddit scan worker stopped.");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "The scan worker failed to start.";
  console.error(message);
  process.exitCode = 1;
});
