'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { withPin } = require('../scripts/bump.js');

const SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const VALUES = `ingress:
  enabled: true
app-template:
  controllers:
    main:
      containers:
        app:
          image:
            repository: factory/demo
            tag: ${'c'.repeat(40)}@sha256:${'d'.repeat(64)}
`;

test('replaces the tag line only', () => {
  const after = withPin(VALUES, `${SHA}@${DIGEST}`);
  const changed = after.split('\n').filter((line, i) => line !== VALUES.split('\n')[i]);
  assert.deepStrictEqual(changed, [`            tag: ${SHA}@${DIGEST}`]);
});

test('is a no-op for the same pin', () => {
  const pinned = withPin(VALUES, `${SHA}@${DIGEST}`);
  assert.strictEqual(withPin(pinned, `${SHA}@${DIGEST}`), pinned);
});

test('refuses a pin without a digest', () => {
  assert.throws(() => withPin(VALUES, SHA), /pin/);
});

test('refuses a short sha or a tag', () => {
  assert.throws(() => withPin(VALUES, `abc1234@${DIGEST}`), /pin/);
  assert.throws(() => withPin(VALUES, `latest@${DIGEST}`), /pin/);
});

test('refuses a file with no tag line', () => {
  assert.throws(() => withPin('image:\n  repository: x\n', `${SHA}@${DIGEST}`), /found 0/);
});

test('refuses a file with two tag lines', () => {
  assert.throws(() => withPin(`${VALUES}  sidecar:\n    tag: v1\n`, `${SHA}@${DIGEST}`), /found 2/);
});
