import { del, get, keys, set } from 'idb-keyval';
import type { Post } from '@/data/mock';
import { FEED_MEDIA_CACHE } from '@/lib/feedCacheConfig';

const SNAPSHOT_VERSION = 1;
const SNAPSHOT_PREFIX = 'serkle-feed-snapshot';
const SNAPSHOT_MAX_AGE = 1000 * 60 * 60 * 24 * 7;
const MAX_CACHED_POSTS = 10;

interface FeedSnapshot {
  version: number;
  savedAt: number;
  posts: Post[];
}

const snapshotKey = (viewerId?: string) =>
  `${SNAPSHOT_PREFIX}:${viewerId || 'anonymous'}`;

export async function readFeedSnapshot(viewerId?: string): Promise<Post[]> {
  try {
    const snapshot = await get<FeedSnapshot>(snapshotKey(viewerId));
    if (
      !snapshot ||
      snapshot.version !== SNAPSHOT_VERSION ||
      !Array.isArray(snapshot.posts) ||
      Date.now() - snapshot.savedAt > SNAPSHOT_MAX_AGE
    ) {
      return [];
    }
    return snapshot.posts;
  } catch {
    return [];
  }
}

function mediaUrls(posts: Post[]) {
  const images: string[] = [];
  const videos: string[] = [];

  for (const post of posts) {
    // Never make paid/protected content available beyond its server access check.
    const urls = [
      post.media?.url,
      ...(post.media?.urls || []),
    ].filter((url): url is string => /^https?:\/\//i.test(url || ''));
    if (post.thumbnailUrl && /^https?:\/\//i.test(post.thumbnailUrl)) images.push(post.thumbnailUrl);

    for (const url of urls) {
      if (post.post_type === 'video' || /\.(?:mp4|webm|mov|m4v)(?:\?|$)/i.test(url)) {
        videos.push(url);
      } else if (post.post_type !== 'pdf' && !/\.pdf(?:\?|$)/i.test(url)) {
        images.push(url);
      }
    }
  }

  return {
    images: [...new Set(images)].slice(0, 20),
    // A single recent video gives useful offline playback without silently
    // consuming a large amount of mobile data or device storage.
    videos: [...new Set(videos)].slice(0, 1),
  };
}

async function cacheResponse(cache: Cache, url: string, maxBytes: number) {
  if (await cache.match(url)) return;

  try {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) return;

    const contentLength = Number(response.headers.get('content-length'));
    // Unknown-size videos are deliberately skipped; images may use chunked
    // transfer and are still bounded by the small number of entries above.
    if ((contentLength && contentLength > maxBytes) || (!contentLength && maxBytes > 10_000_000)) {
      await response.body?.cancel();
      return;
    }

    await cache.put(url, response);
  } catch {
    // Offline, CORS-restricted, or storage-full: the text snapshot remains useful.
  }
}

async function prefetchFeedMedia(posts: Post[]) {
  if (!('caches' in window)) return;

  try {
    const cache = await caches.open(FEED_MEDIA_CACHE);
    const { images, videos } = mediaUrls(posts);
    await Promise.all([
      ...images.map((url) => cacheResponse(cache, url, 8 * 1024 * 1024)),
      ...videos.map((url) => cacheResponse(cache, url, 30 * 1024 * 1024)),
    ]);

    // Cache Storage has no automatic LRU for entries inserted by the window.
    // Keep the oldest-first cache bounded even on devices with ample quota.
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - 40)).map((key) => cache.delete(key)));
  } catch {
    // Cache Storage can be unavailable in private browsing or under quota pressure.
  }
}

export async function writeFeedSnapshot(posts: Post[], viewerId?: string) {
  // Public posts are safe to retain. Premium post payloads and their signed URLs
  // must always be re-authorized by the server on the next launch.
  const cacheablePosts = posts.filter((post) =>
    post.visibility === 'public' && !post.isPremium && !post.circleId
  ).slice(0, MAX_CACHED_POSTS);
  if (!cacheablePosts.length) {
    await clearFeedSnapshot(viewerId);
    return;
  }

  try {
    await set(snapshotKey(viewerId), {
      version: SNAPSHOT_VERSION,
      savedAt: Date.now(),
      posts: cacheablePosts,
    } satisfies FeedSnapshot);
  } catch {
    return;
  }

  void prefetchFeedMedia(cacheablePosts);
}

export async function clearFeedSnapshot(viewerId?: string) {
  try {
    await del(snapshotKey(viewerId));
  } catch {
    // Best-effort cleanup only.
  }
}

export async function clearAllFeedStorage() {
  try {
    const storedKeys = await keys();
    await Promise.all(
      storedKeys
        .filter((key): key is string => typeof key === 'string' && key.startsWith(`${SNAPSHOT_PREFIX}:`))
        .map((key) => del(key)),
    );
  } catch {
    // Continue to Cache Storage cleanup even if IndexedDB is unavailable.
  }

  try {
    if ('caches' in window) await caches.delete(FEED_MEDIA_CACHE);
  } catch {
    // Best-effort cleanup only.
  }
}
