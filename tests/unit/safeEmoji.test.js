import test from 'node:test';
import assert from 'node:assert/strict';
import { safeEmoji, safeComponentEmoji } from '../../src/utils/safeEmoji.js';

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

test('safeComponentEmoji keeps only custom emojis available in the guild', () => {
  const guild = {
    emojis: {
      cache: new Map([
        ['123456789012345678', { id: '123456789012345678', name: 'support', animated: false }],
        ['987654321098765432', { id: '987654321098765432', name: 'party', animated: true }],
      ]),
    },
  };

  assert.equal(safeComponentEmoji('🎫', guild), '🎫');
  assert.equal(safeComponentEmoji('<:support:123456789012345678>', guild), '<:support:123456789012345678>');
  // Le nom et l'état animé réels du serveur sont utilisés (Discord rejette un nom différent).
  assert.equal(safeComponentEmoji('<a:partyyyy:987654321098765432>', guild), '<a:party:987654321098765432>');
  assert.equal(safeComponentEmoji('<:absent:111111111111111111>', guild), '🎫');
  assert.equal(safeComponentEmoji('<:support:123456789012345678>', null), '🎫');
});
