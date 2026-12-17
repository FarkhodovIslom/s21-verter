const failureStatuses = new Set(['failed', 'error', 'timeout']);
const terminalStatuses = new Set(['passed', 'failed', 'error', 'timeout', 'cancelled']);
const defaultStage = {id: 'checks', name: 'Checks'};

export const isFailure = status => failureStatuses.has(status);

export function createRun(modules, previous) {
  const stages = new Map();
  for (const module of modules) {
    for (const stage of module.stages?.length ? module.stages : [defaultStage]) {
      const known = stages.get(stage.id);
      stages.set(stage.id, {
        ...stage,
        total: (known?.total ?? 0) + (stage.total ?? 0),
        status: 'pending',
      });
    }
  }
  if (previous) {
    for (const stage of previous.stages) {
      if (!stages.has(stage.id)) stages.set(stage.id, stage);
    }
  }
  return summarize({
    stages: [...stages.values()],
    entries: previous?.entries.map(entry => isFailure(entry.status)
      ? {...entry, status: 'pending'}
      : entry) ?? [],
    logs: [],
    startedAt: Date.now(),
    fallbackTotal: previous?.total ?? modules.length,
  });
}

function summarize(run) {
  let completed = 0;
  let passed = 0;
  let failed = 0;
  const counts = new Map();
  for (const entry of run.entries) {
    if (terminalStatuses.has(entry.status)) completed++;
    if (entry.status === 'passed') passed++;
    if (isFailure(entry.status)) failed++;
    counts.set(entry.stage, (counts.get(entry.stage) ?? 0) + 1);
  }
  const total = run.stages.reduce((sum, stage) => sum + Math.max(stage.total ?? 0, counts.get(stage.id) ?? 0), 0);
  return {...run, completed, passed, failed, total: Math.max(run.fallbackTotal, total)};
}

function putStage(stages, stage) {
  const prior = stages.find(candidate => candidate.id === stage.id);
  if (!prior) return [...stages, stage];
  const updated = {...prior, ...stage};
  updated.total = Math.max(prior.total ?? 0, stage.total ?? 0);
  return stages.map(candidate => candidate.id === stage.id ? updated : candidate);
}

function putEntry(entries, entry) {
  if (!entries.some(item => item.id === entry.id)) return [...entries, entry];
  return entries.map(item => item.id === entry.id ? {...item, ...entry} : item);
}

function moduleEntry(module, status, result) {
  return {
    id: `${module.id}:module`,
    moduleId: module.id,
    stage: module.stages?.[0]?.id ?? defaultStage.id,
    name: module.name,
    command: module.command,
    status,
    message: result?.message,
    stdout: result?.stdout,
    stderr: result?.stderr,
  };
}

function resultEntries(run, event, modules) {
  const result = event.result;
  const module = modules.find(item => item.id === result.id);
  if (!module) return run;
  const placeholder = `${module.id}:module`;
  const streamed = run.entries.filter(entry => entry.moduleId === module.id && entry.id !== placeholder);
  const entries = streamed.length && (!isFailure(result.status) || streamed.some(entry => isFailure(entry.status)))
    ? run.entries.filter(entry => entry.id !== placeholder)
    : putEntry(run.entries, moduleEntry(module, result.status, result));
  const stageId = module.stages?.[0]?.id ?? defaultStage.id;
  const stages = module.stages?.length ? run.stages : putStage(run.stages, {id: stageId, status: result.status});
  return summarize({...run, entries, stages});
}

export function applyRunEvent(run, event, modules) {
  if (event.type === 'log') {
    return {...run, logs: [...run.logs, event.text].slice(-300)};
  }
  if (event.type === 'stage') {
    return summarize({...run, stages: putStage(run.stages, event.stage), activeStageId: event.stage.id});
  }
  if (event.type === 'test') {
    const test = event.test;
    const entry = {
      ...test, id: JSON.stringify([event.module.id, test.stage, test.id]), moduleId: event.module.id, testId: test.id,
    };
    const known = run.stages.find(stage => stage.id === test.stage);
    const stages = putStage(run.stages, {
      id: test.stage, name: known?.name ?? test.stage, status: 'running',
    });
    const entries = putEntry(run.entries.filter(item => item.id !== `${event.module.id}:module`), entry);
    return summarize({...run, stages, entries, activeStageId: test.stage});
  }
  if (event.type === 'start') {
    const module = event.module;
    const entry = moduleEntry(module, 'running');
    const hasTests = run.entries.some(item => item.moduleId === module.id && item.testId !== undefined);
    const entries = hasTests || module.stages?.length ? run.entries : putEntry(run.entries, entry);
    const stages = putStage(run.stages, {id: entry.stage, status: 'running'});
    return summarize({...run, stages, entries, activeStageId: entry.stage});
  }
  if (event.type === 'result') return resultEntries(run, event, modules);
  return run;
}

export function finishRun(run, report) {
  const fallback = report.status === 'cancelled' ? 'cancelled' : 'error';
  const entries = run.entries.map(entry => terminalStatuses.has(entry.status) ? entry : {...entry, status: fallback});
  const stages = run.stages.map(stage => {
    const checks = entries.filter(entry => entry.stage === stage.id);
    if (checks.some(entry => isFailure(entry.status))) return {...stage, status: 'failed'};
    if (checks.some(entry => entry.status === 'cancelled')) return {...stage, status: 'cancelled'};
    if (checks.length && checks.every(entry => entry.status === 'passed')) {
      return {...stage, status: 'passed'};
    }
    return stage.status === 'running' ? {...stage, status: fallback} : stage;
  });
  const status = report.status === 'passed' && entries.some(entry => isFailure(entry.status)) ? 'failed' : report.status;
  return summarize({...run, status, entries, stages, finishedAt: Date.now(), message: report.message});
}

export function failedModules(project, run) {
  const failedByModule = new Map();
  for (const entry of run?.entries ?? []) {
    if (!isFailure(entry.status)) continue;
    const entries = failedByModule.get(entry.moduleId) ?? [];
    failedByModule.set(entry.moduleId, [...entries, entry]);
  }
  return project.modules.flatMap(module => {
    const failed = failedByModule.get(module.id);
    if (!failed) return [];
    const testIds = failed.every(entry => entry.testId !== undefined)
      ? [...new Set(failed.map(entry => entry.testId))]
      : undefined;
    return [{...module, testIds}];
  });
}
