import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { discoverProjects, loadModules } from './discovery.js';
import { readModuleOutput } from './module-output.js';

const modulesDir = fileURLToPath(new URL('./demo-modules/', import.meta.url));
const cases = new Map([
  ['demo-bashutils', [
    { id: 'cat-number', name: 'cat -n test_1.txt' },
    { id: 'cat-squeeze', name: 'cat -s test_2.txt' },
    {
      id: 'cat-tab', name: 'cat -b test_3.txt', command: ['./s21_cat', '-b', 'test_3.txt'],
      expected: '     1\thello\n     2\tworld\n',
      got: '     1 hello\n     2\tworld\n',
      message: 'The line number is followed by a space instead of a tab.',
    },
    {
      id: 'cat-controls', name: 'cat -t test_4.txt', command: ['./s21_cat', '-t', 'test_4.txt'],
      expected: '^Ihello\n', got: '\thello\n',
    },
    { id: 'cat-visible', name: 'cat -v test_5.txt' },
    { id: 'grep-plain', name: 'grep hello test_1.txt' },
    { id: 'grep-count', name: 'grep -c hello test_2.txt' },
    { id: 'grep-ignore-case', name: 'grep -i Hello test_3.txt' },
  ]],
  ['demo-stringplus', [
    { id: 'length', name: 'String length' },
    { id: 'compare', name: 'String comparison' },
  ]],
  ['demo-decimal', [
    { id: 'add', name: 'Decimal addition' },
    { id: 'subtract', name: 'Decimal subtraction' },
  ]],
]);

async function runAutotest(module, publish, write, signal, activity) {
  const all = cases.get(module.id) ?? [];
  const selected = module.testIds ? all.filter(item => module.testIds.includes(item.id)) : all;
  if (!selected.length) throw new Error('No matching demo checks.');

  for (const stage of module.stages) {
    if (module.testIds && stage.id !== 'tests') continue;
    const items = stage.id === 'tests' ? selected : [];
    const record = { type: 'stage', stage: stage.id, name: stage.name, total: items.length };
    activity.stage = record;
    publish({ ...record, status: 'running' });
    await delay(220, undefined, { signal });
    if (stage.id === 'build') write('Demo log: compiled fixture binaries.\n');
    if (stage.id === 'tests') write('Demo log: {an incomplete JSON line\n');
    for (const item of items) {
      const test = { ...item, stage: stage.id };
      activity.test = test;
      publish({ ...test, status: 'running' });
      await delay(140, undefined, { signal });
      publish({ ...test, status: Object.hasOwn(item, 'got') ? 'failed' : 'passed' });
      activity.test = undefined;
    }
    const failed = items.some(item => Object.hasOwn(item, 'got'));
    publish({ ...record, status: failed ? 'failed' : 'passed' });
    activity.stage = undefined;
  }
}

async function launch(project, { signal, onEvent } = {}) {
  const results = [];
  for (const module of project.modules) {
    if (signal?.aborted) break;
    onEvent?.({ type: 'start', module });
    const started = Date.now();
    const output = readModuleOutput(module, onEvent);
    const chunks = [];
    const write = (chunk) => {
      chunks.push(chunk);
      output.write(chunk);
    };
    const publish = (record) => write(`${JSON.stringify(record)}\n`);
    const activity = {};
    let status = 'passed';
    let message;
    try {
      if (module.kind === 'peer-review') {
        await delay(280, undefined, { signal });
        write(`Simulated successfully: ${module.command?.join(' ') ?? module.name}\n`);
      } else {
        await runAutotest(module, publish, write, signal, activity);
        if (output.failed) status = 'failed';
      }
    } catch (error) {
      status = signal?.aborted ? 'cancelled' : 'error';
      message = signal?.aborted ? 'Demo run cancelled.' : error.message;
      if (activity.test) publish({ ...activity.test, status });
      if (activity.stage) publish({ ...activity.stage, status });
    }
    output.finish();
    const tests = output.tests;
    const result = {
      id: module.id, name: module.name, kind: module.kind, status, message,
      exitCode: status === 'passed' ? 0 : status === 'failed' ? 1 : null,
      stdout: chunks.join(''), stderr: '', durationMs: Date.now() - started,
      ...(tests.length ? { tests } : {}),
    };
    results.push(result);
    onEvent?.({ type: 'result', result });
  }
  if (signal?.aborted) return { status: 'cancelled', results };
  if (results.some(result => result.status === 'error')) return { status: 'error', results };
  return { status: results.every(result => result.status === 'passed') ? 'passed' : 'failed', results };
}

export async function createDemo() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'verter-demo-'));
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    await Promise.all(['C2_SimpleBashUtils', 'C3_s21_stringplus', 'C4_s21_decimal']
      .map(name => mkdir(join(root, name))));
    const modules = await loadModules(modulesDir);
    return {
      root, modulesDir, cleanup, launch,
      scan: (directory = root) => discoverProjects(directory, modules),
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
