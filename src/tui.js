import {homedir} from 'node:os';
import {relative, resolve} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {render, useApp, useInput, usePaste, useStdout, useWindowSize} from 'ink';
import {createElement as h, useCallback, useEffect, useRef, useState} from 'react';
import {getLayout, getOverlayGeometry, getReadyGeometry, windowStart, Workspace} from './tui-view.js';
import {getDiffLayout, peerItemAtRow, peerReportItemAtRow} from './tui-detail.js';
import {applyRunEvent, createRun, failedModules, finishRun, isFailure} from './tui-run.js';

const usableText = value => stripVTControlCharacters(String(value ?? ''))
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '');

function move(key, index, length, pageSize) {
  if (key.home) return 0;
  if (key.end) return Math.max(0, length - 1);
  const step = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -pageSize : key.pageDown ? pageSize : 0;
  return Math.max(0, Math.min(length - 1, index + step));
}

const navigation = key => key.upArrow || key.downArrow || key.pageUp || key.pageDown || key.home || key.end;
const matches = (query, value) => query.trim().toLowerCase().split(/\s+/u).every(word => value.toLowerCase().includes(word));

function peerItems(project) {
  return project.modules.filter(module => module.kind === 'peer-review').flatMap(module => {
    const items = module.checklist?.length ? module.checklist : [{id: module.id, name: module.name, command: module.command}];
    return items.map(item => ({...item, id: `${module.id}:${item.id}`, module}));
  });
}

function detailsOutput(entry, run) {
  if (!entry) return [];
  const split = value => usableText(value).split('\n');
  const output = [];
  if (entry.stdout) output.push('stdout', ...split(entry.stdout));
  if (entry.stderr) output.push('stderr', ...split(entry.stderr));
  return output.length ? output : run?.logs ?? [];
}

function Verter({root, scan, launch, modulesDir, version, initialHistory = {}, saveHistory = () => {}, finish}) {
  const {exit} = useApp();
  const {stdout} = useStdout();
  const {columns, rows} = useWindowSize();
  const layout = getLayout(columns, rows);
  const [view, setView] = useState({screen: 'scanning'});
  const [request, setRequest] = useState({path: root});
  const [catalog, setCatalog] = useState(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [projectIndex, setProjectIndex] = useState(0);
  const [mode, setMode] = useState('autotest');
  const [overlay, setOverlay] = useState(null);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const [history, setHistory] = useState(initialHistory);
  const [run, setRun] = useState(null);
  const [peer, setPeer] = useState({items: [], index: 0});
  const [failedOnly, setFailedOnly] = useState(false);
  const [entryId, setEntryId] = useState(null);
  const [logOffset, setLogOffset] = useState(0);
  const [logColumn, setLogColumn] = useState(0);
  const active = useRef(null);
  const runs = useRef(new Map());
  const lastStatus = useRef('idle');
  const runRef = useRef(null);
  const scanRoot = catalog?.root ?? request.path;
  const allProjects = catalog?.projects ?? [];
  const projects = allProjects.filter(project => matches(query,
    [project.name, project.id, relative(scanRoot, project.path)].join(' ')));
  const project = view.project ?? projects[projectIndex];
  const entries = (run?.entries ?? []).filter(entry => !failedOnly || isFailure(entry.status));
  const focusedIndex = entries.findIndex(entry => entry.id === entryId);
  const firstFailure = entries.findIndex(entry => isFailure(entry.status));
  const entryIndex = focusedIndex >= 0 ? focusedIndex : run?.finishedAt
    ? Math.max(0, firstFailure)
    : Math.max(0, entries.length - 1);
  const entry = entries[entryIndex];
  const logs = view.screen === 'diff' ? detailsOutput(entry, run) : run?.logs ?? [];
  const diff = view.screen === 'diff' ? getDiffLayout(layout, entry, logs) : null;
  const peerItem = peer.items[peer.index];

  useEffect(() => {
    let current = true;
    Promise.resolve().then(() => scan(request.path)).then(report => {
      if (!current) return;
      const detected = report.projects.find(candidate => candidate.path === report.root);
      setCatalog(report);
      setView(detected ? {screen: 'ready', project: detected} : {screen: 'projects'});
    }).catch(error => {
      if (!current) return;
      lastStatus.current = 'error';
      setView({screen: 'error', message: error.message});
    });
    return () => { current = false; };
  }, [scan, request]);

  const quit = useCallback((status = lastStatus.current) => {
    finish(status);
    exit();
  }, [finish, exit]);

  const stop = useCallback((exitAfter) => {
    const operation = active.current;
    if (!operation) {
      if (exitAfter) quit('cancelled');
      return;
    }
    operation.exitAfter ||= exitAfter;
    operation.controller.abort();
    setRun(previous => previous ? {...previous, stopping: true} : null);
  }, [quit]);

  useEffect(() => {
    const interrupt = () => stop(true);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    return () => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      active.current?.controller.abort();
      active.current = null;
    };
  }, [stop]);

  const ticking = run !== null && !run.finishedAt;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [ticking]);

  function remember(candidate, summary) {
    setHistory(previous => ({...previous, [candidate.path]: summary}));
    void saveHistory(candidate.path, summary);
  }

  function rescan(path = scanRoot) {
    setOverlay(null);
    setView({screen: 'scanning'});
    setCatalog(null);
    setQuery('');
    setSearching(false);
    setProjectIndex(0);
    setNotice('');
    setRequest({path});
  }

  function choose(candidate) {
    setSearching(false);
    setNotice('');
    setView({screen: 'ready', project: candidate});
  }

  function changeMode(value) {
    setNotice('');
    setMode(value ?? (mode === 'autotest' ? 'peer-review' : 'autotest'));
    if (view.screen === 'projects' && project) choose(project);
  }

  function updateRun(next) {
    runRef.current = next;
    setRun(next);
  }

  function openStop(exitAfter = false) {
    setOverlay({
      type: 'stop', exitAfter, selected: 1,
      items: [{id: 'stop', label: exitAfter ? 'Stop and quit' : 'Stop run'}, {id: 'continue', label: 'Continue'}],
    });
  }

  async function startAutotest(candidate, onlyFailed = false) {
    if (!candidate || active.current) return;
    const previous = onlyFailed ? runs.current.get(candidate.path) : undefined;
    const modules = onlyFailed ? failedModules(candidate, previous)
      : candidate.modules.filter(module => module.kind === 'autotest');
    if (!modules.length) {
      setNotice(onlyFailed ? 'No failed checks to rerun.' : 'No autotest modules installed.');
      return;
    }
    const operation = {controller: new AbortController(), exitAfter: false};
    active.current = operation;
    setOverlay(null);
    setNotice('');
    setMode('autotest');
    setFailedOnly(false);
    setEntryId(null);
    setNow(Date.now());
    setView({screen: 'run', project: candidate});
    updateRun(createRun(modules, previous));

    let report;
    try {
      report = await launch({...candidate, modules}, {
        signal: operation.controller.signal,
        onEvent: event => {
          if (active.current === operation) updateRun(applyRunEvent(runRef.current, event, modules));
        },
      });
    } catch (error) {
      report = {status: 'error', message: error.message};
    }
    if (active.current !== operation) return;
    active.current = null;
    const finished = finishRun(runRef.current, report);
    updateRun(finished);
    setNow(finished.finishedAt);
    setOverlay(current => current?.type === 'stop' ? null : current);
    runs.current.set(candidate.path, finished);
    lastStatus.current = finished.status;
    if (finished.status !== 'cancelled') {
      remember(candidate, {status: finished.status, passed: finished.passed, total: finished.total});
    }
    if (operation.exitAfter) quit('cancelled');
  }

  function startSelected() {
    if (mode === 'autotest') {
      void startAutotest(project);
      return;
    }
    const items = peerItems(project);
    if (!items.length) {
      setNotice('No peer-review modules installed.');
      return;
    }
    setNotice('');
    setPeer({items, index: 0});
    setView({screen: 'peer', project});
  }

  function editPeerItem(id, patch) {
    setPeer(previous => ({
      ...previous,
      items: previous.items.map(item => item.id === id ? {...item, ...patch} : item),
    }));
  }

  async function runPeerCommand() {
    if (!peerItem?.command || active.current) return;
    const operation = {controller: new AbortController(), exitAfter: false};
    active.current = operation;
    setNotice('');
    setPeer(previous => ({...previous, busy: true}));
    let result;
    try {
      const module = {...peerItem.module, command: peerItem.command};
      const report = await launch({...project, modules: [module]}, {signal: operation.controller.signal});
      result = report.results[0] ?? {status: report.status, stderr: report.message};
    } catch (error) {
      result = {status: 'error', stderr: error.message};
    }
    if (active.current !== operation) return;
    active.current = null;
    setOverlay(current => current?.type === 'stop' ? null : current);
    if (operation.exitAfter) {
      quit('cancelled');
      return;
    }
    editPeerItem(peerItem.id, {result});
    setPeer(previous => ({...previous, busy: false}));
  }

  function finishPeer() {
    if (peer.items.some(item => !item.mark)) {
      setNotice('Mark every checklist item with y or n.');
      return;
    }
    setNotice('');
    const passed = peer.items.filter(item => item.mark === 'yes').length;
    const status = passed === peer.items.length ? 'passed' : 'failed';
    lastStatus.current = status;
    remember(project, {status, passed, total: peer.items.length});
    setView({screen: 'peer-report', project});
  }

  function openDiff() {
    if (!entry) return;
    setNotice('');
    setEntryId(entry.id);
    setLogOffset(0);
    setLogColumn(0);
    setView({screen: 'diff', project});
  }

  function toggleFailed() {
    setFailedOnly(value => !value);
    setEntryId(null);
    setNotice('');
  }

  const canRetry = project && !active.current && failedModules(project, runs.current.get(project.path)).length > 0;
  const commands = [
    ['autotest', 'Mode: Autotest', 'm', Boolean(project) && !active.current, () => {
      changeMode('autotest');
      setView({screen: 'ready', project});
    }],
    ['peer', 'Mode: Peer review', 'm', Boolean(project) && !active.current, () => {
      changeMode('peer-review');
      setView({screen: 'ready', project});
    }],
    ['retry', 'Rerun failed checks', 'r', canRetry, () => void startAutotest(project, true)],
    ['failures', failedOnly ? 'Show all checks' : 'Show only failed checks', 'f', view.screen === 'run', toggleFailed],
    ['output', 'Open selected output', 'enter', view.screen === 'run' && Boolean(entry), openDiff],
    ['stop', 'Stop active command', 'esc', Boolean(active.current), () => openStop()],
    ['rescan', 'Rescan folder', 'ctrl+r', !active.current, () => rescan()],
    ['folder', 'Open another folder', 'd', !active.current, () => setOverlay({type: 'folder', input: scanRoot})],
    ['projects', 'Show projects', '/', Boolean(catalog) && !active.current, () => setView({screen: 'projects'})],
    ['quit', 'Quit Verter', 'q', true, () => active.current ? openStop(true) : quit()],
  ];
  const paletteItems = overlay?.type === 'palette' ? commands
    .filter(([, label, , enabled]) => enabled && matches(overlay.input, label))
    .map(([id, label, key]) => ({id, label, key})) : [];
  const visibleOverlay = overlay?.type === 'palette' ? {...overlay, items: paletteItems} : overlay;

  function submitOverlay(itemIndex = overlay.selected) {
    if (overlay.type === 'palette') {
      const action = commands.find(([id]) => id === paletteItems[itemIndex]?.id);
      if (!action) return;
      setOverlay(null);
      action[4]();
    } else if (overlay.type === 'folder') {
      const folder = overlay.input.trim().replace(/^~(?=\/|$)/u, homedir());
      if (folder) rescan(resolve(scanRoot, folder));
    } else if (overlay.type === 'comment') {
      editPeerItem(overlay.id, {comment: overlay.input.trim()});
      setOverlay(null);
    } else if (overlay.type === 'stop') {
      setOverlay(null);
      if (itemIndex === 0) stop(overlay.exitAfter);
    }
  }

  function appendInput(text) {
    const input = usableText(text).replace(/\s+/gu, ' ');
    if (overlay && overlay.type !== 'stop') {
      setOverlay(previous => ({...previous, input: (previous.input + input).slice(0, 4096), selected: 0}));
    } else if (searching) {
      setQuery(previous => (previous + input).slice(0, 256));
      setProjectIndex(0);
    }
  }

  function handleText(input, key) {
    if (key.backspace || key.delete) {
      const trim = value => Array.from(value).slice(0, -1).join('');
      if (overlay) setOverlay(previous => ({...previous, input: trim(previous.input), selected: 0}));
      else {
        setQuery(trim);
        setProjectIndex(0);
      }
    } else if (key.ctrl && input === 'u') {
      if (overlay) setOverlay(previous => ({...previous, input: '', selected: 0}));
      else {
        setQuery('');
        setProjectIndex(0);
      }
    } else if (input && !key.ctrl && !key.meta && !/[\p{Cc}\p{Cf}]/u.test(input)) {
      appendInput(input);
    }
  }

  function scrollDiff(key) {
    const offset = Math.min(logOffset, diff.maxOffset);
    const column = Math.min(logColumn, diff.maxColumn);
    setLogOffset(move(key, offset, diff.maxOffset + 1, diff.limit));
    const step = Math.max(8, Math.floor(layout.logWidth / 2));
    if (key.leftArrow) setLogColumn(Math.max(0, column - step));
    if (key.rightArrow) setLogColumn(Math.min(diff.maxColumn, column + step));
  }

  function movePeer(index) {
    setPeer(previous => ({...previous, index}));
    setNotice('');
  }

  function mouse(input) {
    const match = /^\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(input);
    if (!match) return false;
    const [, code, x, y, edge] = match;
    if (edge !== 'M' || layout.tooSmall) return true;
    const button = Number(code) & 67;
    const column = Number(x);
    const row = Number(y);
    const wheel = button === 64 || button === 65;
    const step = button === 64 ? -1 : 1;
    const indexAt = (length, selected, limit, delta) => {
      if (delta < 0 || delta >= limit) return -1;
      const index = windowStart(length, selected, limit) + delta;
      return index < length ? index : -1;
    };
    if (visibleOverlay) {
      const geometry = getOverlayGeometry(layout, visibleOverlay);
      const delta = row - geometry.rowTop;
      const items = visibleOverlay.items ?? [];
      const itemIndex = indexAt(items.length, visibleOverlay.selected ?? 0, geometry.listLimit, delta);
      if (wheel && visibleOverlay.items?.length) {
        setOverlay(previous => ({...previous, selected: Math.max(0,
          Math.min(visibleOverlay.items.length - 1, (previous.selected ?? 0) + step))}));
      } else if (button === 0 && items[itemIndex] &&
          column > geometry.left && column <= geometry.left + geometry.width) {
        setOverlay(previous => ({...previous, selected: itemIndex}));
      }
    } else if (view.screen === 'projects') {
      const next = wheel ? Math.max(0, Math.min(projects.length - 1, projectIndex + step))
        : indexAt(projects.length, projectIndex, layout.listLimit, Math.floor((row - layout.projectRowTop) / layout.projectRowStep));
      if ((wheel || button === 0) && next >= 0) setProjectIndex(next);
    } else if (view.screen === 'ready' && button === 0) {
      const geometry = getReadyGeometry(layout);
      if (column >= geometry.left && column < geometry.left + geometry.width) {
        if (row === geometry.rowTop) setMode('autotest');
        if (row === geometry.rowTop + geometry.rowStep) setMode('peer-review');
      }
    } else if (view.screen === 'run') {
      const next = wheel ? Math.max(0, Math.min(entries.length - 1, entryIndex + step))
        : indexAt(entries.length, entryIndex, layout.runListLimit, row - layout.runRowTop);
      if ((wheel || button === 0 && (!layout.wide || column > layout.sidebarWidth)) && entries[next]) {
        setEntryId(entries[next].id);
      }
    } else if (view.screen === 'diff' && wheel) {
      scrollDiff(button === 64 ? {upArrow: true} : {downArrow: true});
    } else if (view.screen === 'peer' || view.screen === 'peer-report') {
      const clicked = view.screen === 'peer' ? peerItemAtRow(layout, peer, row - 2, column)
        : peerReportItemAtRow(layout, peer, row - 2);
      const next = wheel ? Math.max(0, Math.min(peer.items.length - 1, peer.index + step))
        : clicked;
      if (!peer.busy && (wheel || button === 0) && next >= 0) movePeer(next);
    }
    return true;
  }

  usePaste(appendInput);
  useInput((input, key) => {
    if (mouse(input)) return;
    if (key.ctrl && input === 'c') {
      stop(true);
      return;
    }
    if (layout.tooSmall) {
      if (input === 'q' || key.escape && !active.current) {
        if (active.current) stop(true);
        else quit();
      }
      return;
    }
    if (key.ctrl && input === 'p') {
      setOverlay(previous => previous?.type === 'palette' ? null : {type: 'palette', input: '', selected: 0});
      return;
    }
    if (overlay) {
      if (key.escape) setOverlay(null);
      else if (key.return) submitOverlay();
      else if (overlay.type === 'stop' && input === 'y') submitOverlay(0);
      else if (overlay.type === 'stop' && input === 'n') setOverlay(null);
      else if (visibleOverlay.items && navigation(key)) {
        setOverlay(previous => ({...previous, selected: move(key, previous.selected, visibleOverlay.items.length, layout.listLimit)}));
      } else if (overlay.type !== 'stop') handleText(input, key);
      return;
    }
    if (searching) {
      if (key.escape) {
        setSearching(false);
        setQuery('');
        setProjectIndex(0);
      } else if (key.return) {
        if (project) choose(project);
        else setSearching(false);
      } else if (navigation(key)) {
        setProjectIndex(move(key, projectIndex, projects.length, layout.listLimit));
      } else handleText(input, key);
      return;
    }

    if (input === 'q') {
      if (active.current) openStop(true);
      else quit();
      return;
    }
    if (!active.current && key.ctrl && input === 'r') {
      rescan();
      return;
    }
    if (!active.current && input === '/' && catalog) {
      setView({screen: 'projects'});
      setSearching(true);
      return;
    }

    switch (view.screen) {
      case 'projects':
        if (key.escape && query) {
          setQuery('');
          setProjectIndex(0);
        } else if (key.escape) quit();
        else if (input === 'd') setOverlay({type: 'folder', input: scanRoot});
        else if (key.return && project) choose(project);
        else if (input === 'r' && canRetry) void startAutotest(project, true);
        else if (input === 'm' && project) changeMode();
        else if (navigation(key)) setProjectIndex(move(key, projectIndex, projects.length, layout.listLimit));
        break;
      case 'ready':
        if (key.escape) setView({screen: 'projects'});
        else if (key.tab || key.upArrow || key.downArrow || input === 'm') changeMode();
        else if (key.return) startSelected();
        break;
      case 'run':
        if (key.escape) {
          if (active.current) openStop();
          else setView({screen: 'ready', project});
        } else if (input === 'r' && !active.current) void startAutotest(project, true);
        else if (input === 'f') toggleFailed();
        else if (key.return) openDiff();
        else if (navigation(key) && entries.length) {
          setEntryId(entries[move(key, entryIndex, entries.length, layout.runListLimit)].id);
        }
        break;
      case 'diff':
        if (key.escape) {
          setNotice('');
          setView({screen: 'run', project});
        } else if (input === 'c' && diff.commandText) {
          const encoded = Buffer.from(diff.commandText, 'utf8').toString('base64');
          stdout.write(`\x1b]52;c;${encoded}\x07`);
          setNotice('Copy sent to terminal clipboard.');
        } else scrollDiff(key);
        break;
      case 'peer':
        if (key.escape) {
          if (active.current) openStop();
          else setView({screen: 'ready', project});
        } else if (!peer.busy && key.ctrl && input === 's') finishPeer();
        else if (!peer.busy && key.return) void runPeerCommand();
        else if (!peer.busy && navigation(key)) movePeer(move(key, peer.index, peer.items.length, layout.listLimit));
        else if (!peer.busy && peerItem) {
          if (input === 'y' || input === 'n') editPeerItem(peerItem.id, {mark: input === 'y' ? 'yes' : 'no'});
          if (input === 'c') setOverlay({type: 'comment', id: peerItem.id, input: peerItem.comment ?? ''});
        }
        break;
      case 'peer-report':
        if (key.escape) setView({screen: 'peer', project});
        else if (navigation(key)) movePeer(move(key, peer.index, peer.items.length, layout.listLimit));
        break;
      default:
        if (input === 'd') setOverlay({type: 'folder', input: scanRoot});
        else if (key.escape) quit();
    }
  });

  return h(Workspace, {
    layout, root: scanRoot, screen: view.screen, project, projects, projectIndex,
    totalProjects: allProjects.length, query, searching,
    supported: catalog?.supported ?? [], depth: catalog?.depth ?? 3, warnings: catalog?.warnings ?? [],
    mode, modulesDir, history, run, entries, entryIndex, failedOnly, logs,
    logOffset: Math.min(logOffset, diff?.maxOffset ?? 0), logColumn: Math.min(logColumn, diff?.maxColumn ?? 0),
    peer, overlay: visibleOverlay, notice, message: view.message, version, now, canRetry,
  });
}

export async function startTui(options) {
  let status = 'idle';
  const finish = value => { status = value; };
  const app = render(h(Verter, {...options, finish}), {
    alternateScreen: true,
    exitOnCtrlC: false,
    interactive: true,
  });
  const mouseEnabled = process.env.TERM !== 'dumb';
  if (mouseEnabled) process.stdout.write('\x1b[?1000h\x1b[?1006h');
  try {
    await app.waitUntilExit();
  } finally {
    if (mouseEnabled) process.stdout.write('\x1b[?1006l\x1b[?1000l');
  }
  return status;
}
