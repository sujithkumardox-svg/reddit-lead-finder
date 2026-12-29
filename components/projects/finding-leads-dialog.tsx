"use client";

import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  getScanPopupWaitMessage,
  getScanProgressLabel,
  type ScanPopupWaitState,
} from "@/lib/scans/scan-progress";
import type { ScanJobStatus } from "@/types/scan-jobs";
import type { ScanProgressStage } from "@/types/sync-logs";

type FindingLeadsDialogProps = {
  open: boolean;
  stage: ScanProgressStage;
  jobStatus?: ScanJobStatus | null;
  waitState?: ScanPopupWaitState;
  errorMessage: string | null;
  serviceUnavailable?: boolean;
  onDismissFailed: () => void;
  onOpenDashboard?: () => void;
};

export function FindingLeadsDialog({
  open,
  stage,
  jobStatus = null,
  waitState = "active",
  errorMessage,
  serviceUnavailable = false,
  onDismissFailed,
  onOpenDashboard,
}: FindingLeadsDialogProps) {
  const failed = stage === "failed" && !serviceUnavailable;
  const needsInvestigation = stage === "needs_investigation";
  const waitingNotice =
    !failed && !needsInvestigation && !serviceUnavailable
      ? getScanPopupWaitMessage(waitState)
      : null;
  const progressLabel = getScanProgressLabel(stage, jobStatus);

  return (
    <Dialog open={open}>
      <DialogContent
        showCloseButton={false}
        className="border-white/10 bg-neutral-900 text-white sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="text-white">
            {serviceUnavailable
              ? "Scan service unavailable"
              : failed
                ? "Scan failed"
                : needsInvestigation
                  ? "Scan needs attention"
                  : "Finding Your Leads"}
          </DialogTitle>
          <DialogDescription className="text-neutral-400">
            {serviceUnavailable
              ? (errorMessage ?? "Scan service is not configured. Please try again later.")
              : failed || needsInvestigation
                ? (errorMessage ??
                  (needsInvestigation
                    ? "This scan needs a closer look before it can continue. Your existing leads are safe."
                    : "The scan failed. Please try again."))
                : (waitingNotice ?? progressLabel)}
          </DialogDescription>
        </DialogHeader>
        {!failed && !needsInvestigation && !serviceUnavailable && waitState === "active" && (
          <div className="flex items-center gap-2 text-sm text-orange-400">
            <LoaderCircle className="size-4 animate-spin" />
            {progressLabel}
          </div>
        )}
        {(failed || needsInvestigation || serviceUnavailable) && (
          <DialogFooter className="border-white/10 bg-transparent">
            <Button
              type="button"
              variant="outline"
              onClick={onDismissFailed}
              className="w-full border-white/15 text-white"
            >
              Close
            </Button>
          </DialogFooter>
        )}
        {waitingNotice && onOpenDashboard && (
          <DialogFooter className="flex-col gap-2 border-white/10 bg-transparent sm:flex-col">
            <p className="text-sm text-neutral-400">
              The scan has not been marked failed. It can continue in the background.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={onOpenDashboard}
              className="w-full border-white/15 text-white"
            >
              Open dashboard
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
