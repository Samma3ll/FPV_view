const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sourceLoader, serialPort } = require('./load.cjs');
const encoder = new TextEncoder();

function fixture(ending) {
  const commands = [];
  const port = serialPort((data, controller) => {
    const text = new TextDecoder().decode(data);
    commands.push(text.trim());
    if (text === '#') controller.enqueue(encoder.encode('Entering CLI Mode\r\n# '));
    if (text.startsWith('diff all')) {
      controller.enqueue(encoder.encode('# diff all\r\n# version\r\n# Betaflight / STM32F405 4.5.2\r\nboard_name TEST\r\nset motor_pwm_protocol = DSHOT300\r\n' +
        (ending === 'complete' ? 'batch end\r\n# ' : '')));
      if (ending === 'closed') controller.close();
      if (ending === 'error') setTimeout(() => controller.error(new Error('USB disconnected')), 15);
    }
  });
  const load = sourceLoader({}, {
    window: { isSecureContext: true }, navigator: { serial: { requestPort: async () => port } },
  });
  return { cli: load('bf-serial.ts'), commands };
}

test('returns a full CLI backup and exits without saving', async () => {
  const { cli, commands } = fixture('complete');
  const result = await cli.pullBetaflightCli('diff all');
  assert.match(result.content, /batch end/);
  assert.doesNotMatch(result.content, /#\s*$/);
  assert.deepEqual(commands, ['#', 'diff all', 'exit']);
});

for (const ending of ['closed', 'stalled', 'error']) {
  test(`rejects a partial CLI backup when the stream is ${ending}`, async () => {
    const { cli } = fixture(ending);
    await assert.rejects(cli.pullBetaflightCli('diff all'), /Incomplete Betaflight output|USB disconnected/);
  });
}

test('cancelling while the port picker is open never opens the chosen port', async () => {
  let selectPort;
  let opens = 0;
  const selected = new Promise(resolve => { selectPort = resolve; });
  const cli = sourceLoader({}, {
    window: { isSecureContext: true }, navigator: { serial: { requestPort: () => selected } },
  })('bf-serial.ts');
  const abort = new AbortController();
  const pull = cli.pullBetaflightCli('diff all', { signal: abort.signal });
  abort.abort();
  selectPort({ open: async () => { opens++; } });
  await assert.rejects(pull, /cancelled/);
  assert.equal(opens, 0);
});
