// React Compiler probe for src/app/(tabs)/circles.tsx
//
// Metro/prod compiles this screen with `babel-preset-expo` + the React Compiler
// enabled (via the caller flag below). jest-expo does NOT enable the compiler,
// which is why Jest passes while the on-device build freezes. This tool compiles
// the screen the way the device does and reports, per top-level component,
// whether the compiler wrapped it in a `_c(...)` memo cache or left it alone
// (because it carries a `'use no memo'` opt-out).
//
// Usage:
//   node scripts/compiler-probe.mjs            # summary table
//   node scripts/compiler-probe.mjs --dump XYZ # print compiled body of component XYZ
//
// It never writes the ~100KB compiled blob to disk — everything is in memory.

import { transformFileSync, parseSync, transformSync } from '@babel/core';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const FILE = 'src/app/(tabs)/circles.tsx';
const dumpTarget = process.argv.includes('--dump')
  ? process.argv[process.argv.indexOf('--dump') + 1]
  : null;
const showBailouts = process.argv.includes('--bailouts');

function compile() {
  const result = transformFileSync(FILE, {
    filename: FILE,
    babelrc: false,
    configFile: false,
    presets: [['babel-preset-expo', { 'react-compiler': {} }]],
    caller: {
      name: 'metro',
      platform: 'ios',
      supportsReactCompiler: true,
      supportsStaticESM: true,
      isDev: false,
      isServer: false,
    },
  });
  return result?.code ?? '';
}

// Walk the compiled AST and, for every named function (declaration OR the
// function expression passed to `memo(...)` / assigned to a const), record
// whether its body begins with a `_c(<n>)` memo-cache acquisition. That first
// statement is the React Compiler's signature; its absence means the component
// was left un-memoized (opted out via 'use no memo').
function analyze(code) {
  const ast = parseSync(code, { filename: 'circles.compiled.js', babelrc: false, configFile: false });
  const components = [];

  const firstStatementUsesCache = (fnNode) => {
    const body = fnNode.body?.body;
    if (!body || body.length === 0) return { cached: false, cacheSize: null };
    // The compiler emits: `const $ = _c(N);` (optionally after a directive).
    for (const stmt of body.slice(0, 3)) {
      if (stmt.type === 'VariableDeclaration') {
        for (const d of stmt.declarations) {
          const init = d.init;
          if (
            init &&
            init.type === 'CallExpression' &&
            init.callee.type === 'Identifier' &&
            init.callee.name === '_c'
          ) {
            const arg = init.arguments[0];
            return { cached: true, cacheSize: arg && arg.type === 'NumericLiteral' ? arg.value : null };
          }
        }
      }
    }
    return { cached: false, cacheSize: null };
  };

  const hasUseNoMemo = (fnNode) => {
    const dirs = fnNode.body?.directives ?? [];
    return dirs.some((d) => d.value?.value === 'use no memo');
  };

  const record = (name, fnNode) => {
    if (!name || !fnNode || (fnNode.type !== 'FunctionExpression' && fnNode.type !== 'FunctionDeclaration'))
      return;
    const { cached, cacheSize } = firstStatementUsesCache(fnNode);
    components.push({ name, cached, cacheSize, optedOut: hasUseNoMemo(fnNode), node: fnNode });
  };

  const traverse = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' && node.id) record(node.id.name, node);
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') {
      const init = node.init;
      if (init?.type === 'FunctionExpression' || init?.type === 'ArrowFunctionExpression') {
        record(node.id.name, init);
      }
      // const Foo = memo(function Foo(){...}) / memo(() => {...})
      if (init?.type === 'CallExpression' && init.callee?.type === 'Identifier' && init.callee.name === 'memo') {
        const inner = init.arguments[0];
        if (inner?.type === 'FunctionExpression' || inner?.type === 'FunctionDeclaration') {
          record(node.id.name, inner);
        }
      }
    }
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach((c) => c && typeof c.type === 'string' && traverse(c));
      else if (child && typeof child.type === 'string') traverse(child);
    }
  };
  traverse(ast.program);
  return components;
}

const code = compile();
console.log('compiled length:', code.length);
console.log('react compiler ran:', /from"react\/compiler-runtime"/.test(code) || /react\/compiler-runtime/.test(code));
console.log('total _c( memo-cache sites:', (code.match(/_c\(\d+\)/g) || []).length);
console.log('');

const comps = analyze(code);
// Only surface components that either got a memo cache or explicitly opted out —
// the interesting set for the undo-render investigation.
const interesting = comps.filter((c) => c.cached || c.optedOut);
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('component', 24), pad('memo-cache', 12), pad('cacheSize', 10), 'use no memo');
console.log('-'.repeat(60));
for (const c of interesting.sort((a, b) => a.name.localeCompare(b.name))) {
  console.log(pad(c.name, 24), pad(c.cached ? 'YES _c()' : 'no', 12), pad(c.cacheSize ?? '-', 10), c.optedOut ? 'YES' : '');
}

// Run the React Compiler plugin directly with its event logger so we can see WHICH
// top-level functions the compiler actually memoised vs. SKIPPED/bailed (and why).
// A component the compiler bails on is left un-memoized regardless of any
// 'use no memo' directive — so it recomputes every render on its own.
if (showBailouts) {
  const events = [];
  const src = fs.readFileSync(FILE, 'utf8');
  transformSync(src, {
    filename: FILE,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [
      [
        require('babel-plugin-react-compiler'),
        {
          target: '19',
          panicThreshold: 'NONE',
          logger: {
            logEvent(filename, event) {
              events.push(event);
            },
          },
        },
      ],
    ],
  });
  const byKind = {};
  for (const e of events) {
    const name = e.fnLoc && e.fnName ? e.fnName : (e.fnName ?? '(anon)');
    (byKind[e.kind] ??= []).push(name);
  }
  console.log('\n--- React Compiler per-function outcomes ---');
  for (const kind of Object.keys(byKind)) {
    console.log(`\n${kind} (${byKind[kind].length}):`);
    console.log('  ' + [...new Set(byKind[kind])].join(', '));
  }
  const failures = events.filter((e) => e.kind === 'CompileError' || e.kind === 'CompileSkip');
  if (failures.length) {
    console.log('\n--- bail reasons ---');
    for (const f of failures) {
      const reason =
        f.detail?.reason ??
        f.detail?.description ??
        f.reason ??
        f.detail?.severity ??
        (f.detail && JSON.stringify(f.detail).slice(0, 200)) ??
        '(no detail)';
      const line = f.fnLoc?.start?.line ?? f.detail?.loc?.start?.line ?? '?';
      console.log(`  [${f.kind}] @L${line} ${f.fnName ?? '(anon)'}: ${reason}`);
    }
  }
}

if (dumpTarget) {
  const target = comps.find((c) => c.name === dumpTarget);
  if (!target) {
    console.log(`\n[--dump] no component named ${dumpTarget}`);
  } else {
    const { start, end } = target.node;
    console.log(`\n--- compiled body of ${dumpTarget} (${end - start} chars) ---\n`);
    console.log(code.slice(start, end));
  }
}
