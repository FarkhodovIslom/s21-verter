#!/usr/bin/env node

import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {parseArgs, stripVTControlCharacters} from 'node:util';
import {discoverProjects, loadModules} from '../src/discovery.js';
import {launchProject} from '../src/launcher.js';

const exitCodes = {idle: 0, passed: 0, failed: 1, error: 2, cancelled: 130};

const help = `Verter · School 21 test launcher

Usage
  verter [options]         Open the full-screen workspace
  verter scan [options]    List projects in and under a directory
  verter run [options]     Run installed tests for a project root

Options
  -d, --dir <path>         Directory to scan (default: current directory)
  --modules-dir <path>     Installed modules (default: ~/.verter/modules)
  --demo                   Preview the workspace with a simulated module
  --test <id>              Run a single module (run only)
  --json                   Print a JSON report (scan and run)
  -h, --help               Show this help
  -V, --version            Show the version`;

function terminalText(value) {
  return stripVTControlCharacters(String(value)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '');
}

function printProjects(scan) {
  if (scan.projects.length === 0) {
    console.log(`No School 21 projects found under ${terminalText(scan.root)}.`);
  }

  for (const project of scan.projects) {
    const modules = project.modules.length;
    const count = modules === 1 ? '1 test' : `${modules} tests`;
    console.log(`${terminalText(project.name)}  ${terminalText(project.path)}  (${count})`);
  }
  for (const warning of scan.warnings) {
    console.error(terminalText(warning));
  }
}

function printReport(report) {
  for (const result of report.results) {
    console.log(`${result.status.toUpperCase()}  ${terminalText(result.name)}  (${result.durationMs} ms)`);
    if (result.status !== 'passed') {
      for (const detail of [result.message, result.stdout, result.stderr]) {
        if (detail?.trim()) {
          console.log(terminalText(detail).trimEnd());
        }
      }
    }
  }
  if (report.message) {
    console.error(terminalText(report.message));
  }
}

async function runHeadless(scan, {test, json, modulesDir}) {
  const found = await scan();
  const project = found.projects.find(candidate => candidate.path === found.root);
  if (!project) {
    throw new Error(`No project at ${found.root}. Use 'verter scan' to locate a project root.`);
  }

  const selected = test === undefined ? project.modules : project.modules.filter(module => module.id === test);
  const modules = selected.filter(module => module.command?.length);
  if (modules.length === 0) {
    if (selected.length > 0) throw new Error('Open the interactive Peer review mode to complete this checklist.');
    throw new Error(test === undefined
      ? `No tests installed for ${project.name} in ${modulesDir}.`
      : `Test "${test}" is unavailable for ${project.name}.`);
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const report = await launchProject({...project, modules}, {signal: controller.signal});
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReport(report);
    }
    return exitCodes[report.status];
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

async function main() {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {
      dir: {type: 'string', short: 'd', default: process.cwd()},
      'modules-dir': {type: 'string', default: join(homedir(), '.verter', 'modules')},
      demo: {type: 'boolean'},
      test: {type: 'string'},
      json: {type: 'boolean'},
      help: {type: 'boolean', short: 'h'},
      version: {type: 'boolean', short: 'V'},
    },
  });

  if (values.help) {
    console.log(help);
    return 0;
  }
  const version = async () => JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  if (values.version) {
    console.log(await version());
    return 0;
  }

  const [command] = positionals;
  if (positionals.length > 1 || (command !== undefined && command !== 'scan' && command !== 'run')) {
    throw new Error("Expected 'scan' or 'run'. See 'verter --help'.");
  }
  if (values.test !== undefined && command !== 'run') {
    throw new Error("'--test' can only be used with 'verter run'.");
  }
  if (values.json && command === undefined) {
    throw new Error("'--json' requires 'verter scan' or 'verter run'.");
  }

  const root = values.dir;
  const modulesDir = values['modules-dir'];
  const scan = async (directory = root) => discoverProjects(directory, await loadModules(modulesDir));

  if (values.demo) {
    if (command || !process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error("'--demo' opens the workspace and requires an interactive terminal.");
    }
    const {startTui} = await import('../src/tui.js');
    const {createDemo} = await import('../src/demo.js');
    const demo = await createDemo();
    try {
      return exitCodes[await startTui({...demo, version: await version()})];
    } finally {
      await demo.cleanup();
    }
  }

  if (command === 'run') {
    return runHeadless(scan, {test: values.test, json: values.json, modulesDir});
  }
  if (command === 'scan' || !process.stdin.isTTY || !process.stdout.isTTY) {
    const projects = await scan();
    if (values.json) {
      console.log(JSON.stringify(projects, null, 2));
    } else {
      printProjects(projects);
    }
    return 0;
  }

  const {startTui} = await import('../src/tui.js');
  const {openHistory} = await import('../src/tui-history.js');
  const status = await startTui({
    root, scan, launch: launchProject, modulesDir, version: await version(), ...await openHistory(modulesDir),
  });
  return exitCodes[status];
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`verter: ${terminalText(error.message)}`);
  process.exitCode = 2;
}
