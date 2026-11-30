import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowUpRight, CircleAlert, CircleCheck, CircleMinus, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useUser } from '@/contexts/UserContext';
import { useAdminSnapshot } from '@/hooks/useAdminSnapshot';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { supabase } from '@/integrations/supabase/client';
import { checkBrowserServices, checkPlatformServices } from '@/lib/platformHealthProbes';
import { platformServiceLabels, type PlatformService, type ProbeResult } from '../../../supabase/functions/_shared/platformHealth';

const refreshInterval = 60_000;
const services = Object.entries(platformServiceLabels) as [PlatformService, string][];

function CheckRow({ label, status, detail, checkedAt }: {
  label: string;
  status: ProbeResult['status'] | 'Checking';
  detail?: string;
  checkedAt?: number;
}) {
  const Icon = status === 'Passed' ? CircleCheck : status === 'Unavailable' ? CircleAlert : status === 'Checking' ? Activity : CircleMinus;
  return (
    <li className="flex flex-wrap items-center gap-3 py-3.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"><Icon aria-hidden="true" size={17} /></span>
      <div className="min-w-0 flex-1 basis-32">
        <p className="text-sm font-medium">{label}</p>
        {detail && <p className="mt-0.5 text-sm text-muted-foreground">{detail}</p>}
        {checkedAt && <time className="mt-0.5 block text-xs text-muted-foreground" dateTime={new Date(checkedAt).toISOString()}>
          Checked {new Date(checkedAt).toLocaleTimeString()}
        </time>}
      </div>
      <Badge variant={status === 'Unavailable' ? 'destructive' : 'outline'}>{status}</Badge>
    </li>
  );
}

export default function AdminPlatformHealth() {
  const { session } = useUser();
  const userId = session?.user.id;
  const snapshot = useAdminSnapshot();
  const { adminRole } = useAdminAuth();
  const serviceQuery = {
    enabled: Boolean(userId && adminRole),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchInterval: refreshInterval,
  } as const;
  const backend = useQuery({
    ...serviceQuery,
    queryKey: ['admin', 'backend-health', userId],
    queryFn: ({ signal }) => checkPlatformServices(signal),
  });
  const browser = useQuery({
    ...serviceQuery,
    queryKey: ['admin', 'browser-health', userId],
    queryFn: checkBrowserServices,
  });
  const auth = useQuery({
    queryKey: ['admin', 'auth-check', userId],
    enabled: Boolean(userId),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    queryFn: async () => {
      const { data, error } = await supabase.auth.getUser();
      if (error) throw error;
      if (data.user?.id !== userId) throw new Error('Session could not be verified');
      return Date.now();
    },
  });
  const checking = snapshot.isFetching || auth.isFetching || backend.isFetching || browser.isFetching;
  const getServiceResult = (id: PlatformService): { status: ProbeResult['status'] | 'Checking'; detail?: string; checkedAt?: number } | undefined => {
    if (id === 'maps') {
      if (browser.isPending || backend.isPending) return { status: 'Checking' } as const;
      const map = browser.isError ? undefined : browser.data?.maps;
      const location = backend.isError ? undefined : backend.data?.location;
      const passes = Number(map?.status === 'Passed') + Number(location?.status === 'Passed');
      return {
        status: passes === 2 ? 'Passed' : passes === 1 ? 'Limited' : 'Unavailable',
        detail: `${map?.detail ?? 'Mapbox check could not run.'} ${location?.detail ?? 'Geocoder status could not be checked.'}`,
        checkedAt: Math.max(browser.errorUpdatedAt, backend.errorUpdatedAt, map?.checkedAt ?? 0, location?.checkedAt ?? 0),
      } as const;
    }
    const clientCheck = id === 'realtime' || id === 'video';
    const query = clientCheck ? browser : backend;
    if (query.isPending) return { status: 'Checking' } as const;
    if (query.isError) return {
      status: 'Unavailable',
      detail: clientCheck ? 'The browser checks could not run.' : backend.error?.message,
      checkedAt: query.errorUpdatedAt,
    } as const;
    return id === 'realtime' || id === 'video' ? browser.data?.[id] : backend.data?.[id];
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Platform health</h1>
          <p className="text-sm text-muted-foreground">Service checks refresh every minute while this page is visible.</p>
        </div>
        <Button variant="outline" className="h-11 bg-card" disabled={checking} onClick={() => {
          void snapshot.refetch();
          void auth.refetch();
          void backend.refetch();
          void browser.refetch();
        }}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
          {checking ? 'Checking…' : 'Run checks'}
        </Button>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-2 xl:gap-6">
      <Card>
        <CardHeader><CardTitle className="text-lg">Session checks</CardTitle></CardHeader>
        <CardContent>
          <ul className="divide-y" aria-live="polite">
            <CheckRow
              label="Admin database request"
              status={snapshot.isFetching ? 'Checking' : snapshot.isSuccess ? 'Passed' : 'Unavailable'}
              detail={snapshot.isSuccess
                ? `Operations data returned at ${snapshot.data.checkedAt.toLocaleString()}`
                : snapshot.isError ? 'The operations data request failed.' : undefined}
            />
            <CheckRow
              label="Authentication session"
              status={auth.isFetching ? 'Checking' : auth.isSuccess ? 'Passed' : 'Unavailable'}
              detail={auth.isSuccess ? `Account verified at ${new Date(auth.data).toLocaleString()}`
                : auth.isError ? 'The current account could not be verified.' : undefined}
            />
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">Live service checks</CardTitle></CardHeader>
        <CardContent>
          <ul className="divide-y">
            {services.map(([id, label]) => {
              const result = getServiceResult(id);
              return <CheckRow key={id} label={label} status={result?.status ?? 'Checking'}
                detail={result?.detail} checkedAt={result?.checkedAt} />;
            })}
          </ul>
          {adminRole === 'super_admin' && (
            <Link to="/admin/wallet" className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
              View stored payment checks <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          )}
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
