const ts = require('typescript');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const cells = [];
let index = 0;
let finishPull;
const pendingPull = new Promise(resolve => { finishPull = resolve; });
const component = () => {};
const jsx = (type, props) => ({ type, props });
const react = {
  useState(initial) {
    const position = index++;
    if (!(position in cells)) cells[position] = typeof initial === 'function' ? initial() : initial;
    return [cells[position], value => { cells[position] = typeof value === 'function' ? value(cells[position]) : value; }];
  },
  useRef: value => ({ current: value }), useEffect: () => {}, useMemo: fn => fn(),
};
const modules = {
  react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: component },
  'lucide-react': new Proxy({}, { get: () => component }),
  './betaflight': { BackupUploadDialog: component, usbStageText: () => 'Reading' },
  './blackbox': { BlackboxSection: component },
  './bf-serial': { webSerialSupport: () => ({ supported: true }), pullBetaflightCli: () => pendingPull },
  './dialogs': { Dialog: component },
  './model': { api: () => {}, bytes: String },
  './hangar-model': {
    previewParseBetaflight: () => ({}),
    STATUS_META: Object.fromEntries(['ready', 'maintenance', 'grounded', 'retired'].map(key => [key, { tone: key, short: key, label: key }])),
    ELECTRONIC_KINDS: Object.fromEntries(['fc', 'vtx', 'camera', 'esc', 'receiver', 'gps', 'other'].map(key => [key, { label: key, short: key }])),
    ELECTRONIC_STATES: Object.fromEntries(['good', 'issue', 'faulty', 'retired'].map(key => [key, { label: key, short: key, tone: 'ready' }])),
    DRONE_CLASSES: [], CONSUMABLE_CATEGORIES: [], CONSUMABLE_UNITS: [],
  },
};
const code = ts.transpileModule(fs.readFileSync(__dirname + '/../src/hangar.tsx', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleResult = { exports: {} };
vm.runInNewContext(`(function(require,module,exports){${code}\n})`, { AbortController })(name => modules[name], moduleResult, moduleResult.exports);
function drone(id) {
  return { id, name: id, status: 'ready', specs: { fc_target: 'SAME_BOARD' }, consumable_ids: [], backups: [], backup_count: 0, flights: 0 };
}
const a = drone('drone-A');
const b = drone('drone-B');
cells[0] = a;
function render(selectedDroneId) {
  index = 0;
  return moduleResult.exports.HangarView({ section: 'fleet', selectedDroneId, drones: [a, b], consumables: [], notice: () => {} });
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return;
  if (predicate(node)) return node;
  const children = Array.isArray(node) ? node : Object.values(node.props || {});
  for (const child of children) { const result = find(child, predicate); if (result) return result; }
}
test('USB backup stays associated with its source drone when selection changes', async () => {
  const initial = render(a.id);
  find(initial, node => node.props?.title === 'Plug in FC over USB and pull diff all directly').props.onClick();
  // The user selects B while A's serial transfer is pending; B's detail request completes.
  cells[0] = b;
  const duringPull = render(b.id);
  const manualButtons = [];
  find(duringPull, node => {
    const text = JSON.stringify(node.props?.children);
    if (node.type === 'button' && /Save Betaflight backup|Save CLI backup|Paste or upload CLI/.test(text)) manualButtons.push(node);
    return false;
  });
  assert.ok(manualButtons.length >= 2);
  assert.ok(manualButtons.every(button => button.props.disabled));
  finishPull({ content: '# diff all\n# backup from drone-A\n', bytes: 42 });
  await new Promise(resolve => setImmediate(resolve));
  const result = find(render(b.id), node => node.props?.initialContent?.includes('backup from drone-A'));
  assert.equal(result.props.droneId, a.id);
});
