const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sourceLoader } = require('./load.cjs');
const { hooks, find, text } = require('./hooks.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  let finishConnect;
  let activeHooks;
  let closes = 0;
  const connected = new Promise(resolve => { finishConnect = resolve; });
  const data = new Uint8Array([1, 2, 3]);
  const session = {
    identity: { fcVersion: '4.5.2', boardName: 'TEST', dataflash: { supported: true, ready: true, usedSize: 3, totalSize: 100 } },
    close: async () => { closes++; },
    readDataflash: async () => ({ data, sha256: 'abc' }),
    eraseDataflash: async () => ({ supported: true, ready: true, usedSize: 0, totalSize: 100 }),
  };
  const noop = () => {};
  const react = Object.fromEntries(['useState', 'useRef', 'useEffect', 'useMemo'].map(name => [name, (...args) => activeHooks.react[name](...args)]));
  const jsx = (type, props, key) => ({ type, props, key });
  const { BlackboxSection } = sourceLoader({
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: noop },
    'lucide-react': new Proxy({}, { get: () => noop }),
    './bf-msp': { MspSession: { connect: () => connected } },
    './bf-serial': { webSerialSupport: () => ({ supported: true }) },
    './dialogs': { Dialog: noop }, './model': { bytes: String }, './hangar-model': {},
  }, {
    URLSearchParams,
    fetch: async () => ({ ok: true, json: async () => ({ filename: 'test.bbl', size: 3, sha256: 'abc', sessions: 1 }) }),
  })('blackbox.tsx');
  const sectionHooks = hooks();
  const a = { id: 'A', name: 'A', specs: { fc_target: 'TEST' } };
  const b = { id: 'B', name: 'B', specs: { fc_target: 'TEST' } };
  const render = (harness, component, props) => {
    activeHooks = harness;
    return harness.render(component, props);
  };
  const section = drone => render(sectionHooks, BlackboxSection, { drone, onChanged: async () => {}, notice: noop });
  const start = () => find(section(a), node => node.type === 'button' && node.props.title === 'Pull onboard Blackbox flash over USB, verify save, then optionally erase FC flash').props.onClick();
  return { a, b, section, sectionHooks, start, session, finishConnect, closes: () => closes, render };
}

test('Blackbox connection stays bound to its source drone and closes on section unmount', async () => {
  const f = fixture(); f.start(); f.section(f.b); f.finishConnect(f.session); await tick();
  const dialog = find(f.section(f.b), node => node.type?.name === 'BlackboxPullDialog');
  assert.equal(dialog.props.drone.id, 'A');
  assert.equal(dialog.props.session, f.session);
  f.sectionHooks.unmount();
  assert.equal(f.closes(), 1);
});

test('connection resolving after navigation closes the port instead of opening a dialog', async () => {
  const f = fixture(); f.start(); f.sectionHooks.unmount(); f.finishConnect(f.session); await tick();
  assert.equal(f.closes(), 1);
});

test('StrictMode dialog effect replay preserves the externally owned session', async () => {
  const f = fixture(); f.start(); f.finishConnect(f.session); await tick();
  const dialog = find(f.section(f.a), node => node.type?.name === 'BlackboxPullDialog');
  const dialogHooks = hooks(); f.render(dialogHooks, dialog.type, dialog.props);
  dialogHooks.replayEffects();
  assert.equal(f.closes(), 0);
  dialog.props.close();
  assert.equal(f.closes(), 1);
});

test('erase has no cancel action and failed verification does not offer a repeat erase', async () => {
  const f = fixture(); f.start(); f.finishConnect(f.session); await tick();
  const dialog = find(f.section(f.a), node => node.type?.name === 'BlackboxPullDialog');
  const dialogHooks = hooks();
  const render = () => f.render(dialogHooks, dialog.type, dialog.props);
  const button = (tree, label) => find(tree, node => node.type === 'button' && text(node).includes(label));
  button(render(), 'Pull & Save').props.onClick(); await tick();
  let failErase;
  f.session.eraseDataflash = () => new Promise((resolve, reject) => { failErase = reject; });
  button(render(), 'Confirm & Erase').props.onClick();
  const erasing = render();
  assert.equal(erasing.props.closeDisabled, true);
  assert.equal(button(erasing, 'Cancel'), undefined);
  failErase(new Error('USB disconnected')); await tick();
  const failed = render();
  assert.equal(button(failed, 'Confirm & Erase'), undefined);
  assert.ok(button(failed, 'Close'));
  assert.match(text(failed), /Could not verify flash erase/);
  dialog.props.close();
});
