import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyRunEvent, createRun, failedModules, finishRun} from '../src/tui-run.js';

test('tracks declared stages and retries only failed streamed checks while retaining passes', () => {
  const module = {
    id: 'bash-utils',
    name: 'SimpleBashUtils',
    stages: [{id: 'build', name: 'Build'}, {id: 'tests', name: 'Tests', total: 2}],
  };
  const project = {modules: [module]};
  let run = createRun(project.modules);

  run = applyRunEvent(run, {type: 'start', module}, project.modules);
  assert.equal(run.total, 2);
  assert.equal(run.entries.length, 0);

  const event = (id, status) => ({type: 'test', module, test: {id, stage: 'tests', name: id, status}});
  run = applyRunEvent(run, event('cat', 'passed'), project.modules);
  run = applyRunEvent(run, event('grep', 'failed'), project.modules);
  assert.equal(run.activeStageId, 'tests');
  assert.equal(run.completed, 2);
  assert.equal(run.failed, 1);

  const selection = failedModules(project, finishRun(run, {status: 'failed'}));
  assert.deepEqual(selection.map(({id, testIds}) => [id, testIds]), [['bash-utils', ['grep']]]);

  let retry = createRun(selection, run);
  retry = applyRunEvent(retry, event('grep', 'passed'), selection);
  retry = finishRun(retry, {status: 'passed'});
  assert.equal(retry.total, 2);
  assert.equal(retry.passed, 2);
  assert.equal(retry.status, 'passed');
});
