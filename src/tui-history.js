import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function openHistory(modulesDir) {
  const directory = join(modulesDir, '.history');
  const entries = await readdir(directory).catch(() => []);
  const summaries = await Promise.all(entries.filter(name => /^[a-f0-9]{64}\.json$/u.test(name)).map(async name => {
    try {
      const {path, summary} = JSON.parse(await readFile(join(directory, name), 'utf8'));
      if (typeof path === 'string' && ['passed', 'failed', 'error'].includes(summary?.status) &&
          Number.isSafeInteger(summary.passed) && Number.isSafeInteger(summary.total)) return [path, summary];
    } catch {
      // One unreadable record should not hide the rest of the history.
    }
    return null;
  }));

  async function saveHistory(path, summary) {
    const hash = createHash('sha256').update(path).digest('hex');
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      await mkdir(directory, {recursive: true});
      await writeFile(temporary, JSON.stringify({path, summary}), {mode: 0o600});
      await rename(temporary, join(directory, `${hash}.json`));
    } catch {
      await rm(temporary, {force: true}).catch(() => {});
    }
  }

  return {initialHistory: Object.fromEntries(summaries.filter(Boolean)), saveHistory};
}
