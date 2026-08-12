/// <reference types="jest" />
//
// PERF GUARD for the circle picker's React Compiler memoization.
//
// The shipped Metro build compiles these files with the React Compiler ON (see
// app.json ▸ experiments.reactCompiler). The compiler BAILS on a whole function
// if its body contains a shape it can't lower — a `try` with a `finally` and no
// `catch`, value blocks inside a `try`, or a suppressed `react-hooks/*` ESLint
// rule — and the bail is SILENT: the code still works, it is just left entirely
// un-memoized. On the circle-picker path that means the launcher's screen and the
// picker itself re-render wholesale on every state change and every store bump,
// which is exactly what made the launcher feel dead.
//
// `person-memoization.test.ts` guards the person screen the same way; this covers
// the picker components and the hook that feeds them, because a bail in ANY of
// them lands on the same tap. Two have already regressed here in practice: the
// person screen's `changePhoto` (fixed in `78d2186`) and `usePersonSharedCircles`'
// bare `try`/`finally`, so this exists to make the next one fail here instead of
// on a device.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { transformSync } = require('@babel/core');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const reactCompiler = require('babel-plugin-react-compiler');

type CompilerEvent = { kind: string; fnName?: string };

/** Every file whose memoization the circle-picker launcher tap depends on. */
const PICKER_PATH: { file: string; expect: string }[] = [
  { file: join(__dirname, 'CirclePicker.tsx'), expect: 'CirclePicker' },
  { file: join(__dirname, 'PersonCirclePicker.tsx'), expect: 'PersonCirclePicker' },
  { file: join(__dirname, 'CircleList.tsx'), expect: 'CircleList' },
  {
    file: join(__dirname, '..', 'hooks', 'use-person-shared-circles.ts'),
    expect: 'usePersonSharedCircles',
  },
];

function compile(file: string): { code: string; events: CompilerEvent[] } {
  const events: CompilerEvent[] = [];
  const result = transformSync(readFileSync(file, 'utf8'), {
    filename: file,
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

describe('circle picker ▸ React Compiler memoization guard', () => {
  it.each(PICKER_PATH)('compiles $expect into a memo cache (never bails)', ({ file, expect: fn }) => {
    const { code, events } = compile(file);

    const failures = events.filter((e) => e.kind === 'CompileError' || e.kind === 'CompileSkip');
    const succeeded = events.some((e) => e.kind === 'CompileSuccess' && e.fnName === fn);

    // Report the reasons, not just a count, so a regression names its own cause.
    expect(failures.map((f) => JSON.stringify(f))).toEqual([]);
    expect(succeeded).toBe(true);
    // The compiler's signature: a memo-cache acquisition landed in the output.
    expect(/_c\(\d+\)/.test(code)).toBe(true);
  });
});
