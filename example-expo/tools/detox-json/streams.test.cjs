const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { once } = require('node:events');
const test = require('node:test');
const DetoxJSONLParser = require('detox/src/logger/utils/streams/DetoxJSONLParser');
const fromBunyamin = createRequire(require.resolve('bunyamin'));

test('Detox streams split UTF-8 JSON lines and the final unterminated record', async () => {
  const { readable, writable } = new DetoxJSONLParser(console).createTransformer();
  const records = Array.fromAsync(readable);
  const data = Buffer.from('{"id":"ø"}\n\n{"id":2}');
  const split = data.indexOf('ø') + 1;
  writable.write(data.subarray(0, split));
  writable.end(data.subarray(split));
  assert.deepEqual(await records, [{ key: 0, value: { id: 'ø' } }, { key: 1, value: { id: 2 } }]);
});

test('malformed JSON lines reach the Detox error handler', async () => {
  const errors = [];
  const { readable, writable } = new DetoxJSONLParser({ debug: ({ err }) => errors.push(err) }).createTransformer();
  const ended = once(readable.resume(), 'end');
  writable.end('invalid\n');
  await ended;
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof SyntaxError);
});

test('bunyamin receives indexed records from a streamed JSON array', async () => {
  const stream = fromBunyamin('stream-json/streamers/StreamArray.js').withParser();
  const records = Array.fromAsync(stream);
  stream.write('[{"nested":');
  stream.end('[true]},null]');
  assert.deepEqual(await records, [{ key: 0, value: { nested: [true] } }, { key: 1, value: null }]);
});
