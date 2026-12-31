'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildCommandReply,
  encodeBsonDocument,
  encodeOpMsgResponse,
  parseWireMessage,
} = require('../lib/protocol');

function commandFrame(command, requestId = 41) {
  const bson = encodeBsonDocument({ [command]: 1, $db: 'admin' });
  const frame = Buffer.alloc(21 + bson.length);
  frame.writeInt32LE(frame.length, 0);
  frame.writeInt32LE(requestId, 4);
  frame.writeInt32LE(0, 8);
  frame.writeInt32LE(2013, 12);
  frame.writeUInt32LE(0, 16);
  frame[20] = 0;
  bson.copy(frame, 21);
  return frame;
}

test('parses a bounded OP_MSG command without exposing its body', () => {
  const parsed = parseWireMessage(commandFrame('hello', 91));
  assert.deepEqual(parsed, { requestId: 91, opcode: 2013, flags: 0, command: 'hello' });
});

test('builds handshake, ping, and deny-by-default replies', () => {
  assert.equal(buildCommandReply('hello').isWritablePrimary, true);
  assert.equal(buildCommandReply('ping').ok, 1);
  const denied = buildCommandReply('saslstart');
  assert.equal(denied.ok, 0);
  assert.equal(denied.code, 13);
  assert.equal(denied.codeName, 'Unauthorized');
});

test('encodes response identifiers and OP_MSG framing correctly', () => {
  const response = encodeOpMsgResponse({ ok: 1 }, 91, 17);
  assert.equal(response.readInt32LE(0), response.length);
  assert.equal(response.readInt32LE(4), 17);
  assert.equal(response.readInt32LE(8), 91);
  assert.equal(response.readInt32LE(12), 2013);
  assert.equal(parseWireMessage(response).command, 'ok');
});

test('rejects malformed lengths, unsupported opcodes, and unknown required flags', () => {
  const invalidLength = commandFrame('ping');
  invalidLength.writeInt32LE(10, 0);
  assert.throws(() => parseWireMessage(invalidLength), { code: 'frame_length_mismatch' });

  const legacy = commandFrame('ping');
  legacy.writeInt32LE(2004, 12);
  assert.throws(() => parseWireMessage(legacy), { code: 'unsupported_opcode' });

  const unknownFlags = commandFrame('ping');
  unknownFlags.writeUInt32LE(0x4, 16);
  assert.throws(() => parseWireMessage(unknownFlags), { code: 'unknown_required_flag' });
});

test('rejects oversized BSON documents and malformed command names', () => {
  const malformed = commandFrame('ping');
  malformed.writeInt32LE(0x7fffffff, 21);
  assert.throws(() => parseWireMessage(malformed), { code: 'invalid_bson_length' });

  const invalidName = commandFrame('ping');
  invalidName[26] = 0xff;
  assert.throws(() => parseWireMessage(invalidName), { code: 'invalid_command_name' });
});
