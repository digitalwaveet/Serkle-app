import { supabase } from '@/integrations/supabase/client';
import { runHealthProbe, type ProbeResult, type ServerHealthChecks } from '../../supabase/functions/_shared/platformHealth';

const serverChecks = ['storage', 'edge', 'messaging', 'push', 'payments', 'location'] as const;

export async function checkPlatformServices(signal: AbortSignal): Promise<ServerHealthChecks> {
  const { data, error } = await supabase.functions.invoke<ServerHealthChecks>('admin-platform-health', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (error?.context instanceof Response && error.context.status === 404) {
    throw new Error('The admin health Edge Function is not deployed in this environment.');
  }
  if (error || !data) throw new Error('The admin health function did not return results.');
  for (const id of serverChecks) {
    const result = data[id];
    if (!result || !['Passed', 'Limited', 'Unavailable'].includes(result.status) ||
        typeof result.detail !== 'string' || !Number.isFinite(result.checkedAt) || !Number.isFinite(result.elapsedMs)) {
      throw new Error('The admin health function returned an invalid result.');
    }
  }
  return data;
}

async function realtimeRoundTrip(signal: AbortSignal) {
  const nonce = crypto.randomUUID();
  const channel = supabase.channel(`platform-health-${nonce}`, { config: { broadcast: { self: true } } });
  try {
    await new Promise<void>((resolve, reject) => {
      channel.on('broadcast', { event: 'health' }, ({ payload }) => {
        if (payload?.nonce === nonce) resolve();
      });
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void channel.send({ type: 'broadcast', event: 'health', payload: { nonce } })
            .then((result) => { if (result !== 'ok') reject(new Error('Broadcast failed')); }, reject);
        } else {
          reject(new Error(status));
        }
      });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return { status: 'Passed', detail: 'This browser subscribed and received its test broadcast over Supabase Realtime.' } as const;
  } finally {
    void supabase.removeChannel(channel).catch(() => undefined);
  }
}

async function mapStyle(signal: AbortSignal) {
  const { data, error } = await supabase.functions.invoke<{ token: string }>('get-mapbox-token', { signal });
  if (error || !data?.token) throw new Error('Mapbox token unavailable');
  const url = new URL('https://api.mapbox.com/styles/v1/mapbox/streets-v12');
  url.searchParams.set('access_token', data.token);
  const response = await fetch(url, { signal });
  if (!response.ok || !Array.isArray((await response.json())?.layers)) throw new Error('Map style unavailable');
  return { status: 'Passed', detail: 'This browser loaded the Mapbox style used by Serkle maps.' } as const;
}

async function webRtcVideo(signal: AbortSignal) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const context = canvas.getContext('2d');
  if (!context || !canvas.captureStream || !window.RTCPeerConnection) {
    return { status: 'Limited', detail: 'This browser cannot run the synthetic WebRTC video check.' } as const;
  }

  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  const stream = canvas.captureStream(8);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  let paint: ReturnType<typeof setInterval> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    clearInterval(paint);
    clearInterval(poll);
    video.pause();
    video.srcObject = null;
    stream.getTracks().forEach((track) => track.stop());
    sender.close();
    receiver.close();
  };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    const pending: Array<() => Promise<void>> = [];
    let ready = false;
    const shareIce = (target: RTCPeerConnection) => ({ candidate }: RTCPeerConnectionIceEvent) => {
      if (!candidate) return;
      const add = () => target.addIceCandidate(candidate).catch(() => undefined);
      if (ready) void add();
      else pending.push(add);
    };
    sender.onicecandidate = shareIce(receiver);
    receiver.onicecandidate = shareIce(sender);
    receiver.ontrack = ({ streams }) => {
      video.srcObject = streams[0];
      void video.play().catch(() => undefined);
    };
    stream.getVideoTracks().forEach((track) => sender.addTrack(track, stream));
    let bright = false;
    paint = setInterval(() => {
      bright = !bright;
      context.fillStyle = bright ? '#fff' : '#000';
      context.fillRect(0, 0, 16, 16);
    }, 125);

    await sender.setLocalDescription(await sender.createOffer());
    await receiver.setRemoteDescription(sender.localDescription!);
    await receiver.setLocalDescription(await receiver.createAnswer());
    await sender.setRemoteDescription(receiver.localDescription!);
    ready = true;
    await Promise.all(pending.map((add) => add()));

    if (signal.aborted) throw signal.reason;
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      poll = setInterval(() => {
        void receiver.getStats().then((reports) => {
          reports.forEach((report) => {
            if (report.type === 'inbound-rtp' && (report.kind ?? report.mediaType) === 'video' && report.framesReceived > 0) resolve();
          });
        }, reject);
      }, 250);
    });
    return { status: 'Limited', detail: 'A synthetic video frame reached a second WebRTC peer in this browser. Remote viewer delivery was not tested.' } as const;
  } finally {
    signal.removeEventListener('abort', cleanup);
    if (!signal.aborted) cleanup();
  }
}

export async function checkBrowserServices(): Promise<Record<'realtime' | 'maps' | 'video', ProbeResult>> {
  const [realtime, maps, video] = await Promise.all([
    runHealthProbe(realtimeRoundTrip, 'This browser could not complete a Realtime broadcast.'),
    runHealthProbe(mapStyle, 'This browser could not load the Mapbox style.'),
    runHealthProbe(webRtcVideo, 'This browser could not complete the WebRTC video check.'),
  ]);
  return { realtime, maps, video };
}
