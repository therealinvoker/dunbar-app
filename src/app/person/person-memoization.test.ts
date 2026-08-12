/// <reference types="jest" />
//
// PERF GUARD for the person profile screen's React Compiler memoization.
//
// The shipped Metro build compiles this screen with the React Compiler ON (see
// app.json ▸ experiments.reactCompiler). The compiler BAILS on a whole component
// if its body contains a `try`/`catch`/`finally` shape it can't lower (e.g. a
// bare `try/finally`, or optional-chaining/conditionals inside a `try`). A bail
// is SILENT: the screen still works, but is left completely un-memoized, so every
// state change — including tapping the circle-picker launcher — re-renders the
// entire (very large) screen synchronously. That is exactly what made the picker
// launcher feel slow before `pickAndPersistContactPhoto` was hoisted to module
// scope.
//
// This runs babel-plugin-react-compiler over the real source the way the device
// build does and asserts `PersonDetail` compiles into a memo cache, so a future
// edit that reintroduces an un-lowerable `try` in the component body fails here
// instead of silently regressing on-device.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { transformSync } = require('@babel/core');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const reactCompiler = require('babel-plugin-react-compiler');

const FILE = join(__dirname, '[id].tsx');

type CompilerEvent = { kind: string; fnName?: string };

function compilePersonScreen(): { code: string; events: CompilerEvent[] } {
  const src = readFileSync(FILE, 'utf8');
  const events: CompilerEvent[] = [];
  const result = transformSync(src, {
    filename: FILE,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [
      [
        reactCompiler,
        {
          target: '19',
          panicThreshold: 'NONE',
          logger: {
            logEvent(_filename: string, event: CompilerEvent) {
              events.push(event);
            },
          },
        },
      ],
    ],
  });
  return { code: result?.code ?? '', events };
}

describe('person screen ▸ React Compiler memoization guard', () => {
  it('compiles PersonDetail into a memo cache (never bails the whole component)', () => {
    const { code, events } = compilePersonScreen();

    // No component in this file may fail to compile: a bail leaves the (huge)
    // screen un-memoized and re-rendering wholesale on every tap.
    const failures = events.filter(
      (e) => e.kind === 'CompileError' || e.kind === 'CompileSkip',
    );
    const succeeded = events.some(
      (e) => e.kind === 'CompileSuccess' && e.fnName === 'PersonDetail',
    );

    expect(failures).toHaveLength(0);
    expect(succeeded).toBe(true);
    // The compiler's signature: at least one `_c(N)` memo-cache acquisition landed
    // in the emitted code, proving memoization actually ran on this screen.
    expect(/_c\(\d+\)/.test(code)).toBe(true);
  });
});
