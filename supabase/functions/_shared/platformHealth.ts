export const platformServiceLabels = {
  realtime: 'Realtime updates',
  storage: 'Storage and media',
  edge: 'Edge Functions',
  messaging: 'Email and SMS delivery',
  push: 'Push delivery',
  payments: 'Payment provider and webhooks',
  maps: 'Maps and location services',
  video: 'Live video delivery',
} as const;

export type PlatformService = keyof typeof platformServiceLabels;
export type ProbeStatus = 'Passed' | 'Limited' | 'Unavailable';
export type ProbeResult = { status: ProbeStatus; detail: string; checkedAt: number; elapsedMs: number };
export type ServerHealthChecks = Record<'storage' | 'edge' | 'messaging' | 'push' | 'payments' | 'location', ProbeResult>;
type Outcome = Pick<ProbeResult, 'status' | 'detail'>;

export async function runHealthProbe(
  probe: (signal: AbortSignal) => Promise<Outcome>,
  failure: string,
): Promise<ProbeResult> {
  const started = performance.now();
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: Outcome;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Health check timed out'));
      }, 10_000);
    });
    result = await Promise.race([probe(signal), timeout]);
  } catch {
    result = { status: 'Unavailable', detail: signal.aborted ? `${failure} The check timed out.` : failure };
  } finally {
    clearTimeout(timer);
  }
  return { ...result, checkedAt: Date.now(), elapsedMs: Math.round(performance.now() - started) };
}
