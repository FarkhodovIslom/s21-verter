import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { launchProject } from '../src/launcher.js';

test('launches modules independently and removes the container after a timeout', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'verter-launcher-test-'));
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    await rm(temporary, { recursive: true, force: true });
  });

  const projectPath = join(temporary, 'project');
  await mkdir(join(projectPath, '.git'), { recursive: true });
  await writeFile(join(projectPath, 'untracked.c'), '// test fixture');
  await symlink('../docker', join(projectPath, 'external'));

  const traceFile = join(temporary, 'trace');
  await writeFile(join(temporary, 'docker'), `#!/usr/bin/env node
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const state = ${JSON.stringify(join(temporary, 'state'))};
appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify(args) + '\\n');

switch (args[0]) {
  case 'create': {
    assert.ok(args.includes('--network=none'));
    assert.ok(args.includes('--read-only'));
    assert.ok(args.includes('--pull=never'));
    assert.ok(args.includes('--interactive'));
    assert.ok(!args.includes('--mount'));
    if (args.at(-1) === 'structured') {
      assert.ok(args.includes('VERTER_TEST_IDS=["spacing"]'));
    }
    writeFileSync(state, args.at(-1));
    break;
  }
  case 'start': {
    assert.ok(args.includes('--interactive'));
    const listed = spawnSync('tar', ['-tf', '-'], { input: readFileSync(0), encoding: 'utf8' });
    assert.equal(listed.status, 0);
    assert.deepEqual(listed.stdout.trim().split('\\n').sort(), ['./', './untracked.c']);
    const command = readFileSync(state, 'utf8');
    if (command === 'slow') {
      setInterval(() => {}, 1000);
    } else if (command === 'structured') {
      process.stdout.write(JSON.stringify({ type: 'stage', stage: 'cases', status: 'running' }) + '\\n');
      process.stdout.write('plain diagnostics\\n');
      process.stdout.write(JSON.stringify({ id: 'spacing', stage: 'cases', status: 'fail', name: 'Output spacing', expected: 'a\\tb\\n', got: 'a b\\n' }));
    } else {
      process.stdout.write('x'.repeat(70_000));
    }
    break;
  }
}
`, { mode: 0o755 });
  process.env.PATH = [temporary, originalPath].join(delimiter);

  const modules = ['slow', 'fast', 'structured'].map((id) => ({
    id, name: id, kind: 'autotest', image: 'example:local', command: [id],
    ...(id === 'structured' ? { testIds: ['spacing'], stages: [{ id: 'cases', name: 'Cases' }] } : {}),
    timeoutMs: id === 'slow' ? 150 : 5000,
  }));
  const events = [];
  const report = await launchProject({ path: projectPath, modules }, {
    onEvent: (event) => events.push(event),
  });
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.results.map(({ status }) => status), ['timeout', 'passed', 'failed']);
  assert.match(report.results[1].stdout, /\[Output truncated\.\]$/);
  assert.deepEqual(events.map(({type}) => type), [
    'start', 'result', 'start', 'log', 'result', 'start', 'stage', 'log', 'test', 'result',
  ]);
  assert.deepEqual(events.find(({type}) => type === 'stage').stage, { id: 'cases', name: 'Cases', status: 'running' });
  assert.equal(report.results[2].exitCode, 0);
  assert.match(report.results[2].stdout, /plain diagnostics/);
  assert.deepEqual(report.results[2].tests, [{
    id: 'spacing', moduleId: 'structured', stage: 'cases', status: 'failed',
    name: 'Output spacing', expected: 'a\tb\n', got: 'a b\n',
  }]);

  const trace = (await readFile(traceFile, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(trace.map(([action]) => action), [
    'create', 'start', 'rm', 'create', 'start', 'rm', 'create', 'start', 'rm',
  ]);
  assert.equal(trace[2].at(-1), trace[0][2]);
  assert.equal(trace[5].at(-1), trace[3][2]);
  assert.notEqual(trace[2].at(-1), trace[5].at(-1));
});
