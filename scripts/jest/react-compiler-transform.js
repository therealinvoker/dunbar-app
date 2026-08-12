// Jest transformer that compiles first-party code the way the DEVICE build does:
// babel-preset-expo with the React Compiler ENABLED (caller.supportsReactCompiler).
//
// The normal jest-expo transform does NOT enable the compiler, which is why the
// standard suite passes while the on-device (Metro + react-compiler) build can
// freeze. Tests that need to reproduce a compiler-only bug select this transform
// via the "react-compiler" jest project (see package.json ▸ jest.projects).
//
// node_modules keep the ordinary (compiler-off) transform — the compiler is only
// safe on the app's own code, exactly as Metro gates it (isNodeModule).

const babelJest = require('babel-jest').default;
const { resolveBabelOptions } = require('jest-expo/src/resolveBabelOptions');

const base = resolveBabelOptions(process.cwd());

// First-party files: enable the compiler + run it in a production-faithful mode
// (isDev:false ⇒ panicThreshold 'NONE', so a component the compiler can't handle
// bails out silently instead of throwing — matching the shipped build).
const compilerOn = babelJest.createTransformer({
  ...base,
  caller: {
    ...base.caller,
    supportsReactCompiler: true,
    isDev: false,
  },
});

// node_modules: the stock jest-expo transform, no compiler.
const compilerOff = babelJest.createTransformer(base);

const isNodeModule = (filename) => filename.includes('/node_modules/');
const pick = (filename) => (isNodeModule(filename) ? compilerOff : compilerOn);

module.exports = {
  canInstrument: true,
  process(sourceText, sourcePath, options) {
    return pick(sourcePath).process(sourceText, sourcePath, options);
  },
  processAsync(sourceText, sourcePath, options) {
    return pick(sourcePath).processAsync(sourceText, sourcePath, options);
  },
  getCacheKey(sourceText, sourcePath, options) {
    const key = pick(sourcePath).getCacheKey(sourceText, sourcePath, options);
    // Namespace the cache so a file transformed with the compiler on can never
    // collide with the same file transformed by the default (compiler-off) project.
    return `${key}:${isNodeModule(sourcePath) ? 'rc-off' : 'rc-on'}`;
  },
  getCacheKeyAsync(sourceText, sourcePath, options) {
    return Promise.resolve(this.getCacheKey(sourceText, sourcePath, options));
  },
};
