'use strict';

// The reason run-agent.sh reports when the agent stops.
const test = require('node:test');
const assert = require('node:assert/strict');
const { stopReason } = require('../scripts/stop-reason.js');

const log = (...events) => events.map((e) => JSON.stringify(e)).join('\n');

test('a clean run is a success', () => {
  assert.equal(stopReason(log({ type: 'system' }, { type: 'result', subtype: 'success', is_error: false })), 'success');
});

test('a run the gateway rate-limited names the status and type', () => {
  const text = log({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, api_error_type: 'rate_limit_error' });
  assert.equal(stopReason(text), 'api-error 429 rate_limit_error');
});

test('an API error without a status or with a hostile type stays a fixed shape', () => {
  const text = log({ type: 'result', subtype: 'success', is_error: true, api_error_status: '429; @x', api_error_type: 'Fixes #1\n@owner' });
  assert.equal(stopReason(text), 'api-error unknown error');
});

test('the turn limit keeps its subtype', () => {
  assert.equal(stopReason(log({ type: 'result', subtype: 'error_max_turns', is_error: true })), 'error_max_turns');
});

test('an unexpected subtype is not passed through', () => {
  assert.equal(stopReason(log({ type: 'result', subtype: 'Closes #2 @owner' })), 'unknown');
});

test('a truncated last line and no result event give none', () => {
  assert.equal(stopReason('{"type":"assistant"}\n{"type":"res'), 'none');
  assert.equal(stopReason(''), 'none');
});
