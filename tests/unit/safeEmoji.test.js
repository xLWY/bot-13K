import test from 'node:test';
import assert from 'node:assert/strict';
import { safeEmoji } from '../../src/utils/safeEmoji.js';

test('safeEmoji accepts real unicode emoji and custom emoji', () => {
  for (const emoji of ['🎫', '✅', '🔒', '🗑️', '↩️', '⭐', '👍', '👎', '😐', '😡', '🙋', '🇫🇷', '1️⃣', '👨‍👩‍👧‍👦', '<:support:123456789012345678>', '<a:support:123456789012345678>', '<:super_long_emoji_name_here_123:123456789012345678>']) {
    assert.equal(safeEmoji(emoji), emoji);
  }
});

test('safeEmoji replaces invalid or corrupted emoji with the fallback', () => {
  for (const emoji of ['', '?', '??', 'Support', 'a🎫', '🎫?', '🎫🎫', '\uFFFD', 'x'.repeat(101)]) {
    assert.equal(safeEmoji(emoji, '🎫'), '🎫');
  }
});

test('safeEmoji uses the fallback for nullish values', () => {
  assert.equal(safeEmoji(undefined), '🎫');
  assert.equal(safeEmoji(null, '✅'), '✅');
});
