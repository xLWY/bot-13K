import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCommandToken,
  commandSimilarity,
  resolveCommandFuzzy,
} from '../../src/utils/commandFuzzy.js';

test('normalizeCommandToken ignore la casse, les accents et les séparateurs', () => {
  assert.equal(normalizeCommandToken('  TickéT-Config_!  '), 'ticketconfig');
});

test('commandSimilarity reconnaît les blocs de mots inversés', () => {
  assert.equal(commandSimilarity('configticket', 'ticketconfig'), 0.99);
  assert.equal(commandSimilarity('TICKETCONFIG', 'ticket-config'), 1);
  assert.ok(commandSimilarity('tiketconfig', 'ticketconfig') > 0.9);
});

test('resolveCommandFuzzy corrige configticket vers ticketconfig', () => {
  const names = ['ticketconfig', 'ticket', 'config', 'ping', 'help'];
  assert.equal(resolveCommandFuzzy('configticket', names), 'ticketconfig');
  assert.equal(resolveCommandFuzzy('tiketconfig', names), 'ticketconfig');
  assert.equal(resolveCommandFuzzy('TICKET_CONFIG', names), 'ticketconfig');
});

test('resolveCommandFuzzy refuse une saisie trop courte ou trop éloignée', () => {
  const names = ['ticketconfig', 'ticket', 'config'];
  assert.equal(resolveCommandFuzzy('tic', names), null);
  assert.equal(resolveCommandFuzzy('bonjourmonde', names), null);
});

test('resolveCommandFuzzy ne devine pas quand deux commandes sont aussi proches', () => {
  assert.equal(resolveCommandFuzzy('abcdefgj', ['abcdefgh', 'abcdefgi']), null);
});
