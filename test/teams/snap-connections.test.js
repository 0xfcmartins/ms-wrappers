const test = require('node:test');
const assert = require('node:assert/strict');
const {findMissingPlugs, connectCommands} = require('../../src/main/snapConnections');

const checker = (states) => async (plug) => states[plug];

test('reports only plugs that are known to be disconnected', async () => {
  const missing = await findMissingPlugs(
    ['camera', 'audio-record'],
    checker({'camera': false, 'audio-record': true})
  );
  assert.deepEqual(missing, ['camera']);
});

test('unknown state never produces a warning (fail-safe)', async () => {
  const missing = await findMissingPlugs(
    ['camera', 'audio-record'],
    checker({'camera': null, 'audio-record': null})
  );
  assert.deepEqual(missing, []);
});

test('dismissed plugs are not reported again', async () => {
  const missing = await findMissingPlugs(
    ['camera', 'audio-record'],
    checker({'camera': false, 'audio-record': false}),
    ['camera']
  );
  assert.deepEqual(missing, ['audio-record']);
});

test('builds one snap connect command per missing plug', () => {
  assert.equal(
    connectCommands('teams-ew', ['camera', 'audio-record']),
    'sudo snap connect teams-ew:camera\nsudo snap connect teams-ew:audio-record'
  );
});
