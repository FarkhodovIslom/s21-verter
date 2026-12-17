import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverProjects, loadModules } from '../src/discovery.js';
import { readModuleOutput } from '../src/module-output.js';

test('loads stage and checklist metadata from module.yaml', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'verter-module-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const modulesDir = join(root, 'modules');
  const moduleDir = join(modulesDir, 'fixture-review');
  const projectDir = join(root, 'FixtureProject-student');
  await mkdir(moduleDir, {recursive: true});
  await mkdir(projectDir);
  await writeFile(join(moduleDir, 'verter.json'), 'older manifest');
  await writeFile(join(moduleDir, 'module.yaml'), [
    'schemaVersion: 1',
    'id: fixture-review',
    'name: Layout review',
    'kind: peer-review',
    'project:',
    '  id: fixture-project',
    '  name: Fixture Project',
    '  directoryNames: [FixtureProject]',
    'stages:',
    '  - {id: layout, name: Layout, total: 1}',
    'checklist:',
    '  - {id: readme, name: Review the README}',
  ].join('\n'));

  const [module] = await loadModules(modulesDir);
  assert.deepEqual(module.stages, [{id: 'layout', name: 'Layout', total: 1}]);
  assert.equal(module.checklist[0].name, 'Review the README');
  assert.equal(module.command, undefined);
  assert.equal(module.image, undefined);
  const catalog = await discoverProjects(projectDir, [module]);
  assert.equal(catalog.depth, 3);
  assert.equal(catalog.projects[0].modules[0].id, 'fixture-review');
  assert.ok(catalog.supported.some(({id}) => id === 'fixture-project'));
});

test('streams split lines, keeps one final result per case and logs malformed records', () => {
  const module = {id: 'fixture', stages: [{id: 'cases', name: 'Output checks'}]};
  const events = [];
  const output = readModuleOutput(module, event => events.push(event));
  output.write('{"stage":"cases","status":"running","name":"Spacing","command":["printf","ok"]}\r\n');
  output.write('logged diagnostics\n{"stage":"cases","status":"pass","name":"Spac');
  output.write('ing","expected":"a\\tb\\n","got":"a\\tb\\n"}');
  assert.deepEqual(events.map(({type}) => type), ['test', 'log']);

  output.finish();
  assert.deepEqual(events.map(({type}) => type), ['test', 'log', 'test']);
  assert.equal(events[1].text, 'logged diagnostics');
  assert.deepEqual(output.tests, [{
    id: 'Spacing',
    moduleId: 'fixture',
    stage: 'cases',
    name: 'Spacing',
    status: 'passed',
    command: ['printf', 'ok'],
    expected: 'a\tb\n',
    got: 'a\tb\n',
  }]);
  assert.equal(output.failed, false);
});
