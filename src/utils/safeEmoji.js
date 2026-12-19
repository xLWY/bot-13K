/**
 * Validate an emoji before passing it to a Discord component.
 *
 * Discord rejects invalid `emoji.name` values with `DiscordAPIError[50035]`
 * (`COMPONENT_INVALID_EMOJI`). Config values are user-supplied through modals,
 * so they must be sanitized at every boundary.
 */
const CUSTOM_EMOJI_RE = /^<a?:[A-Za-z0-9_]{2,32}:\d{10,20}>$/;
const UNICODE_EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]|[0-9#*]\uFE0F?\u20E3)+$/u;
const graphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

function isSingleGrapheme(value) {
  let count = 0;
  for (const _ of graphemeSegmenter.segment(value)) {
    count += 1;
    if (count > 1) return false;
  }
  return count === 1;
}

export function safeEmoji(value, fallback = '🎫') {
  const v = String(value ?? '').trim();
  if (!v) return fallback;
  if (v.length > 100 || /[\u0000-\u001F\uFFFD]/.test(v)) return fallback;
  if (CUSTOM_EMOJI_RE.test(v)) return v;
  if (UNICODE_EMOJI_RE.test(v) && isSingleGrapheme(v)) return v;
  return fallback;
}

export default safeEmoji;
