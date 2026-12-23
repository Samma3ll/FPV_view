const ts = require('typescript');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function sourceLoader(overrides = {}, globals = {}) {
  const context = vm.createContext({
    setTimeout, clearTimeout, performance, TextEncoder, TextDecoder,
    DOMException, AbortController, Uint8Array, DataView,
    crypto: require('node:crypto').webcrypto,
    ...globals,
  });
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    cache.set(file, module.exports);
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context)(
      name => name in overrides ? overrides[name] : load(path.resolve(path.dirname(file), name + '.ts')),
      module, module.exports,
    );
    return module.exports;
  }
  return file => load(path.resolve(__dirname, '../src', file));
}

function serialPort(onWrite) {
  let controller;
  return {
    readable: new ReadableStream({ start(c) { controller = c; } }),
    writable: new WritableStream({ write(data) { return onWrite(data, controller); } }),
    open: async () => {}, close: async () => {}, setSignals: async () => {},
  };
}

module.exports = { sourceLoader, serialPort };
