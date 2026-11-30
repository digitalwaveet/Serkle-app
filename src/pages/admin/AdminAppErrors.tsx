import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useUser } from '@/contexts/UserContext';
import { supabase } from '@/integrations/supabase/client';
import type { AppErrorRecord } from '@/integrations/supabase/types';

const sourceNames: Record<string, string> = {
  console: 'Console', runtime: 'Runtime', promise: 'Unhandled promise', render: 'React render',
  resource: 'Resource load', fetch: 'Network request', upload: 'Upload',
};
const errorNames: Record<string, string> = {
  app_error: 'Application error', chunk_load: 'App module failed to load',
  type_error: 'Type error', reference_error: 'Reference error', resource_load: 'Resource failed to load',
  http_error: 'HTTP error', network_error: 'Network request failed', timeout: 'Request timed out',
};
const filters = [
  { value: '', label: 'All errors' }, { value: 'console', label: 'Console' }, { value: 'network', label: 'Network' },
];

function eventTitle(event: AppErrorRecord) {
  return [errorNames[event.code] ?? event.code, event.http_status].filter(Boolean).join(' ');
}

function accountLabel(event: AppErrorRecord) {
  return [event.account_name, event.account_username && `@${event.account_username}`].filter(Boolean).join(' · ') || event.account_id;
}

function deviceLabel(event: AppErrorRecord) {
  const context = event.context;
  return [context?.model ?? context?.device_type, [context?.os, context?.os_version].filter(Boolean).join(' ')]
    .filter(Boolean).join(' · ') || event.browser;
}

function formatUptime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', `${seconds % 60}s`].filter(Boolean).join(' ');
}

function DetailSection({ title, rows }: { title: string; rows: [string, string | null | undefined][] }) {
  const entries = rows.filter(([, value]) => Boolean(value));
  if (!entries.length) return null;
  return (
    <section className="rounded-lg border p-3 sm:p-4">
      <h3 className="mb-2.5 text-sm font-semibold">{title}</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {entries.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function AdminAppErrors() {
  const { session } = useUser();
  const [source, setSource] = useState('');
  const [scope, setScope] = useState<{ account?: string; session?: string; device?: string }>({});
  const [selected, setSelected] = useState<AppErrorRecord>();
  const events = useQuery({
    queryKey: ['admin', 'app-errors', session?.user.id, source, scope],
    enabled: Boolean(session?.user.id),
    gcTime: 0,
    retry: false,
    refetchInterval: 10_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_admin_app_errors_with_context', {
        _source: source || undefined, _account: scope.account, _session: scope.session, _device: scope.device,
      }).abortSignal(signal);
      if (error) throw error;
      return data;
    },
  });
  const context = selected?.context;
  const deviceId = context?.device_id;
  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">App errors</h1>
          <p className="text-sm text-muted-foreground">Latest 100 reports from signed-in sessions. Refreshes every 10 seconds while open.</p>
        </div>
        <Button variant="outline" disabled={events.isFetching} onClick={() => void events.refetch()}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Refresh
        </Button>
      </header>
      <div className="flex flex-wrap items-center gap-2" aria-label="Error filters">
        {filters.map((filter) => (
          <Button key={filter.value} variant={source === filter.value ? 'default' : 'outline'}
            aria-pressed={source === filter.value} onClick={() => setSource(filter.value)}>
            {filter.label}
          </Button>
        ))}
        {(scope.account || scope.session || scope.device) && (
          <Button variant="outline" onClick={() => setScope({})}>
            Clear {scope.device ? 'device' : scope.account ? 'account' : 'session'} filter
          </Button>
        )}
      </div>
      <Card>
        <CardContent className="p-3 sm:p-5">
          {events.isPending && <p className="p-2 text-sm text-muted-foreground" role="status">Loading errors…</p>}
          {events.isError && <p className="p-2 text-sm text-destructive" role="alert">App error reports could not be loaded.</p>}
          {events.isSuccess && events.data.length === 0 && <p className="p-2 text-sm text-muted-foreground">No errors match these filters.</p>}
          {events.isSuccess && events.data.length > 0 && (
            <ul className="divide-y">
              {events.data.map((event) => (
                <li key={event.id}>
                  <button type="button" onClick={() => setSelected(event)}
                    className="flex w-full items-center justify-between gap-3 rounded-md p-2 text-left hover:bg-muted focus-visible:outline focus-visible:outline-ring sm:p-3">
                    <span className="min-w-0 space-y-1">
                      <span className="block text-sm font-semibold">{eventTitle(event)}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {event.context?.area ?? event.screen} · {deviceLabel(event)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {accountLabel(event)} · {new Date(event.received_at).toLocaleString()}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <Badge variant="outline">{sourceNames[event.source] ?? event.source}</Badge>
                      <ArrowRight className="hidden h-4 w-4 text-muted-foreground sm:block" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(undefined); }}>
        {selected && (
          <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{eventTitle(selected)}</DialogTitle>
              <DialogDescription>Diagnostic details from this Serkle session.</DialogDescription>
            </DialogHeader>
            <DetailSection title="User and app" rows={[
              ['Account', selected.account_name || selected.account_username ? accountLabel(selected) : undefined],
              ['Account ID', selected.account_id], ['Session ID', selected.session_id],
              ['App section', context?.area ?? selected.screen], ['Route pattern', context?.route],
              ['App version', context?.native_version ?? selected.app_version],
              ['App build', context?.native_build ?? context?.web_build],
              ['App uptime', context?.app_uptime_ms == null ? undefined : formatUptime(context.app_uptime_ms)],
              ['Occurred at', context?.occurred_ms ? new Date(context.occurred_ms).toLocaleString() : undefined],
              ['Received at', new Date(selected.received_at).toLocaleString()],
            ]} />
            <DetailSection title="Device" rows={[
              ['Device ID', deviceId], ['Device type', context?.device_type], ['Model', context?.model],
              ['Operating system', [context?.os, context?.os_version].filter(Boolean).join(' ')],
              ['Browser', [selected.browser, context?.browser_version].filter(Boolean).join(' ')],
              ['Running in', context?.runtime], ['Viewport', context?.viewport], ['Display', context?.display],
              ['Pixel ratio', context?.pixel_ratio == null ? undefined : String(context.pixel_ratio)],
            ]} />
            <DetailSection title="Error and network" rows={[
              ['Source', sourceNames[selected.source] ?? selected.source], ['App code location', selected.frame],
              ['Operation', context?.operation], ['Service', selected.endpoint], ['Method', selected.method],
              ['HTTP status', selected.http_status == null ? undefined : String(selected.http_status)],
              ['Duration', selected.duration_ms == null ? undefined : `${selected.duration_ms} ms`],
              ['Device network state', context?.online == null ? undefined : context.online ? 'Online' : 'Offline'],
              ['Connection', context?.connection], ['Connection estimate', context?.effective_connection?.toUpperCase()],
            ]} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => { setScope({ account: selected.account_id }); setSelected(undefined); }}>
                Errors from this account
              </Button>
              <Button variant="outline" onClick={() => { setScope({ session: selected.session_id }); setSelected(undefined); }}>
                Errors from this session
              </Button>
              {deviceId && (
                <Button variant="outline" onClick={() => { setScope({ device: deviceId, account: selected.account_id }); setSelected(undefined); }}>
                  Errors from this device
                </Button>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
