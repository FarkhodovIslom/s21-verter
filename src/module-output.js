const MAX_LINE_LENGTH = 64 * 1024;
const MAX_LOG_LINES = 200;
const failedStatuses = new Set(['failed', 'error', 'timeout']);
const statuses = new Set([
  'pending', 'running', 'passed', 'failed', 'error', 'timeout', 'cancelled',
]);
const aliases = new Map([
  ['pass', 'passed'], ['ok', 'passed'], ['success', 'passed'],
  ['fail', 'failed'], ['failure', 'failed'],
  ['canceled', 'cancelled'], ['timed-out', 'timeout'],
]);

function statusName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.toLowerCase();
  return statuses.has(name) ? name : aliases.get(name);
}

function label(value) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function details(record) {
  const result = {};
  const {command} = record;
  if (typeof command === 'string' || (Array.isArray(command) && command.every(arg => typeof arg === 'string'))) {
    result.command = command;
  }
  for (const key of ['expected', 'got']) {
    if (Object.hasOwn(record, key)) {
      try {
        result[key] = typeof record[key] === 'string' ? record[key] : JSON.stringify(record[key]);
      } catch {
        result[key] = '[Value could not be displayed.]';
      }
    }
  }
  if (typeof record.message === 'string') result.message = record.message;
  return result;
}

export function readModuleOutput(module, onEvent) {
  const tests = new Map();
  const stageStatuses = new Map();
  const stages = module.stages ?? [];
  let partial = '';
  let truncated = false;
  let logLines = 0;

  function log(text) {
    logLines += 1;
    if (logLines <= MAX_LOG_LINES) {
      onEvent?.({type: 'log', module, text});
    } else if (logLines === MAX_LOG_LINES + 1) {
      onEvent?.({type: 'log', module, text: '[Additional module log lines omitted.]'});
    }
  }

  function publish(line) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      log(line);
      return;
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      log(line);
      return;
    }

    const status = statusName(record.status);
    const name = label(record.name);
    if (record.type === 'stage') {
      const id = label(record.stage) ?? label(record.id);
      if (!id || !status) {
        log(line);
        return;
      }
      const stage = {id, name: name ?? stages.find(item => item.id === id)?.name ?? id, status};
      if (Number.isSafeInteger(record.total) && record.total >= 0) stage.total = record.total;
      stageStatuses.set(id, status);
      onEvent?.({type: 'stage', module, stage});
    } else if (name && status && (record.type === undefined || record.type === 'test')) {
      const id = label(record.id) ?? name;
      const stage = label(record.stage) ?? stages[0]?.id ?? 'checks';
      const key = JSON.stringify([stage, id]);
      const test = {...tests.get(key), id, moduleId: module.id, stage, name, status, ...details(record)};
      tests.set(key, test);
      onEvent?.({type: 'test', module, test});
    } else if (record.type === 'log' && typeof record.text === 'string') {
      log(record.text);
    } else {
      log(line);
    }
  }

  function finishLine() {
    const line = partial.replace(/\r$/, '');
    if (truncated) log(`${line} [Line truncated.]`);
    else if (line.trim()) publish(line);
    partial = '';
    truncated = false;
  }

  return {
    write(chunk) {
      const lines = chunk.split('\n');
      for (const [index, line] of lines.entries()) {
        const room = MAX_LINE_LENGTH - partial.length;
        partial += line.slice(0, room);
        truncated ||= line.length > room;
        if (index < lines.length - 1) finishLine();
      }
    },
    finish: finishLine,
    get tests() {
      return [...tests.values()];
    },
    get failed() {
      return [...stageStatuses.values()].some(status => failedStatuses.has(status)) ||
        [...tests.values()].some(test => failedStatuses.has(test.status));
    },
  };
}
