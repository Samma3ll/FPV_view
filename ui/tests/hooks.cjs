// Minimal hook lifecycle harness for async ownership and StrictMode cleanup tests.
function hooks() {
  const slots = [];
  let cursor = 0;
  const effects = new Set();
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useMemo(fn) { return fn(); },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || deps.some((value, i) => value !== previous.deps[i])) {
        slots[index] = { effect, deps, cleanup: previous?.cleanup, pending: true };
        effects.add(index);
      }
    },
  };
  return {
    react,
    render(component, props) {
      cursor = 0;
      const tree = component(props);
      for (const index of effects) {
        const slot = slots[index];
        if (slot.pending) { slot.cleanup?.(); slot.cleanup = slot.effect(); slot.pending = false; }
      }
      return tree;
    },
    replayEffects() {
      for (const index of effects) slots[index].cleanup?.();
      for (const index of effects) slots[index].cleanup = slots[index].effect();
    },
    unmount() { for (const index of effects) slots[index].cleanup?.(); },
  };
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return;
  if (predicate(node)) return node;
  const children = Array.isArray(node) ? node : Object.values(node.props || {});
  for (const child of children) { const result = find(child, predicate); if (result) return result; }
}
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  return (Array.isArray(node) ? node : [node.props?.children]).map(text).join('');
}
module.exports = { hooks, find, text };
