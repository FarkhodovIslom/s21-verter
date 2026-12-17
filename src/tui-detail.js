import {Box} from 'ink';
import {createElement as h} from 'react';
import {stripVTControlCharacters} from 'node:util';

export function commandText(command) {
  if (!Array.isArray(command)) return typeof command === 'string' ? command : '';
  return command.map(argument => /^[\w./:@%+=-]+$/u.test(argument)
    ? argument : "'" + argument.replaceAll("'", "'\\''") + "'").join(' ');
}

function visibleCharacters(value) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, character => {
    if (character === '\t') return '\\t';
    if (character === '\r') return '\\r';
    const code = character.charCodeAt(0);
    return code <= 255 ? '\\x' + code.toString(16).padStart(2, '0') : '\\u' + code.toString(16);
  });
}

function numberedLines(value, type) {
  const content = typeof value === 'string' ? value : JSON.stringify(value);
  if (!content) return [{type, content: '(empty)'}];

  const lines = content.split('\n');
  const hasFinalNewline = lines.at(-1) === '';
  if (hasFinalNewline) lines.pop();
  return lines.map((part, index) => ({
    type,
    number: index + 1,
    content: visibleCharacters(part) + (index < lines.length - 1 || hasFinalNewline ? '$' : ' [no newline]'),
  }));
}

export function getDiffLayout(layout, entry, logs = []) {
  const lines = [];
  if (entry?.expected !== undefined || entry?.got !== undefined) {
    if (entry.expected !== undefined) lines.push({heading: 'Expected'}, ...numberedLines(entry.expected, 'expected'));
    if (entry.got !== undefined) lines.push({heading: 'Got'}, ...numberedLines(entry.got, 'got'));
  }
  if (entry?.message) {
    lines.push({heading: 'Details'}, ...String(entry.message).split('\n').map(content => ({content: visibleCharacters(content)})));
  }
  if (logs.length > 0) {
    lines.push({heading: 'Module output'}, ...logs.map(value => ({content: visibleCharacters(stripVTControlCharacters(String(value)))})));
  }
  if (!lines.length) lines.push({heading: 'No output was recorded for this check'});

  const lastNumber = lines.reduce((number, item) => Math.max(number, item.number ?? 0), 0);
  const numberWidth = Math.max(2, String(lastNumber).length);
  const width = Math.max(1, layout.logWidth - numberWidth - 4);
  const limit = Math.max(1, layout.logLimit);
  const longest = lines.reduce((length, item) => Math.max(length, Array.from(item.content ?? '').length), 0);

  return {
    lines,
    limit,
    width,
    numberWidth,
    maxOffset: Math.max(0, lines.length - limit),
    maxColumn: Math.max(0, longest - width),
    commandText: commandText(entry?.command),
  };
}

function Diff({layout, entries, entryIndex, logs, logOffset = 0, logColumn = 0, colors, text, line}) {
  const entry = entries[entryIndex];
  const diff = getDiffLayout(layout, entry, logs);
  const offset = Math.min(logOffset, diff.maxOffset);
  const column = Math.min(logColumn, diff.maxColumn);
  const page = diff.lines.slice(offset, offset + diff.limit);
  return h(Box, {paddingTop: 1, paddingX: 2, flexDirection: 'column', height: layout.bodyRows},
    text('DIFF · ' + line(entry?.name ?? 'Test output'), {bold: true, color: colors.accent}),
    text(diff.commandText ? '$ ' + line(diff.commandText) : 'Command unavailable', {color: colors.muted}),
    h(Box, {
      marginTop: 1,
      paddingX: 1,
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: colors.accent,
      borderBackgroundColor: colors.chrome,
      backgroundColor: colors.chrome,
      flexShrink: 0,
    }, ...page.map((item, index) => {
      const key = offset + index;
      if (item.heading) return text(item.heading, {key, color: colors.accent, bold: true});
      const sign = item.type === 'expected' ? '−' : item.type === 'got' ? '+' : ' ';
      const codeColor = item.type === 'expected' ? colors.positive : item.type === 'got' ? colors.negative : colors.ink;
      const content = Array.from(item.content).slice(column, column + diff.width).join('');
      const number = item.number == null ? '' : String(item.number);
      const prefix = sign + ' ' + number.padStart(diff.numberWidth) + '  ';
      return h(Box, {key},
        text(prefix, {color: colors.muted}),
        text(content || ' ', {color: codeColor}),
      );
    })),
    text(`Lines ${offset + 1}–${offset + page.length} of ${diff.lines.length} · Column ${column + 1}`, {color: colors.muted}),
  );
}

function peerSidebarWidth(layout) {
  return Math.min(42, Math.floor(layout.columns * 0.36));
}

function peerListHeight(layout) {
  return layout.wide ? layout.bodyRows : Math.min(10, Math.floor(layout.bodyRows / 2));
}

function peerListLimit(layout) {
  return Math.max(1, peerListHeight(layout) - 4);
}

function itemAtOffset(peer, start, limit, offset) {
  if (offset < 0 || offset >= limit) return -1;
  const index = start + offset;
  return index < peer.items.length ? index : -1;
}

function peerWindowStart(peer, limit) {
  return Math.max(0, Math.min(peer.index - Math.floor(limit / 2), peer.items.length - limit));
}

export function peerItemAtRow(layout, peer, row, column = 1) {
  if (!peer || (layout.wide && column >= peerSidebarWidth(layout))) return -1;
  const limit = peerListLimit(layout);
  return itemAtOffset(peer, peerWindowStart(peer, limit), limit, row - 4);
}

export function peerReportItemAtRow(layout, peer, row) {
  if (!peer) return -1;
  const limit = Math.max(1, layout.bodyRows - 7);
  return itemAtOffset(peer, peerWindowStart(peer, limit), limit, row - 7);
}

function peerCounts(items) {
  const yes = items.filter(item => item.mark === 'yes').length;
  const no = items.filter(item => item.mark === 'no').length;
  return {yes, no, open: items.length - yes - no};
}

function markStyle(mark, colors) {
  if (mark === 'yes') return {symbol: '✓', label: 'Yes', color: colors.positive};
  if (mark === 'no') return {symbol: '✗', label: 'No', color: colors.negative};
  return {symbol: '·', label: 'Unmarked', color: colors.muted};
}

function PeerChecklist({layout, peer, colors, text, line}) {
  const limit = peerListLimit(layout);
  const start = peerWindowStart(peer, limit);
  const counts = peerCounts(peer.items);
  return h(Box, {
    width: layout.wide ? peerSidebarWidth(layout) : layout.columns,
    height: peerListHeight(layout),
    flexDirection: 'column',
    flexShrink: 0,
    paddingTop: 1,
    paddingX: 2,
    backgroundColor: colors.chrome,
    borderStyle: layout.wide ? 'single' : undefined,
    borderTop: false,
    borderBottom: false,
    borderLeft: false,
    borderColor: colors.edge,
    borderBackgroundColor: colors.chrome,
    overflow: 'hidden',
  },
  text('CHECKLIST', {color: colors.accent, bold: true}),
  text(`${counts.yes + counts.no}/${peer.items.length} marked`, {color: colors.muted}),
  ...peer.items.slice(start, start + limit).map((item, index) => {
    const selected = index + start === peer.index;
    const mark = markStyle(item.mark, colors);
    return h(Box, {key: item.id, backgroundColor: selected ? colors.accent : undefined, flexShrink: 0},
      text(selected ? '› ' : '  ', {color: selected ? colors.canvas : colors.muted}),
      text(mark.symbol + ' ', {color: selected ? colors.canvas : mark.color}),
      text(line(item.name), {color: selected ? colors.canvas : colors.ink, bold: selected}),
    );
  }),
  peer.items.length > limit && text(`${peer.index + 1} of ${peer.items.length}`, {color: colors.muted}),
  );
}

function PeerItem({layout, peer, colors, text, line}) {
  const item = peer.items[peer.index];
  const height = layout.wide ? layout.bodyRows : layout.bodyRows - peerListHeight(layout);
  if (!item) return h(Box, {paddingX: 2}, text('No checklist items are installed for this project.', {color: colors.muted}));

  const mark = markStyle(item.mark, colors);
  const command = commandText(item.command);
  const result = item.result;
  const output = [result?.message, result?.stdout, result?.stderr].filter(Boolean).join('\n').trimEnd().split('\n').filter(Boolean);
  const outputLimit = Math.max(1, height - 8);
  return h(Box, {
    paddingTop: 1,
    paddingX: 2,
    flexDirection: 'column',
    flexGrow: 1,
    height,
    minWidth: 0,
    overflow: 'hidden',
  },
  text(line(item.name), {color: colors.accent, bold: true}),
  text(mark.symbol + ' ' + mark.label, {color: mark.color}),
  text(command ? '$ ' + line(command) : 'Manual check', {color: colors.muted}),
  item.comment && text('Note · ' + line(item.comment), {color: colors.ink}),
  peer.busy && text('⠹ Running command', {color: colors.active}),
  result && !peer.busy && text((result.status === 'passed' ? '✓ ' : '✗ ') + 'Command ' + result.status, {
    color: result.status === 'passed' ? colors.positive : colors.negative,
  }),
  output.length > outputLimit && text(`Showing last ${outputLimit} of ${output.length} lines`, {color: colors.muted}),
  ...output.slice(-outputLimit).map((value, index) => text(line(value), {key: index})),
  );
}

function PeerReview(props) {
  const {layout} = props;
  return h(Box, {height: layout.bodyRows, flexDirection: layout.wide ? 'row' : 'column', overflow: 'hidden'},
    h(PeerChecklist, props), h(PeerItem, props),
  );
}

function PeerReport({layout, peer, project, colors, text, line}) {
  const {yes, no, open} = peerCounts(peer.items);
  const limit = Math.max(1, layout.bodyRows - 7);
  const start = peerWindowStart(peer, limit);
  return h(Box, {height: layout.bodyRows, paddingTop: 1, paddingX: 2, flexDirection: 'column', overflow: 'hidden'},
    text('Peer review report', {bold: true, color: colors.accent}),
    text(line(project?.name), {color: colors.muted}),
    h(Box, {marginY: 1, gap: 3},
      text(`✓ ${yes} accepted`, {color: colors.positive}),
      text(`✗ ${no} rejected`, {color: colors.negative}),
      text(`· ${open} unmarked`, {color: colors.muted}),
    ),
    ...peer.items.slice(start, start + limit).map((item, index) => {
      const mark = markStyle(item.mark, colors);
      return h(Box, {key: item.id, backgroundColor: index + start === peer.index ? colors.selection : undefined},
        text(mark.symbol + ' ', {color: mark.color}),
        text(line(item.name) + (item.comment ? ' · ' + line(item.comment) : '')),
      );
    }),
    peer.items.length > limit && text(`${peer.index + 1} of ${peer.items.length}`, {color: colors.muted}),
  );
}

export function detailShortcuts({screen, entries, entryIndex, peer}) {
  if (screen === 'diff') {
    return [['↑↓←→', 'scroll'], ['pgup/pgdn', 'page'],
      ...(entries?.[entryIndex]?.command ? [['c', 'copy command']] : []), ['esc', 'back']];
  }
  if (screen === 'peer-report') {
    return [['↑↓', 'scroll'], ['esc', 'back'], ['q', 'quit']];
  }
  if (peer?.busy) return [['esc', 'stop command']];
  const item = peer?.items[peer.index];
  if (!item) return [['esc', 'back']];
  return [['↑↓', 'select'], ...(item.command ? [['enter', 'run']] : []),
    ['y/n', 'mark'], ['c', 'note'], ['ctrl+s', 'report'], ['esc', 'back']];
}

export function DetailScreen(props) {
  if (props.screen === 'diff') return h(Diff, props);
  const peerProps = {...props, peer: props.peer ?? {index: 0, items: []}};
  return h(props.screen === 'peer-report' ? PeerReport : PeerReview, peerProps);
}
