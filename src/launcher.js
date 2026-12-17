import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readModuleOutput } from './module-output.js';

const OMITTED_NAMES = new Set(['.git', '.verter', '.DS_Store', 'node_modules']);
const MAX_SOURCE_BYTES = 256 * 1024 * 1024;
const MAX_OUTPUT_LENGTH = 64 * 1024;
const DOCKER_CONTROL_TIMEOUT = 15_000;

async function stageSubmission(projectPath, destination, signal) {
  const projectRoot = await realpath(projectPath);
  let bytes = 0;

  async function copyEntry(source, target) {
    signal?.throwIfAborted();
    const entry = await lstat(source);

    if (entry.isDirectory()) {
      await mkdir(target);
      await chmod(target, 0o755);
      for (const name of await readdir(source)) {
        if (!OMITTED_NAMES.has(name)) {
          await copyEntry(join(source, name), join(target, name));
        }
      }
    } else if (entry.isFile()) {
      bytes += entry.size;
      if (bytes > MAX_SOURCE_BYTES) throw new Error('Submission exceeds 256 MiB.');
      await copyFile(source, target);
      await chmod(target, entry.mode & 0o111 ? 0o755 : 0o644);
    } else if (entry.isSymbolicLink()) {
      const link = await readlink(source);
      const linkPath = relative(projectRoot, resolve(dirname(source), link));
      if (!isAbsolute(link) && linkPath !== '..' && !linkPath.startsWith(`..${sep}`)) {
        await symlink(link, target);
      }
    }
  }

  await copyEntry(projectRoot, destination);
}

function runProcess(program, args, {
  signal, timeoutMs = DOCKER_CONTROL_TIMEOUT, stdin = 'ignore', env, onStdout,
} = {}) {
  return new Promise((done) => {
    if (signal?.aborted) {
      done({ status: 'cancelled', exitCode: null, stdout: '', stderr: '' });
      return;
    }

    const child = spawn(program, args, { env, stdio: [stdin, 'pipe', 'pipe'] });
    let status = 'finished';
    let error;
    const stdout = capture(child.stdout, onStdout);
    const stderr = capture(child.stderr);

    function stop(reason) {
      if (status !== 'finished') return;
      status = reason;
      child.kill('SIGKILL');
    }

    function abort() {
      stop('cancelled');
    }

    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.once('error', (failure) => { error = failure; });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      done({ status, error, exitCode, stdout: stdout(), stderr: stderr() });
    });
  });
}

function capture(stream, onChunk) {
  let text = '';
  let truncated = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    truncated ||= text.length + chunk.length > MAX_OUTPUT_LENGTH;
    text += chunk.slice(0, MAX_OUTPUT_LENGTH - text.length);
    onChunk?.(chunk);
  });
  return () => truncated ? `${text}\n[Output truncated.]` : text;
}

function dockerError(action, result) {
  if (result.error?.code === 'ENOENT') return 'Docker CLI is required to run tests.';
  if (result.status === 'timeout') return `${action} timed out.`;
  return `${action} failed. ${result.error?.message ?? (result.stderr.trim() || result.stdout.trim())}`.trim();
}

async function runModule(module, archive, signal, onEvent) {
  const start = Date.now();
  const { id, name: label, kind } = module;
  if (!module.command) {
    return {
      id, name: label, kind, status: 'error', exitCode: null, stdout: '', stderr: '',
      message: 'Open this module in Peer review to complete its checklist.', durationMs: 0,
    };
  }

  const output = readModuleOutput(module, onEvent);
  const name = `verter-${randomUUID()}`;
  const selection = module.testIds
    ? ['--env', `VERTER_TEST_IDS=${JSON.stringify(module.testIds)}`]
    : [];
  const create = await runProcess('docker', [
    'create', '--name', name, '--interactive', '--pull=never', '--network=none', '--read-only',
    '--no-healthcheck', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=128', '--memory=768m', '--memory-swap=768m', '--cpus=2',
    '--user=65534:65534', '--env=HOME=/work', '--workdir=/work',
    '--log-driver=none', '--init',
    '--tmpfs=/work:rw,exec,nosuid,nodev,size=512m,uid=65534,gid=65534,mode=0700',
    '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=128m,mode=1777',
    ...selection,
    '--entrypoint=/bin/sh', '--', module.image,
    '-c', 'tar -xf - && exec "$@"', 'verter', ...module.command,
  ]);
  let outcome;

  try {
    if (signal?.aborted) {
      outcome = { status: 'cancelled' };
    } else if (create.exitCode !== 0) {
      outcome = { status: 'error', message: dockerError(`Creating a container for ${module.image}`, create) };
    } else {
      outcome = await startModule(name, archive, module.timeoutMs, signal, output);
    }
  } finally {
    if (!create.error) {
      const remove = await runProcess('docker', ['rm', '--force', '--volumes', name]);
      if (remove.exitCode !== 0 && !remove.stderr.includes('No such container:') &&
          (create.exitCode === 0 || create.status === 'timeout')) {
        outcome = {
          ...outcome,
          status: 'error',
          message: dockerError(`Removing container ${name}`, remove),
        };
      }
    }
  }

  const tests = output.tests;
  return {
    id,
    name: label,
    kind,
    exitCode: null,
    stdout: '',
    stderr: '',
    ...outcome,
    status: outcome.status === 'passed' && output.failed ? 'failed' : outcome.status,
    ...(tests.length ? { tests } : {}),
    durationMs: Date.now() - start,
  };
}

async function startModule(name, archive, timeoutMs, signal, output) {
  let run;
  try {
    const input = await open(archive, 'r');
    try {
      run = await runProcess('docker', ['start', '--attach', '--interactive', name], {
        signal, timeoutMs, stdin: input.fd, onStdout: output.write,
      });
    } finally {
      await input.close();
    }
  } catch (error) {
    return { status: 'error', message: `Cannot stream submission. ${error.message}` };
  } finally {
    output.finish();
  }

  const { stdout, stderr, exitCode } = run;
  if (run.status === 'timeout') {
    return { status: 'timeout', stdout, stderr, message: `Test timed out after ${timeoutMs} ms.` };
  }
  if (run.status === 'cancelled') return { status: 'cancelled', stdout, stderr };
  if (exitCode === 0) return { status: 'passed', exitCode, stdout, stderr };

  const inspect = await runProcess('docker', [
    'inspect', '--type=container',
    '--format={{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{if .State.Error}}error{{end}}', name,
  ], { signal });
  if (inspect.status === 'cancelled') return { status: 'cancelled', stdout, stderr };
  if (inspect.exitCode === 0) {
    const [state, code, outOfMemory, error] = inspect.stdout.trim().split(' ');
    if (state === 'exited' && /^\d+$/.test(code) && !error) {
      const message = outOfMemory === 'true' ? 'Container exceeded its memory limit.' : undefined;
      return { status: 'failed', exitCode: Number(code), stdout, stderr, message };
    }
  }
  return { status: 'error', stdout, stderr, message: dockerError('Starting test container', run) };
}

export async function launchProject(project, { signal, onEvent } = {}) {
  const results = [];
  if (project.modules.length === 0) {
    return { status: 'error', results, message: 'No test modules are installed for this project.' };
  }
  if (signal?.aborted) return { status: 'cancelled', results };

  let scratch;
  let archive;
  try {
    scratch = await mkdtemp(join(await realpath(tmpdir()), 'verter-'));
    const source = join(scratch, 'submission');
    archive = join(scratch, 'submission.tar');
    await stageSubmission(project.path, source, signal);
    const tar = await runProcess('tar', ['-cf', archive, '-C', source, '.'], {
      signal,
      timeoutMs: 60_000,
      env: { ...process.env, TAR_OPTIONS: '', COPYFILE_DISABLE: '1' },
    });
    if (tar.exitCode !== 0) {
      throw new Error(tar.error?.message ?? (tar.stderr.trim() || 'Could not create submission archive.'));
    }
    await rm(source, { recursive: true, force: true });
  } catch (error) {
    if (scratch) await rm(scratch, { recursive: true, force: true });
    if (signal?.aborted) return { status: 'cancelled', results };
    return { status: 'error', results, message: `Cannot prepare submission. ${error.message}` };
  }

  try {
    for (const module of project.modules) {
      if (signal?.aborted) break;
      onEvent?.({ type: 'start', module });
      const result = await runModule(module, archive, signal, onEvent);
      results.push(result);
      onEvent?.({ type: 'result', result });
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  if (results.some(({ status }) => status === 'error')) return { status: 'error', results };
  if (signal?.aborted) return { status: 'cancelled', results };
  const passed = results.every(({ status }) => status === 'passed');
  return { status: passed ? 'passed' : 'failed', results };
}
