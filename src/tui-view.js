import {homedir} from 'node:os';
import {relative, sep} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {Box, Text} from 'ink';
import {createElement as h} from 'react';
import {DetailScreen, detailShortcuts} from './tui-detail.js';

const palette = {
  canvas: '#0B0A08',
  chrome: '#15120D',
  edge: '#4A3A1C',
  accent: '#F2B441',
  active: '#FF8A1F',
  ink: '#E8DCC0',
  muted: '#9C8B6A',
  positive: '#8FCB6B',
  negative: '#FF6B5E',
  selection: '#4A3A1C',
};
const noColor = Boolean(process.env.NO_COLOR);
const colors = noColor
  ? Object.fromEntries(Object.keys(palette).map(role => [role, undefined]))
  : palette;

const logo = [
  '██╗   ██╗███████╗██████╗ ████████╗███████╗██████╗',
  '██║   ██║██╔════╝██╔══██╗╚══██╔══╝██╔════╝██╔══██╗',
  '██║   ██║█████╗  ██████╔╝   ██║   █████╗  ██████╔╝',
  '╚██╗ ██╔╝██╔══╝  ██╔══██╗   ██║   ██╔══╝  ██╔══██╗',
  ' ╚████╔╝ ███████╗██║  ██║   ██║   ███████╗██║  ██║',
  '  ╚═══╝  ╚══════╝╚═╝  ╚═╝   ╚═╝   ╚══════╝╚═╝  ╚═╝',
];
const logoColors = noColor ? [] : [colors.accent, '#F4AC39', '#F7A333', '#FA9A2C', '#FC9125', colors.active];
const modes = [
  {id: 'autotest', label: 'Autotest', description: 'Automated checks'},
  {id: 'peer-review', label: 'Peer', description: 'Peer review checklist'},
];
const statuses = {
  passed: {symbol: '✓', color: colors.positive},
  failed: {symbol: '✗', color: colors.negative},
  error: {symbol: '✗', color: colors.negative},
  timeout: {symbol: '✗', color: colors.negative},
  running: {symbol: '⠹', color: colors.active},
  cancelled: {symbol: '·', color: colors.muted},
  skipped: {symbol: '·', color: colors.muted},
  pending: {symbol: '·', color: colors.muted},
};

export function getLayout(columns, rows) {
  const bodyRows = Math.max(1, rows - 4);
  const wide = columns >= 100;
  return {
    columns, rows, bodyRows, wide,
    tooSmall: columns < 80 || rows < 24,
    bodyTop: 3,
    sidebarWidth: wide ? Math.min(36, Math.floor(columns * 0.28)) : 0,
    projectRowTop: 6,
    projectRowStep: 2,
    runRowTop: 7,
    listLimit: Math.max(1, Math.floor((bodyRows - 4) / 2)),
    runListLimit: Math.max(1, Math.min(wide ? 6 : 14, bodyRows - 5)),
    logLimit: Math.max(1, bodyRows - 7),
    logWidth: Math.max(1, columns - 8),
  };
}

export function windowStart(length, selected, limit) {
  return Math.max(0, Math.min(selected - Math.floor(limit / 2), length - limit));
}

export function getReadyGeometry(layout) {
  const logoRows = layout.rows >= 28 ? logo.length : 1;
  const width = Math.max(1, Math.min(66, layout.columns - 6));
  const top = Math.max(0, Math.floor((layout.bodyRows - logoRows - 11) / 2));
  return {
    logoRows, width, top,
    left: 1 + Math.floor((layout.columns - width) / 2),
    rowTop: layout.bodyTop + top + logoRows + 6,
    rowStep: 2,
  };
}

export function getOverlayGeometry(layout, overlay) {
  const width = Math.max(1, Math.min(58, layout.columns - 8));
  const listLimit = Math.max(1, Math.min(6, layout.rows - 9));
  const choiceRows = Math.max(1, Math.min(listLimit, overlay.items?.length ?? 0));
  const height = ['palette', 'stop'].includes(overlay.type) ? choiceRows + 6 : 7;
  const left = Math.floor((layout.columns - width) / 2);
  const top = Math.max(0, Math.floor((layout.rows - height) / 2));
  return {width, left, top, height, listLimit, rowTop: top + 5};
}

function line(value) {
  return stripVTControlCharacters(String(value ?? ''))
    .replace(/[\r\n\t]/gu, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '');
}

function text(value, props = {}) {
  return h(Text, {color: colors.ink, wrap: 'truncate-end', ...props}, value);
}

function statusStyle(value) {
  return statuses[value] ?? statuses.pending;
}

function isFailure(status) {
  return status === 'failed' || status === 'timeout' || status === 'error';
}

function isComplete(status) {
  return status === 'passed' || isFailure(status);
}

function pathLabel(path) {
  const home = homedir();
  if (path === home) return '~';
  return path?.startsWith(home + sep) ? '~' + path.slice(home.length) : line(path);
}

function timeLabel(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000)) || 0;
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  return minutes + ':' + String(seconds % 60).padStart(2, '0');
}

function modeLabel(mode) {
  return mode === 'peer-review' ? 'Peer review' : 'Autotest';
}

function Rule({width, backgroundColor = colors.canvas}) {
  return text('─'.repeat(Math.max(0, width)), {color: colors.edge, backgroundColor});
}

function Card({width, active, backgroundColor = colors.chrome, children, ...layout}) {
  return h(Box, {
    width, paddingX: 1, flexDirection: 'column', flexShrink: 0,
    borderStyle: 'round', borderColor: active ? colors.accent : colors.edge,
    backgroundColor, borderBackgroundColor: backgroundColor,
    overflow: 'hidden', ...layout,
  }, children);
}

function Header({root, screen, project, mode, run, version, now, layout}) {
  let title = '';
  let right = pathLabel(root);
  let rightColor = colors.muted;
  if (screen === 'ready') {
    title = version ? 'v' + line(version).replace(/^v/u, '') : '';
    right = pathLabel(project?.path ?? root);
  } else if (screen === 'projects') {
    title = 'projects';
  } else if (screen === 'scanning' || screen === 'error') {
    title = 'projects';
  } else if (project) {
    title = line(project.name) + ' · ' + modeLabel(mode);
    right = pathLabel(project.path);
  }
  if (run?.startedAt && (screen === 'run' || screen === 'diff')) {
    const status = statusStyle(run.status ?? 'running');
    right = status.symbol + ' ' + timeLabel((run.finishedAt ?? now ?? Date.now()) - run.startedAt);
    rightColor = status.color;
  }

  return h(Box, {
    flexDirection: 'column', flexShrink: 0, backgroundColor: colors.chrome,
  },
  h(Box, {paddingX: 2, gap: 2, height: 1, justifyContent: 'space-between'},
    h(Box, {minWidth: 0, flexGrow: 1, flexShrink: 1},
      h(Box, {flexShrink: 0}, text('◆ verter', {color: colors.accent, bold: true})),
      title && text(' ' + title, {bold: true, wrap: 'truncate-end'}),
    ),
    h(Box, {maxWidth: project && screen !== 'ready' ? '35%' : '48%', flexShrink: 0},
      text(right, {color: rightColor, wrap: 'truncate-middle'}),
    ),
  ),
  h(Rule, {width: layout.columns, backgroundColor: colors.chrome}),
  );
}

function Ready({layout, project, mode, modulesDir}) {
  const geometry = getReadyGeometry(layout);
  const installed = project?.modules ?? [];
  const markers = [...new Set(installed.flatMap(module =>
    (module.project?.markers ?? []).map(marker => marker.split('/').at(-1))))];
  const metadata = project?.features ?? project?.tags ?? markers;
  const current = installed.filter(module => module.kind === mode);
  return h(Box, {
    width: '100%', height: '100%', flexDirection: 'column',
    alignItems: 'center', paddingTop: geometry.top,
  },
  h(Box, {flexDirection: 'column', marginBottom: 2, flexShrink: 0},
    ...(geometry.logoRows === 1 ? [text('◆ verter', {
      key: 'compact', color: colors.accent, bold: true,
    })] : logo.map((row, index) => text(row, {key: index, color: logoColors[index], bold: true}))),
  ),
  h(Card, {width: geometry.width, paddingY: 1},
    h(Box, {gap: 1, marginBottom: 1},
      text('●', {color: colors.positive}),
      text('Project found'),
      text(line(project?.name), {color: colors.accent, bold: true}),
      Array.isArray(metadata) && metadata.length > 0 && text(metadata.slice(0, 3).map(line).join(' · '), {color: colors.muted}),
    ),
    ...modes.map(({id, label, description}, index) => {
      const selected = id === mode;
      const available = installed.some(module => module.kind === id);
      const foreground = selected ? colors.canvas : colors.ink;
      return h(Box, {
        key: id, width: '100%', paddingX: 1, marginBottom: index === 0 ? 1 : 0,
        gap: 1, backgroundColor: selected ? colors.accent : undefined,
        'aria-label': label, 'aria-role': 'menuitem',
      },
      text(selected ? '❯' : ' ', {color: foreground, bold: true}),
      text(label, {color: foreground, bold: selected}),
      text(available ? description : 'No modules installed', {
        color: selected ? foreground : colors.muted,
      }),
      );
    }),
    installed.length === 0 && modulesDir && text('Modules: ' + pathLabel(modulesDir), {
      color: colors.muted, wrap: 'truncate-middle',
    }),
    installed.length > 0 && current.length === 0 && text('Select another mode to continue.', {color: colors.muted}),
  ));
}

function EmptyProjects({layout, root, supported, depth = 3}) {
  const values = (supported ?? []).map(project => line(project?.name ?? project)).filter(Boolean);
  const names = values.slice(0, 4).join(' · ') + (values.length > 4 ? ' · +' + (values.length - 4) : '');
  return h(Box, {width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center'},
    h(Card, {width: Math.min(66, layout.columns - 6), paddingY: 1},
      text('No projects found', {color: colors.accent, bold: true}),
      text('Searched ' + pathLabel(root), {wrap: 'truncate-middle'}),
      text('Up to ' + depth + ' levels deep', {color: colors.muted}),
      text(names ? 'Recognized: ' + names : 'Install a module to recognize additional projects.', {color: colors.muted}),
      h(Box, {gap: 2, marginTop: 1},
        text('d  Other folder', {color: colors.active}),
        text('ctrl+r  Rescan', {color: colors.active}),
      ),
    ),
  );
}

function historyLabel(result) {
  if (!result) return '· not run';
  if (result.status === 'passed') return '✓ passed';
  if (result.status === 'cancelled') return '· stopped';
  return '✗ ' + (result.total > 0 ? result.passed + '/' + result.total : 'failed');
}

function Projects({layout, root, projects, projectIndex, searching, query, totalProjects, supported, depth, history, warnings}) {
  if (!projects.length && !query && !searching && !(totalProjects > 0)) {
    return h(EmptyProjects, {layout, root, supported, depth});
  }

  const start = windowStart(projects.length, projectIndex, layout.listLimit);
  const visible = projects.slice(start, start + layout.listLimit);
  const found = totalProjects ?? projects.length;
  let heading = 'Found ' + found + (found === 1 ? ' project' : ' projects');
  if (searching || query) heading = '/ ' + line(query) + (searching ? '▏' : '') + '  ·  ' + projects.length + ' matches';
  return h(Box, {paddingX: 2, paddingTop: 1, width: '100%', height: '100%', flexDirection: 'column'},
    h(Box, {marginBottom: 1}, text(heading, {color: searching ? colors.accent : colors.muted})),
    ...visible.map((project, index) => {
      const selected = start + index === projectIndex;
      const foreground = selected ? colors.canvas : colors.ink;
      const folder = relative(root, project.path);
      const result = history?.[project.path];
      return h(Box, {
        key: project.path, backgroundColor: selected ? colors.accent : undefined,
        paddingX: 1, marginBottom: 1, gap: 2, flexShrink: 0, height: 1,
      },
      h(Box, {minWidth: 0, flexShrink: 1, width: '40%', gap: 1},
        text(selected ? '❯' : ' ', {color: foreground, bold: true}),
        text(line(project.name), {color: foreground, bold: selected, wrap: 'truncate-middle'}),
      ),
      h(Box, {minWidth: 0, flexGrow: 1, flexShrink: 1},
        text(line(folder || '.'), {color: selected ? foreground : colors.muted, wrap: 'truncate-middle'}),
      ),
      h(Box, {flexShrink: 0},
        text(historyLabel(result), {color: selected ? foreground : statusStyle(result?.status).color}),
      ));
    }),
    !projects.length && text('No matching projects', {color: colors.muted}),
    projects.length > layout.listLimit && text((projectIndex + 1) + ' / ' + projects.length, {color: colors.muted}),
    warnings?.length > 0 && text(line(warnings[0]), {color: colors.active}),
  );
}

function StageRail({layout, stages, currentStage}) {
  return h(Box, {width: layout.sidebarWidth, height: '100%', flexShrink: 0, backgroundColor: colors.chrome},
    h(Box, {
      flexDirection: 'column', flexGrow: 1, minWidth: 0, paddingX: 1, paddingTop: 1,
      overflow: 'hidden',
    },
    h(Box, {marginBottom: 1}, text('STAGES', {color: colors.muted})),
    ...stages.slice(0, layout.bodyRows - 3).map(stage => {
      const selected = currentStage?.id === stage.id;
      const status = statusStyle(stage.status);
      return h(Box, {
        key: stage.id, paddingX: 1, marginBottom: layout.bodyRows >= stages.length * 2 + 3 ? 1 : 0, gap: 1,
        backgroundColor: selected ? colors.accent : undefined,
      },
      text(status.symbol, {color: selected ? colors.canvas : status.color, bold: selected}),
      text(line(stage.name ?? stage.id) + (stage.total > 0 ? ' ' + stage.completed + '/' + stage.total : ''), {
        color: selected ? colors.canvas : stage.status === 'pending' ? colors.muted : colors.ink,
        bold: selected,
      }),
      );
    })),
    h(Box, {width: 1, flexDirection: 'column', flexShrink: 0},
      ...Array.from({length: layout.bodyRows}, (_, index) => text('│', {key: index, color: colors.edge})),
    ),
  );
}

function showWhitespace(value) {
  return line(String(value ?? '').replaceAll('\r', '\\r').replaceAll('\t', '\\t'));
}

function DiffPreview({entry}) {
  const expected = String(entry.expected ?? '').split('\n');
  const got = String(entry.got ?? '').split('\n');
  const common = Math.min(expected.length, got.length);
  const different = expected.findIndex((value, index) => value !== got[index]);
  const mismatch = different >= 0 ? different : common === got.length ? common - 1 : common;
  const canCompare = entry.expected !== undefined && entry.got !== undefined;
  return h(Card, {active: true, paddingY: 0},
    text('DIFF · ' + line(entry.name) + (canCompare ? ' · line ' + (mismatch + 1) : ''), {color: colors.accent, bold: true}),
    canCompare && text('− expected  ' + showWhitespace(expected[mismatch]) + (mismatch < expected.length - 1 ? '$' : ''), {color: colors.positive}),
    canCompare && text('+ got       ' + showWhitespace(got[mismatch]) + (mismatch < got.length - 1 ? '$' : ''), {color: colors.negative}),
    entry.message && text(line(entry.message), {color: colors.muted}),
    !canCompare && !entry.message && text('Press enter to inspect this check.', {color: colors.muted}),
  );
}

function RunFeed({layout, entries, entryIndex, failedOnly, run, now}) {
  const completedByStage = new Map();
  for (const entry of run?.entries ?? entries) {
    if (isComplete(entry.status)) {
      completedByStage.set(entry.stage, (completedByStage.get(entry.stage) ?? 0) + 1);
    }
  }
  const stages = (run?.stages ?? []).map(stage => ({
    ...stage, completed: completedByStage.get(stage.id) ?? 0,
  }));
  const start = windowStart(entries.length, entryIndex, layout.runListLimit);
  const visible = entries.slice(start, start + layout.runListLimit);
  const currentStage = stages.find(stage => stage.id === run?.activeStageId) ??
    stages.find(stage => stage.status === 'running') ??
    stages.find(stage => stage.id === entries.at(-1)?.stage);
  const completed = run?.completed ?? entries.filter(entry => isComplete(entry.status)).length;
  const total = Math.max(completed, run?.total ?? entries.length);
  const failed = run?.failed ?? entries.filter(entry => isFailure(entry.status)).length;
  const passed = run?.passed ?? entries.filter(entry => entry.status === 'passed').length;
  const width = Math.min(28, Math.floor(layout.columns / 3));
  const filled = total ? Math.min(width, Math.round(completed / total * width)) : 0;
  const entry = entries[entryIndex];
  const failedEntry = entry && isFailure(entry.status) ? entry : entries.find(check => isFailure(check.status));
  const logs = run?.logs ?? run?.log;
  const result = run?.finishedAt ? statusStyle(run.status) : undefined;

  return h(Box, {width: '100%', height: '100%', overflow: 'hidden'},
    layout.wide && h(StageRail, {layout, stages, currentStage}),
    h(Box, {paddingX: 2, paddingTop: 1, flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'column'},
      h(Box, {gap: 1, marginBottom: 1, height: 1, flexShrink: 0},
        result ? h(Text, null,
          text('✓ ' + passed + ' passed', {color: colors.positive}),
          text('   ✗ ' + failed + ' failed', {color: colors.negative}),
          text('   ' + timeLabel((run.finishedAt ?? now ?? Date.now()) - run.startedAt), {color: colors.muted}),
          (run.status === 'cancelled' || run.status === 'error') &&
            text('   ' + result.symbol + ' ' + (run.status === 'error' ? 'Error' : 'Stopped'), {color: result.color}),
        ) : h(Text, null,
          text(run?.stopping ? 'Stopping ' : line(currentStage?.name ?? 'Checks') + ' '),
          text('█'.repeat(filled), {color: colors.accent}),
          text('░'.repeat(width - filled), {color: colors.edge}),
          text(' ' + completed + '/' + total),
          failed > 0 && text(' ✗ ' + failed, {color: colors.negative}),
        ),
        failedOnly && text('· failures only', {color: colors.active}),
      ),
      h(Card, {backgroundColor: colors.canvas, marginBottom: 1},
        ...visible.map((entry, index) => {
          const selected = start + index === entryIndex;
          const status = statusStyle(entry.status);
          return h(Box, {key: entry.id, gap: 1, backgroundColor: selected ? colors.selection : undefined},
            text(selected ? '❯' : ' ', {color: colors.accent}),
            text(status.symbol + ' ' + line(entry.name), {color: status.color, bold: selected}),
          );
        }),
        visible.length === 0 && text(
          failedOnly ? 'No failed checks' : run?.finishedAt ? line(run.message || 'No check results were recorded.') : 'Waiting for checks…',
          {color: !failedOnly && run?.finishedAt && run.status === 'error' ? colors.negative : colors.muted},
        ),
      ),
      layout.wide && failedEntry && h(DiffPreview, {entry: failedEntry}),
      run?.message && (visible.length > 0 || failedOnly) && text(line(run.message), {color: colors.negative}),
      logs?.length > 0 && text(line(logs.at(-1)?.text ?? logs.at(-1)), {color: colors.muted}),
    ),
  );
}

function Overlay({layout, overlay}) {
  const geometry = getOverlayGeometry(layout, overlay);
  const items = overlay.items ?? [];
  const selection = overlay.selected ?? 0;
  const start = windowStart(items.length, selection, geometry.listLimit);
  const visible = items.slice(start, start + geometry.listLimit);
  const palette = overlay.type === 'palette';
  const choices = visible.map((item, index) => {
    const selected = start + index === selection;
    return h(Box, {
      key: item.id, justifyContent: 'space-between', paddingX: 1, gap: 1,
      backgroundColor: selected ? colors.selection : undefined,
    },
    h(Box, {flexShrink: 1, minWidth: 0}, text((selected ? '❯ ' : '  ') + line(item.label), {bold: selected})),
    item.key && text(line(item.key), {color: colors.muted}),
    );
  });
  return h(Card, {
    position: 'absolute', top: geometry.top, left: geometry.left,
    width: geometry.width, height: geometry.height, paddingY: 1, active: true,
  },
  overlay.type === 'stop' ? h(Box, {flexDirection: 'column'},
    text('Stop this run?', {color: colors.accent, bold: true}),
    text('The active check will be cancelled.', {color: colors.muted}),
    ...choices,
  ) : h(Box, {flexDirection: 'column'},
    !palette && text(overlay.type === 'folder' ? 'Open another folder' : 'Peer review comment', {
      color: colors.accent, bold: true,
    }),
    h(Box, {gap: 1, minWidth: 0},
      text('❯', {color: colors.active, bold: true}),
      text(line(overlay.input) + '▏', {wrap: 'truncate-start'}),
    ),
    palette && h(Rule, {width: geometry.width - 4, backgroundColor: colors.chrome}),
    palette && choices,
    palette && visible.length === 0 && text('No matching commands', {color: colors.muted}),
  ));
}

function shortcuts(props) {
  const {screen, searching, overlay, run, entries, entryIndex, canRetry} = props;
  if (overlay?.type === 'stop') return [['↑↓', 'select'], ['enter', 'apply'], ['esc', 'keep running']];
  if (overlay?.type === 'palette') return [['↑↓', 'select'], ['enter', 'apply'], ['esc', 'close']];
  if (overlay) return [['enter', overlay.type === 'folder' ? 'open' : 'save'], ['esc', 'close']];
  if (props.layout.tooSmall) return [['q', 'quit']];
  if (searching) return [['↑↓', 'select'], ['enter', 'open'], ['esc', 'clear search']];
  if (screen === 'projects') return [['enter', 'open'], ['/', 'search'], ['d', 'folder'], ['ctrl+r', 'rescan'], ['ctrl+p', 'commands'], ['q', 'quit']];
  if (screen === 'ready') return [['enter', 'start'], ['↑↓', 'mode'], ['ctrl+p', 'commands'], ['esc', 'projects'], ['q', 'quit']];
  if (screen === 'run') return [
    ['↑↓', 'checks'],
    ...(entries.length ? [['enter', isFailure(entries[entryIndex]?.status) ? 'diff' : 'output']] : []),
    ...(canRetry ? [['r', 'retry failed']] : []), ['f', 'failures'],
    ['esc', run?.finishedAt ? 'back' : 'stop'], ['ctrl+p', 'commands'],
  ];
  if (screen === 'diff' || screen === 'peer' || screen === 'peer-report') return [...detailShortcuts(props), ['ctrl+p', 'commands']];
  if (screen === 'error') return [['d', 'folder'], ['ctrl+r', 'rescan'], ['ctrl+p', 'commands'], ['q', 'quit']];
  return [['q', 'quit']];
}

function Footer(props) {
  const {layout, notice} = props;
  let room = layout.columns - 4;
  const hints = [];
  if (!notice) for (const [key, caption] of shortcuts(props)) {
    const width = key.length + caption.length + 3;
    if (room < width) break;
    room -= width;
    hints.push(h(Text, {key},
      text(key, {color: colors.active, bold: true}),
      text(' ' + caption + '  ', {color: colors.muted}),
    ));
  }
  return h(Box, {flexDirection: 'column', flexShrink: 0, backgroundColor: colors.canvas},
    h(Rule, {width: layout.columns}),
    h(Box, {height: 1, paddingX: 2},
      notice ? text(line(notice), {color: colors.accent}) : hints,
    ),
  );
}

function Body(props) {
  if (props.layout.tooSmall) return h(Box, {
    width: '100%', height: '100%', flexDirection: 'column', justifyContent: 'center', alignItems: 'center',
  },
  text('Increase terminal size', {color: colors.accent, bold: true}),
  text('Verter requires at least 80 × 24.', {color: colors.muted}),
  );
  switch (props.screen) {
    case 'ready': return h(Ready, props);
    case 'projects': return h(Projects, props);
    case 'run': return h(RunFeed, props);
    case 'diff':
    case 'peer':
    case 'peer-report': return h(DetailScreen, {...props, colors, text, line, windowStart});
    case 'error':
    case 'scanning': return h(Box, {
      width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center',
    },
    props.screen === 'error'
      ? h(Card, {width: Math.min(66, props.layout.columns - 6), paddingY: 1},
        text('Could not scan this folder', {color: colors.negative, bold: true}),
        text(line(props.message), {color: colors.muted, wrap: 'wrap'}),
      )
      : text('⠹  Scanning for projects…', {color: colors.active}),
    );
    default: return null;
  }
}

export function Workspace(props) {
  const {layout, overlay} = props;
  const normalized = {projects: [], entries: [], ...props};
  if (layout.rows < 6 || layout.columns < 24) return text('Resize to 80 × 24', {color: colors.accent});
  return h(Box, {
    width: layout.columns, height: layout.rows, flexDirection: 'column',
    backgroundColor: colors.canvas, overflow: 'hidden',
  },
  h(Header, normalized),
  h(Box, {width: '100%', height: layout.bodyRows, flexShrink: 0, overflow: 'hidden'}, h(Body, normalized)),
  h(Footer, normalized),
  !layout.tooSmall && overlay && h(Overlay, {layout, overlay}),
  );
}
