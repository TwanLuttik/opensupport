const WINDOW_MS = 10 * 60 * 1000;

interface Bucket {
  hits: number[];
}

/** Counts requests per key inside a rolling window. Old hits fall out on their own. */
export class SlidingWindow {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly windowMs = WINDOW_MS) {}

  /**
   * Records one request when it fits. Returns whether it was allowed and how
   * many seconds remain until the oldest request in the window expires.
   */
  take(key: string, limit: number, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const bucket = this.buckets.get(key) ?? { hits: [] };
    const cutoff = now - this.windowMs;
    bucket.hits = bucket.hits.filter((hit) => hit > cutoff);
    if (bucket.hits.length >= limit) {
      this.buckets.set(key, bucket);
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.hits[0]! + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }
    bucket.hits.push(now);
    this.buckets.set(key, bucket);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** The address the visitor connected from, ignoring a spoofable forwarding header. */
export function clientAddress(req: { socket: { remoteAddress?: string | null } }): string {
  return req.socket.remoteAddress || "unknown";
}

/**
 * One TCP address may front every visitor (Railway's proxy). The address cap
 * is this many times the per-conversation limit, so it only stops one source
 * from opening endless chats. It is not the visitor's allowance.
 */
export const AI_ADDRESS_CAP_MULTIPLIER = 10;

/**
 * Records one AI reply against the conversation, then a wider per-address backstop.
 * A second question in the same chat uses the configured limit. A different chat
 * from the same socket does not share that bucket.
 */
export function takeAiAllowance(
  limits: SlidingWindow,
  input: { conversationId: string; address: string; limit: number; now?: number },
): { allowed: boolean; retryAfterSeconds: number } {
  const now = input.now ?? Date.now();
  const byConversation = limits.take(`conversation:${input.conversationId}`, input.limit, now);
  if (!byConversation.allowed) return byConversation;
  const byAddress = limits.take(`address:${input.address || "unknown"}`, input.limit * AI_ADDRESS_CAP_MULTIPLIER, now);
  return byAddress.allowed ? { allowed: true, retryAfterSeconds: 0 } : byAddress;
}
