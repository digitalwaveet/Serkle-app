import { del, get, keys, set } from 'idb-keyval';
import type { Post } from '@/data/mock';
import { FEED_MEDIA_CACHE } from '@/lib/feedCacheConfig';
import { imageObject } from '@/lib/imageAsset';
import { imageStorageOrigin, resolveStoredImagePreview } from '@/lib/imageStorage';

const SNAPSHOT_VERSION = 1;
const SNAPSHOT_PREFIX = 'serkle-feed-snapshot';
const SNAPSHOT_MAX_AGE = 1000 * 60 * 60 * 24 * 7;
const MAX_CACHED_POSTS = 10;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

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

function isPhoto(post: Post, url: string) {
  return post.post_type !== 'pdf' &&
    !/\.(?:mp4|webm|mov|ogg|m3u8|m4v|pdf)(?:[?#]|$)/i.test(url) &&
    (post.post_type !== 'video' || url === post.thumbnailUrl);
}

function feedImageKey(reference: string) {
  const object = imageObject(reference, imageStorageOrigin());
  const key = new URL('/__serkle_cached_feed_image', window.location.origin);
  key.searchParams.set('image', object ? `${object.bucket}:${object.path}` : reference);
  return { object, key: key.href };
}

export async function restoreFeedImages(posts: Post[]) {
  const localUrls = new Map<string, string>();
  const release = () => localUrls.forEach(url => URL.revokeObjectURL(url));
  try {
    if (!posts.length || !('caches' in window)) return { posts, release };
    const cache = await caches.open(FEED_MEDIA_CACHE);
    await Promise.allSettled(mediaUrls(posts).images.map(async url => {
      const response = await cache.match(feedImageKey(url).key) ?? await cache.match(url);
      if (!response?.headers.get('content-type')?.startsWith('image/')) return;
      const blob = await response.blob();
      if (blob.size && blob.size <= MAX_IMAGE_BYTES) localUrls.set(url, URL.createObjectURL(blob));
    }));
  } catch {
    // Keep the original URLs when local storage isn't available.
  }
  return {
    release,
    posts: posts.map(post => ({
      ...post,
      media: post.media && {
        ...post.media,
        url: post.media.url && (localUrls.get(post.media.url) ?? post.media.url),
        urls: post.media.urls?.map(url => localUrls.get(url) ?? url),
      },
      thumbnailUrl: post.thumbnailUrl && (localUrls.get(post.thumbnailUrl) ?? post.thumbnailUrl),
    })),
  };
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
      if (isPhoto(post, url)) {
        images.push(url);
      } else if (post.post_type === 'video' || /\.(?:mp4|webm|mov|ogg|m4v)(?:[?#]|$)/i.test(url)) {
        videos.push(url);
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

async function cacheFeedImage(cache: Cache, reference: string) {
  try {
    const { object, key } = feedImageKey(reference);
    const existing = await cache.match(key);
    if (existing?.headers.get('content-type')?.startsWith('image/')) return;
    const preview = object && await resolveStoredImagePreview(reference, object, 'display');
    const url = preview ? preview.url : reference;
    if (!url) return;
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20000) });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/') ||
        Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
      await response.body?.cancel();
      return;
    }
    const blob = await response.blob();
    if (blob.size && blob.size <= MAX_IMAGE_BYTES) {
      await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type } }));
    }
  } catch {
    // A failed preview does not prevent the rest of the feed from being saved.
  }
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
      ...images.map((url) => cacheFeedImage(cache, url)),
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
