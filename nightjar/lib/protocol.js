'use strict';

const OP_MSG = 2013;
const CHECKSUM_PRESENT = 0x1;
const MORE_TO_COME = 0x2;
const MAX_DEFAULT_MESSAGE_BYTES = 1024 * 1024;

function protocolError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function readFirstBsonKey(buffer, start, limit) {
  if (start + 5 > limit) throw protocolError('truncated_bson');
  const documentLength = buffer.readInt32LE(start);
  const documentEnd = start + documentLength;
  if (documentLength < 5 || documentEnd > limit || buffer[documentEnd - 1] !== 0) {
    throw protocolError('invalid_bson_length');
  }
  const type = buffer[start + 4];
  if (type === 0) throw protocolError('empty_command_document');
  const keyStart = start + 5;
  const keyEnd = buffer.indexOf(0, keyStart);
  if (keyEnd < keyStart || keyEnd >= documentEnd - 1) throw protocolError('invalid_bson_key');
  const key = buffer.toString('utf8', keyStart, keyEnd);
  if (!/^[A-Za-z][A-Za-z0-9_.$-]{0,127}$/.test(key)) throw protocolError('invalid_command_name');
  return { command: key.toLowerCase(), documentEnd };
}

function parseWireMessage(frame, maxMessageBytes = MAX_DEFAULT_MESSAGE_BYTES) {
  if (!Buffer.isBuffer(frame) || frame.length < 16 || frame.length > maxMessageBytes) {
    throw protocolError('invalid_frame_length');
  }
  const messageLength = frame.readInt32LE(0);
  if (messageLength !== frame.length) throw protocolError('frame_length_mismatch');
  const requestId = frame.readInt32LE(4);
  const opcode = frame.readInt32LE(12);
  if (opcode !== OP_MSG) throw protocolError('unsupported_opcode');
  if (frame.length < 21) throw protocolError('truncated_op_msg');

  const flags = frame.readUInt32LE(16);
  // Bits 2–15 are required flags. Reject unknown required bits, but ignore
  // optional high bits as required for forward-compatible OP_MSG handling.
  if ((flags & 0x0000fffc) !== 0) throw protocolError('unknown_required_flag');
  const checksumLength = (flags & CHECKSUM_PRESENT) !== 0 ? 4 : 0;
  const sectionsEnd = frame.length - checksumLength;
  if (sectionsEnd < 21) throw protocolError('truncated_op_msg');

  let cursor = 20;
  let command = null;
  while (cursor < sectionsEnd) {
    const kind = frame[cursor];
    cursor += 1;
    if (kind === 0) {
      if (command !== null) throw protocolError('duplicate_body_section');
      const parsed = readFirstBsonKey(frame, cursor, sectionsEnd);
      command = parsed.command;
      cursor = parsed.documentEnd;
    } else if (kind === 1) {
      const sectionStart = cursor;
      if (cursor + 4 > sectionsEnd) throw protocolError('truncated_document_sequence');
      const sectionLength = frame.readInt32LE(cursor);
      if (sectionLength < 5 || sectionStart + sectionLength > sectionsEnd) {
        throw protocolError('invalid_document_sequence');
      }
      cursor = sectionStart + sectionLength;
    } else {
      throw protocolError('unsupported_section_kind');
    }
  }

  if (command === null) throw protocolError('missing_body_section');
  return { requestId, opcode, flags, command };
}

function cstring(value) {
  const text = String(value);
  if (text.includes('\0')) throw protocolError('invalid_bson_field_name');
  return Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])]);
}

function encodeBsonDocument(document) {
  const elements = [];
  for (const [key, value] of Object.entries(document)) {
    const name = cstring(key);
    let type;
    let encoded;
    if (typeof value === 'string') {
      type = 0x02;
      const text = Buffer.from(value, 'utf8');
      const length = Buffer.alloc(4);
      length.writeInt32LE(text.length + 1, 0);
      encoded = Buffer.concat([length, text, Buffer.from([0])]);
    } else if (typeof value === 'boolean') {
      type = 0x08;
      encoded = Buffer.from([value ? 1 : 0]);
    } else if (value instanceof Date) {
      type = 0x09;
      encoded = Buffer.alloc(8);
      encoded.writeBigInt64LE(BigInt(value.getTime()), 0);
    } else if (value === null) {
      type = 0x0a;
      encoded = Buffer.alloc(0);
    } else if (typeof value === 'number' && Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
      type = 0x10;
      encoded = Buffer.alloc(4);
      encoded.writeInt32LE(value, 0);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      type = 0x01;
      encoded = Buffer.alloc(8);
      encoded.writeDoubleLE(value, 0);
    } else {
      throw protocolError('unsupported_bson_value');
    }
    elements.push(Buffer.concat([Buffer.from([type]), name, encoded]));
  }
  const body = Buffer.concat(elements);
  const result = Buffer.alloc(4 + body.length + 1);
  result.writeInt32LE(result.length, 0);
  body.copy(result, 4);
  result[result.length - 1] = 0;
  return result;
}

function encodeOpMsgResponse(document, responseTo, requestId) {
  const bson = encodeBsonDocument(document);
  const frame = Buffer.alloc(16 + 4 + 1 + bson.length);
  frame.writeInt32LE(frame.length, 0);
  frame.writeInt32LE(requestId, 4);
  frame.writeInt32LE(responseTo, 8);
  frame.writeInt32LE(OP_MSG, 12);
  frame.writeUInt32LE(0, 16);
  frame[20] = 0;
  bson.copy(frame, 21);
  return frame;
}

function buildCommandReply(command, connectionId = 1) {
  if (command === 'hello' || command === 'ismaster') {
    return {
      ok: 1,
      isWritablePrimary: true,
      ismaster: true,
      helloOk: true,
      minWireVersion: 0,
      maxWireVersion: 25,
      maxBsonObjectSize: 16 * 1024 * 1024,
      maxMessageSizeBytes: 48 * 1024 * 1024,
      maxWriteBatchSize: 100_000,
      connectionId,
      localTime: new Date(),
    };
  }
  if (command === 'ping') return { ok: 1 };
  return {
    ok: 0,
    errmsg: 'Authentication and database commands are disabled on this decoy.',
    code: 13,
    codeName: 'Unauthorized',
  };
}

module.exports = {
  OP_MSG,
  MORE_TO_COME,
  buildCommandReply,
  encodeBsonDocument,
  encodeOpMsgResponse,
  parseWireMessage,
};
