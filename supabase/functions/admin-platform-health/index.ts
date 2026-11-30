import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.75.0';
import { importPKCS8, SignJWT } from 'npm:jose@^6';
import { AFROMESSAGE_ENDPOINT, isAfroMessageSuccess } from '../_shared/afroMessage.ts';
import { chapaConfiguration, isChapaMode } from '../_shared/chapaConfiguration.ts';
import { runHealthProbe, type ServerHealthChecks } from '../_shared/platformHealth.ts';
import { verifySmtpConnection } from '../_shared/smtpMailer.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const env = (name: string) => Deno.env.get(name)?.trim();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

const db = createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: (input, init) => {
      const deadline = AbortSignal.timeout(8_000);
      return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
    },
  },
});

async function checkStorage(signal: AbortSignal) {
  const { error } = await db.storage.from('post-media').list('platform-health', { limit: 1 });
  if (error) throw error;
  const path = env('HEALTH_STORAGE_CANARY_PATH');
  if (!path) {
    return { status: 'Limited', detail: 'Post media storage responded. Set a public media canary to verify downloads.' } as const;
  }
  const { data } = db.storage.from('post-media').getPublicUrl(path);
  const response = await fetch(data.publicUrl, { headers: { Range: 'bytes=0-0' }, signal });
  if (!response.ok) throw new Error('Media download failed');
  const reader = response.body?.getReader();
  const chunk = await reader?.read();
  await reader?.cancel();
  if (!chunk?.value?.byteLength) throw new Error('Empty media canary');
  return { status: 'Passed', detail: 'Post media storage responded and its public test file returned data.' } as const;
}

async function checkSms(signal: AbortSignal) {
  const token = env('AFROMESSAGE_API_TOKEN');
  if (!token || !env('AFROMESSAGE_SENDER_NAME') || !env('AFROMESSAGE_IDENTIFIER_ID') || !env('SEND_SMS_HOOK_SECRET')) {
    return { status: 'Unavailable', detail: 'SMS hook or provider configuration is missing.' } as const;
  }
  const response = await fetch(new URL('balance', AFROMESSAGE_ENDPOINT), {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal,
    redirect: 'error',
  });
  if (!isAfroMessageSuccess(response.ok, await response.json())) {
    return { status: 'Unavailable', detail: `AfroMessage rejected its account check (HTTP ${response.status}).` } as const;
  }
  return { status: 'Limited', detail: 'AfroMessage accepted the account check. Handset delivery was not verified.' } as const;
}

async function checkPayments(signal: AbortSignal) {
  const config = chapaConfiguration(env);
  const { data: override, error } = await db.rpc('get_chapa_mode_override').abortSignal(signal);
  if (error || (override != null && !isChapaMode(override))) {
    return { status: 'Unavailable', detail: 'The active Chapa mode could not be read.' } as const;
  }
  const mode = isChapaMode(override) ? override : config.defaultMode;
  const key = config.keys[mode];
  if (!key) return { status: 'Unavailable', detail: `The active Chapa ${mode} mode has no usable API key.` } as const;

  const [provider, webhook] = await Promise.all([
    fetch('https://api.chapa.co/v1/banks', {
      headers: { Authorization: `Bearer ${key}` }, signal, redirect: 'error',
    }).then(async (response) => response.ok && Array.isArray((await response.json())?.data)).catch(() => false),
    db.from('chapa_webhook_deliveries')
      .select('received_at,processed_at')
      .eq('mode', mode)
      .order('received_at', { ascending: false })
      .limit(1)
      .abortSignal(signal)
      .maybeSingle(),
  ]);
  const record = webhook.data;
  let webhookDetail = 'No webhook delivery has been recorded in this mode.';
  if (!env('CHAPA_WEBHOOK_SECRET')) webhookDetail = 'The webhook secret is missing.';
  else if (webhook.error) webhookDetail = 'Webhook history could not be read.';
  else if (record?.processed_at) webhookDetail = `Latest webhook processed at ${new Date(record.processed_at).toISOString()}.`;
  else if (record?.received_at) webhookDetail = `Latest webhook arrived at ${new Date(record.received_at).toISOString()} and is still unprocessed.`;

  return {
    status: provider && env('CHAPA_WEBHOOK_SECRET') ? 'Limited' : 'Unavailable',
    detail: `Chapa ${mode} API ${provider ? 'accepted the bank-list request' : 'failed the bank-list request'}. ${webhookDetail}`,
  } as const;
}

async function checkLocation(signal: AbortSignal) {
  const response = await fetch('https://nominatim.openstreetmap.org/status?format=json', {
    headers: { 'User-Agent': 'Serkle Platform Health (https://serkle-app-five.vercel.app)' },
    signal,
  });
  if (!response.ok || (await response.json())?.status !== 0) throw new Error('Geocoder status failed');
  return { status: 'Passed', detail: 'OpenStreetMap geocoder reports healthy.' } as const;
}

async function checkVapid(publicKey: string, privateKey: string) {
  const point = Uint8Array.from(atob(publicKey.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
  if (point.length !== 65 || point[0] !== 4) throw new Error('Invalid public key');
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const pair = { kty: 'EC', crv: 'P-256', x: encode(point.slice(1, 33)), y: encode(point.slice(33)) };
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const [signer, verifier] = await Promise.all([
    crypto.subtle.importKey('jwk', { ...pair, d: privateKey.replace(/=+$/, '') }, algorithm, false, ['sign']),
    crypto.subtle.importKey('jwk', pair, algorithm, false, ['verify']),
  ]);
  const challenge = new TextEncoder().encode('Serkle platform health');
  const signature = await crypto.subtle.sign(signatureAlgorithm, signer, challenge);
  return crypto.subtle.verify(signatureAlgorithm, verifier, signature, challenge);
}

async function checkFirebase(account: string, signal: AbortSignal) {
  const { client_email: email, private_key: key } = JSON.parse(account);
  const endpoint = 'https://oauth2.googleapis.com/token';
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(email)
    .setAudience(endpoint)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(await importPKCS8(key, 'RS256'));
  const response = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal,
    redirect: 'error',
  });
  return response.ok && typeof (await response.json())?.access_token === 'string';
}

async function checkPush(signal: AbortSignal) {
  const publicKey = env('VAPID_PUBLIC_KEY');
  const privateKey = env('VAPID_PRIVATE_KEY');
  const account = env('FIREBASE_SERVICE_ACCOUNT_KEY');
  const web = publicKey && privateKey;
  const native = account && env('FIREBASE_PROJECT_ID');
  const [webOk, firebaseOk] = await Promise.all([
    publicKey && privateKey ? checkVapid(publicKey, privateKey).catch(() => false) : false,
    account && native ? checkFirebase(account, signal).catch(() => false) : false,
  ]);
  const webDetail = web ? (webOk ? 'signing key pair verified' : 'signing key check failed') : 'credentials missing';
  const firebaseDetail = native ? (firebaseOk ? 'credentials accepted by Google' : 'authentication failed') : 'credentials missing';
  return {
    status: webOk || firebaseOk ? 'Limited' : 'Unavailable',
    detail: `Web Push ${webDetail}. Firebase ${firebaseDetail}. Device delivery was not verified.`,
  } as const;
}

async function collectChecks(): Promise<ServerHealthChecks> {
  const [storage, smtp, sms, push, payments, location] = await Promise.all([
    runHealthProbe(checkStorage, 'Post media storage or its public test file could not be reached.'),
    runHealthProbe(async () => {
      await verifySmtpConnection();
      return { status: 'Limited', detail: 'The Edge Function connected and authenticated to notification SMTP.' };
    }, 'The Edge Function could not verify notification SMTP.'),
    runHealthProbe(checkSms, 'The AfroMessage account check failed.'),
    runHealthProbe(checkPush, 'Push configuration could not be checked.'),
    runHealthProbe(checkPayments, 'The Chapa API or webhook history check failed.'),
    runHealthProbe(checkLocation, 'The OpenStreetMap geocoder status check failed.'),
  ]);
  return {
    storage,
    messaging: {
      status: smtp.status === 'Unavailable' && sms.status === 'Unavailable' ? 'Unavailable' : 'Limited',
      detail: `${smtp.detail} ${sms.detail} Sign-in email and inbox delivery need a separate delivery test.`,
      checkedAt: Math.max(smtp.checkedAt, sms.checkedAt),
      elapsedMs: Math.max(smtp.elapsedMs, sms.elapsedMs),
    },
    edge: { status: 'Passed', detail: 'The admin health Edge Function authenticated and executed this request.', checkedAt: Date.now(), elapsedMs: 0 },
    push,
    payments,
    location,
  };
}

let pendingChecks: Promise<ServerHealthChecks> | undefined;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') || '')?.[1];
  if (!token) return json({ error: 'Authentication required' }, 401);
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return json({ error: 'Authentication required' }, 401);
  const roles = await db.from('user_roles').select('role').eq('user_id', data.user.id).in('role', ['admin', 'super_admin']);
  if (roles.error) return json({ error: 'Admin role lookup failed' }, 503);
  if (!roles.data.length) return json({ error: 'Admin access required' }, 403);
  pendingChecks ??= collectChecks().finally(() => { pendingChecks = undefined; });
  return json(await pendingChecks);
});
