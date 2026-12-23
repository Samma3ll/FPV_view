const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { sourceLoader, serialPort } = require('./load.cjs');
const encoder = new TextEncoder();

function summary(used = 10) {
  const payload = new Uint8Array(13);
  const view = new DataView(payload.buffer);
  payload[0] = 3;
  view.setUint32(1, 16, true);
  view.setUint32(5, 65536, true);
  view.setUint32(9, used, true);
  return payload;
}

async function fixture({ legacy = false, chunks, rejectIdentity = false, onCommand } = {}) {
  const sent = [];
  let msp;
  const port = serialPort((frame, controller) => {
    const cmd = frame[4] | frame[5] << 8;
    sent.push(cmd);
    if (onCommand?.(cmd, controller, msp)) return;
    const payloads = {
      1: new Uint8Array([0, 1, legacy ? 40 : 46]), 2: encoder.encode('BTFL'),
      3: new Uint8Array([4, 5, 2]), 4: new Uint8Array(), 10: encoder.encode('Test quad'), 70: summary(),
    };
    let payload = payloads[cmd];
    if (cmd === 71) {
      const address = new DataView(frame.buffer, frame.byteOffset + 8).getUint32(0, true);
      const data = chunks(address);
      payload = new Uint8Array((legacy ? 4 : 7) + data.length);
      const view = new DataView(payload.buffer);
      view.setUint32(0, address, true);
      if (!legacy) view.setUint16(4, data.length, true);
      payload.set(data, legacy ? 4 : 7);
    }
    const reply = msp.encodeMspV2(cmd, payload);
    reply[2] = rejectIdentity && [2, 3, 4, 10].includes(cmd) ? 33 : 62;
    // Feed fragmented frames, as real serial reads need not align to packets.
    controller.enqueue(reply.subarray(0, 7));
    controller.enqueue(reply.subarray(7));
  });
  msp = sourceLoader({}, {
    window: { isSecureContext: true }, navigator: { serial: { requestPort: async () => port } },
  })('bf-msp.ts');
  return { session: await msp.MspSession.connect(), sent };
}

test('connect serializes all identity queries and reads flash status', async () => {
  const { session, sent } = await fixture();
  try {
    assert.deepEqual(sent, [1, 2, 3, 4, 10, 70]);
    assert.equal(session.identity.fcVersion, '4.5.2');
    assert.equal(session.identity.craftName, 'Test quad');
    assert.equal(session.identity.dataflash.usedSize, 10);
  } finally { await session.close(); }
});

for (const ending of ['closed', 'error']) {
  test(`fails pending and future requests promptly when USB is ${ending}`, async () => {
    const { session } = await fixture({ onCommand(cmd, controller) {
      if (cmd !== 99) return false;
      if (ending === 'closed') controller.close();
      else controller.error(new Error('USB unplugged'));
      return true;
    } });
    try {
      await assert.rejects(session.request(99, undefined, 60_000), /disconnected|USB unplugged/);
      await assert.rejects(session.getDataflashSummary(), /disconnected|USB unplugged/);
    } finally { await session.close(); }
  });
}

test('disconnect during erase polling fails without waiting for the erase deadline', async () => {
  let erasing = false;
  const { session } = await fixture({ onCommand(cmd, controller, msp) {
    if (cmd === 72) {
      erasing = true;
      const ack = msp.encodeMspV2(cmd); ack[2] = 62;
      controller.enqueue(ack);
      return true;
    }
    if (erasing && cmd === 70) { controller.close(); return true; }
    return false;
  } });
  try { await assert.rejects(session.eraseDataflash(), /disconnected/); }
  finally { await session.close(); }
});

test('already cancelled erase sends no destructive command', async () => {
  const { session, sent } = await fixture();
  const abort = new AbortController(); abort.abort();
  try {
    await assert.rejects(session.eraseDataflash({ signal: abort.signal }), { name: 'AbortError' });
    assert.ok(!sent.includes(72));
  } finally { await session.close(); }
});

test('a late write rejection cannot clear the waiter for a retry of the same command', async () => {
  const msp = sourceLoader()('bf-msp.ts');
  const session = new msp.MspSession({ close: async () => {} });
  let rejectOld;
  let writes = 0;
  session.writer = { write: () => ++writes === 1
    ? new Promise((resolve, reject) => { rejectOld = reject; }) : Promise.resolve() };
  try {
    await assert.rejects(session.request(99, undefined, 20), /timed out/);
    const retry = session.request(99, undefined, 1000);
    rejectOld(new Error('Late write failure'));
    await new Promise(resolve => setImmediate(resolve));
    const reply = msp.encodeMspV2(99); reply[2] = 62;
    session.parser.feed(reply);
    assert.equal((await retry).cmd, 99);
  } finally { await session.close(); }
});

test('optional identity rejections still allow querying flash', async () => {
  const { session, sent } = await fixture({ rejectIdentity: true });
  try { assert.equal(sent.at(-1), 70); assert.equal(session.identity.dataflash.usedSize, 10); }
  finally { await session.close(); }
});

test('rejects premature EOF rather than returning an erasable partial archive', async () => {
  const { session } = await fixture({ chunks: address => address === 0 ? new Uint8Array([65, 66, 67]) : new Uint8Array() });
  try { await assert.rejects(session.readDataflash(), /Incomplete Blackbox download \(3 of 10 bytes\)/); }
  finally { await session.close(); }
});

test('collects short modern chunks until all advertised bytes are present', async () => {
  const expected = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const { session } = await fixture({ chunks: address => expected.subarray(address, Math.min(address + 3, 10)) });
  try {
    const result = await session.readDataflash();
    assert.deepEqual(Array.from(result.data), Array.from(expected));
    assert.equal(result.sha256, createHash('sha256').update(expected).digest('hex'));
  } finally { await session.close(); }
});

test('trims legacy 128-byte padding to the advertised used size', async () => {
  const { session } = await fixture({ legacy: true, chunks: () => new Uint8Array(128).fill(42) });
  try { const result = await session.readDataflash(); assert.equal(result.data.length, 10); }
  finally { await session.close(); }
});

test('rejects a modern response that exceeds the requested data length', async () => {
  const { session } = await fixture({ chunks: () => new Uint8Array(11) });
  try { await assert.rejects(session.readDataflash(), /more Blackbox bytes than requested/); }
  finally { await session.close(); }
});
