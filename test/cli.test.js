import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../bin/verter.js', import.meta.url));

test('scan finds projects from a parent directory and groups independent test modules', async (t) => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'verter-cli-test-'));
  t.after(() => rm(temp, {recursive: true, force: true}));

  const desktop = join(temp, 'Desktop');
  const named = join(desktop, 'C2_SimpleBashUtils_student');
  const renamed = join(desktop, 'review', 'submission');
  const modulesDir = join(temp, 'modules');
  await mkdir(named, {recursive: true});
  for (const utility of ['cat', 'grep']) {
    await mkdir(join(renamed, 'src', utility), {recursive: true});
  }
  await symlink(named, join(desktop, 'C2_SimpleBashUtils_link'));

  for (const [id, kind] of [['review-layout', 'peer-review'], ['cat-output', 'autotest']]) {
    const directory = join(modulesDir, id);
    await mkdir(directory, {recursive: true});
    await writeFile(join(directory, 'verter.json'), JSON.stringify({
      schemaVersion: 1,
      id,
      name: id,
      kind,
      project: {
        id: 'c2-simplebashutils',
        name: 'C2_SimpleBashUtils',
        directoryNames: ['C2_SimpleBashUtils'],
      },
      image: 'verter-fixture:local',
      command: ['true'],
    }));
  }

  const scan = (cwd) => JSON.parse(execFileSync(process.execPath, [
    cli, 'scan', '--modules-dir', modulesDir, '--json',
  ], {cwd, encoding: 'utf8'}));
  const {projects} = scan(desktop);

  assert.deepEqual(projects.map(({path}) => path), [named, renamed]);
  for (const project of projects) {
    assert.deepEqual(project.modules.map(({id, kind}) => [id, kind]), [
      ['cat-output', 'autotest'],
      ['review-layout', 'peer-review'],
    ]);
  }
  assert.deepEqual(scan(named).projects.map(({path}) => path), [named]);
  const plain = execFileSync(process.execPath, [
    cli, '--modules-dir', modulesDir,
  ], {cwd: desktop, encoding: 'utf8'});
  assert.match(plain, /C2_SimpleBashUtils.*\(2 tests\)/);
});
