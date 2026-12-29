"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";

import {
  DASHBOARD_SCAN_POLL_INTERVAL_MS,
  getDashboardScanStatusCopy,
  getScanProgressLabel,
  isActiveCustomerScanStage,
} from "@/lib/scans/scan-progress";
import { getProjectScanStatusRequest } from "@/lib/scans/scan-api-client";
import type { CustomerScanStatus } from "@/lib/scans/customer-scan-status";

type DashboardScanStatusProps = {
  projectId: string;
};

function statusTone(status: CustomerScanStatus): string {
  if (status.stage === "completed") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
  }
  if (status.stage === "failed" || status.stage === "needs_investigation") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-100";
  }
  if (status.stage === "not_started") {
    return "border-white/10 bg-neutral-900 text-neutral-300";
  }
  return "border-orange-500/30 bg-orange-500/10 text-orange-100";
}

export function DashboardScanStatus({ projectId }: DashboardScanStatusProps) {
  const router = useRouter();
  const [status, setStatus] = useState<CustomerScanStatus | null>(null);
  const statusStage = status?.stage;

  useEffect(() => {
    let cancelled = false;

    async function refreshStatus() {
      const result = await getProjectScanStatusRequest(projectId);
      if (cancelled || !result.ok) {
        return;
      }
      setStatus((current) => {
        if (current?.stage !== "completed" && result.data.stage === "completed") {
          router.refresh();
        }
        return result.data;
      });
    }

    void refreshStatus();

    if (statusStage && !isActiveCustomerScanStage(statusStage)) {
      return () => {
        cancelled = true;
      };
    }

    const interval = window.setInterval(() => {
      void refreshStatus();
    }, DASHBOARD_SCAN_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [projectId, router, statusStage]);

  if (!status || (status.stage === "not_started" && status.source == null)) {
    return null;
  }

  return (
    <section className={`rounded-xl border px-4 py-3 ${statusTone(status)}`}>
      <div className="flex items-start gap-2">
        {isActiveCustomerScanStage(status.stage) && status.stage !== "not_started" && (
          <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin" />
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {getScanProgressLabel(status.stage, status.jobStatus)}
          </p>
          <p className="mt-1 text-sm opacity-90">{getDashboardScanStatusCopy(status)}</p>
        </div>
      </div>
    </section>
  );
}
