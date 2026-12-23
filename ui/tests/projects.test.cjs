const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sourceLoader } = require('./load.cjs');
const { hooks: createHooks, find, text: textOf } = require('./hooks.cjs');

const component = () => {};
const jsx = (type, props) => ({ type, props });

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  const children = Array.isArray(node) ? node : Object.values(node.props || {});
  for (const child of children) findAll(child, predicate, out);
  return out;
}

function makeProject(overrides = {}) {
  return {
    id: 'p1',
    created: 1700000000,
    updated: 1700000100,
    video_count: 2,
    audio_count: 0,
    media_size: 500_000_000,
    clip_count: 4,
    output_count: 1,
    active_jobs: 0,
    thumb: '/api/media/m1/thumb',
    edits: { landscape: { version: 2, clip_count: 4, duration_us: 30_000_000 } },
    settings: {
      name: 'Sunset Ridge',
      workflow: 'auto',
      style: 'cinematic',
      landscape: 90,
      portrait: 30,
      formats: ['landscape', 'portrait'],
      analysis: 'standard',
      flight_bookends: true,
      proxy_height: 720,
      proxy_fps: 30,
      proxy_mbps: 5,
      music: null,
      music_level: 0.45,
      drone_id: 'd1',
    },
    ...overrides,
  };
}

function setup() {
  const hooks = createHooks();
  const Dialog = ({ title, children }) => jsx('dialog', { title, children });
  const load = sourceLoader({
    react: hooks.react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: component },
    'lucide-react': new Proxy({}, { get: () => component }),
    './dialogs': { Dialog },
    './hangar-model': { formatDate: () => 'Dec 23, 2026', formatDateTime: () => 'Dec 23, 19:00' },
    './model': {
      bytes: n => `${Math.round(n / 1e6)} MB`,
      timecode: us => `${Math.round(us / 1e6)}s`,
    },
  });
  const { ProjectsView } = load('projects.tsx');
  return { hooks, ProjectsView, Dialog };
}

test('ProjectsView filters projects, opens selected project, and shows Resume for active dirty project', () => {
  const { hooks, ProjectsView } = setup();
  const p1 = makeProject();
  const p2 = makeProject({
    id: 'p2',
    updated: 1700000200,
    video_count: 0,
    clip_count: 0,
    output_count: 0,
    thumb: null,
    settings: { ...p1.settings, name: 'Bando Freestyle', workflow: 'manual', style: 'freestyle', drone_id: null },
  });
  const opened = [];
  const edited = [];
  const render = () => hooks.render(() => ProjectsView({
    projects: [p1, p2],
    loading: false,
    drones: [{ id: 'd1', name: 'Apex 5', callsign: 'APX' }],
    activeProjectId: 'p1',
    dirty: true,
    onOpenProject: id => opened.push(id),
    onNewProject: () => {},
    onEditProject: item => edited.push(item.id),
    onDeleteProject: async () => {},
    onOpenNas: () => {},
    onOpenDrone: () => {},
  }));

  const tree = render();
  const cards = findAll(tree, n => n.type === 'article');
  assert.equal(cards.length, 2);
  // Sorted by updated desc: p2 first, p1 second
  assert.ok(textOf(cards[0]).includes('Bando Freestyle'));
  assert.ok(textOf(cards[1]).includes('Sunset Ridge'));
  assert.ok(textOf(cards[1]).includes('Unsaved edits'));
  assert.ok(textOf(cards[1]).includes('Resume'));

  // Filter by manual workflow
  const manualBtn = find(tree, n => n.type === 'button' && textOf(n) === 'Manual');
  manualBtn.props.onClick();
  const filteredTree = render();
  const filteredCards = findAll(filteredTree, n => n.type === 'article');
  assert.equal(filteredCards.length, 1);
  assert.ok(textOf(filteredCards[0]).includes('Bando Freestyle'));

  // Open project and trigger settings
  find(filteredCards[0], n => n.type === 'button' && n.props?.['aria-label'] === 'Open project Bando Freestyle').props.onClick();
  find(filteredCards[0], n => n.type === 'button' && n.props?.['aria-label'] === 'Edit settings for Bando Freestyle').props.onClick();
  assert.deepEqual(opened, ['p2']);
  assert.deepEqual(edited, ['p2']);
});

test('ProjectsView confirms deletion and blocks deleting projects with active jobs', async () => {
  const { hooks, ProjectsView, Dialog } = setup();
  const idle = makeProject({ id: 'p-idle', active_jobs: 0 });
  const busy = makeProject({ id: 'p-busy', active_jobs: 1, settings: { ...idle.settings, name: 'Rendering Cut' } });
  const deleted = [];
  const render = () => hooks.render(() => ProjectsView({
    projects: [idle, busy],
    loading: false,
    drones: [],
    activeProjectId: '',
    dirty: false,
    onOpenProject: () => {},
    onNewProject: () => {},
    onEditProject: () => {},
    onDeleteProject: async item => { deleted.push(item.id); },
    onOpenNas: () => {},
    onOpenDrone: () => {},
  }));

  let tree = render();
  find(tree, n => n.type === 'button' && n.props?.['aria-label'] === 'Delete project Rendering Cut').props.onClick();
  tree = render();
  const busyDialog = find(tree, n => n.type === 'dialog' || n.type === Dialog);
  assert.ok(busyDialog);
  const busyConfirm = find(busyDialog.props.children, n => n.type === 'button' && textOf(n).includes('Delete project'));
  assert.equal(busyConfirm.props.disabled, true);

  // Switch to idle project and confirm delete
  find(tree, n => n.type === 'button' && n.props?.['aria-label'] === 'Delete project Sunset Ridge').props.onClick();
  tree = render();
  const idleDialog = find(tree, n => n.type === 'dialog' || n.type === Dialog);
  const idleConfirm = find(idleDialog.props.children, n => n.type === 'button' && textOf(n).includes('Delete project'));
  assert.equal(idleConfirm.props.disabled, false);
  await idleConfirm.props.onClick();
  assert.deepEqual(deleted, ['p-idle']);
});
