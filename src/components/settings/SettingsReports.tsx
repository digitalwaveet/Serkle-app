import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { SerkleLoader } from "@/components/ui/SerkleLoader";
import { supabase } from "@/integrations/supabase/client";
import { myContentReportsKey, postReportReasons } from "@/lib/contentReports";
import { SettingsGroup } from "./SettingsParts";

const PAGE_SIZE = 20;
const statusLabels: Record<string, string> = {
  pending: "Pending review",
  reviewed: "In review",
  resolved: "Resolved",
  dismissed: "Dismissed",
};
const contentLabels: Record<string, string> = {
  post: "Post report",
  video: "Video report",
  comment: "Comment report",
  user: "Account report",
  story: "Story report",
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SettingsReports({ userId }: { userId: string }) {
  const [page, setPage] = useState(0);
  const reports = useQuery({
    queryKey: [...myContentReportsKey(userId), page],
    gcTime: 0,
    networkMode: "always",
    retry: false,
    queryFn: async ({ signal }) => {
      const start = page * PAGE_SIZE;
      const { data, error } = await supabase.from("content_reports")
        .select("id,content_type,reason,status,created_at")
        .eq("reporter_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(start, start + PAGE_SIZE)
        .abortSignal(signal);
      if (error) throw error;
      return { items: data.slice(0, PAGE_SIZE), hasOlder: data.length > PAGE_SIZE };
    },
  });
  return (
    <SettingsGroup title="Report history">
      {reports.isPending && (
        <div className="settings-card--padded"><SerkleLoader label="Loading reports" showText /></div>
      )}
      {reports.isError && (
        <div className="settings-card--padded">
          <p role="alert" className="mb-3 text-sm">Your reports couldn’t be loaded.</p>
          <button type="button" className="settings-button settings-button--secondary" disabled={reports.isFetching}
            onClick={() => void reports.refetch()}>
            Try again
          </button>
        </div>
      )}
      {reports.data?.items.length === 0 && (
        <p className="settings-card--padded text-sm">No reports to show yet.</p>
      )}
      {reports.data && reports.data.items.length > 0 && (
        <ul className="divide-y divide-border">
          {reports.data.items.map((report) => {
            const reason = postReportReasons.find(({ value }) => value === report.reason.toLowerCase())?.label ??
              report.reason.replace(/_/g, " ");
            return (
              <li key={report.id} className="settings-card--padded flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{contentLabels[report.content_type] ?? "Content report"}</p>
                  <p className="mt-1 break-words text-sm text-muted-foreground">{reason}</p>
                  <time className="mt-1 block text-xs text-muted-foreground" dateTime={report.created_at}>
                    {dateFormat.format(new Date(report.created_at))}
                  </time>
                </div>
                <Badge variant="outline">{statusLabels[report.status] ?? "Status unavailable"}</Badge>
              </li>
            );
          })}
        </ul>
      )}
      {(page > 0 || reports.data?.hasOlder) && (
        <nav aria-label="Report history pages" className="settings-card--padded flex flex-wrap gap-2">
          <button type="button" className="settings-button settings-button--secondary" disabled={page === 0 || reports.isFetching}
            onClick={() => setPage((current) => current - 1)}>Newer reports</button>
          <button type="button" className="settings-button settings-button--secondary" disabled={!reports.data?.hasOlder || reports.isFetching}
            onClick={() => setPage((current) => current + 1)}>Older reports</button>
        </nav>
      )}
    </SettingsGroup>
  );
}
