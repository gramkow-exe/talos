// Finds the video-call link of an event (Zoom, Google Meet, Microsoft Teams, Webex).

const PATTERNS = [
  /https?:\/\/(?:[\w-]+\.)*zoom\.us\/(?:j|my|s|w|wc)\/[^\s<>"'\])]+/i,
  /https?:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?[^\s<>"'\])]*)?/i,
  /https?:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s<>"'\])]+/i,
  /https?:\/\/(?:[\w-]+\.)*webex\.com\/[^\s<>"'\])]+/i,
];

/** First meeting URL found in the given texts (in order; within a text, the earliest match wins). */
export function extractMeetingUrl(...texts: (string | null | undefined)[]): string | null {
  for (const raw of texts) {
    if (!raw) continue;
    // Descriptions are often HTML (Google) — unescape the common entities first.
    const text = raw.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    let best: { i: number; url: string } | null = null;
    for (const re of PATTERNS) {
      const m = re.exec(text);
      if (m && (!best || m.index < best.i)) best = { i: m.index, url: m[0] };
    }
    if (best) return best.url.replace(/[.,;:!?]+$/, '');
  }
  return null;
}
