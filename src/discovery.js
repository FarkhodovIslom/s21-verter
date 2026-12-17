import {lstat, readFile, readdir, realpath} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {parse as parseYaml} from 'yaml';

const BUILTIN_PROJECTS = [
  {
    id: 'c2-simplebashutils',
    name: 'C2_SimpleBashUtils',
    directoryNames: ['C2_SimpleBashUtils', 'SimpleBashUtils'],
    markers: ['src/cat', 'src/grep'],
  },
];
const IGNORED_DIRECTORIES = new Set(['build', 'dist', 'node_modules', 'target', 'vendor']);
const MAX_SCAN_DEPTH = 3;
const DEFAULT_TIMEOUT_MS = 60_000;
const ID_PATTERN = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;
const IMAGE_PATTERN = /^[a-z0-9][a-zA-Z0-9._/@:-]*$/;
const DIRECTORY_NAME_PATTERN = /^[^\/\\\u0000-\u001f\u007f]+$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isLabel(value) {
  return typeof value === 'string' && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function isId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isDirectoryName(value) {
  return isLabel(value) && DIRECTORY_NAME_PATTERN.test(value) && value !== '.' && value !== '..';
}

function isMarker(value) {
  return typeof value === 'string' && value.split('/').every(isDirectoryName);
}

function isCommand(value) {
  return Array.isArray(value) && isLabel(value[0]) &&
    value.every(argument => typeof argument === 'string' && !argument.includes('\0'));
}

function validateNamedEntries(entries, label) {
  if (!Array.isArray(entries)) {
    throw new Error(`Expected ${label} to be an array.`);
  }
  const ids = new Set();
  for (const entry of entries) {
    if (!isRecord(entry) || !isId(entry.id) || !isLabel(entry.name)) {
      throw new Error(`Expected every ${label} entry to have an id and name.`);
    }
    if (ids.has(entry.id)) {
      throw new Error(`Duplicate ${label} ID "${entry.id}".`);
    }
    ids.add(entry.id);
  }
}

function validateManifest(manifest, directoryName) {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1) {
    throw new Error('Expected an object with schemaVersion 1.');
  }

  const {
    id, name, kind, project, image, command, stages = [], checklist = [], timeoutMs = DEFAULT_TIMEOUT_MS,
  } = manifest;
  if (!isId(id) || id !== directoryName) {
    throw new Error('Expected a lowercase module ID matching the module directory name.');
  }
  if (!isLabel(name)) {
    throw new Error('Expected a nonempty module name.');
  }
  if (kind !== 'autotest' && kind !== 'peer-review') {
    throw new Error('Expected kind to be "autotest" or "peer-review".');
  }
  if (!isRecord(project) || !isId(project.id) || !isLabel(project.name)) {
    throw new Error('Expected project.id and project.name.');
  }

  const {directoryNames = [], markers = []} = project;
  if (!Array.isArray(directoryNames) || !directoryNames.every(isDirectoryName)) {
    throw new Error('Expected project.directoryNames to be an array of folder names.');
  }
  if (!Array.isArray(markers) || !markers.every(isMarker)) {
    throw new Error('Expected project.markers to contain relative paths inside the project.');
  }
  if (directoryNames.length === 0 && markers.length === 0) {
    throw new Error('Expected at least one project directory name or marker.');
  }
  validateNamedEntries(stages, 'stages');
  validateNamedEntries(checklist, 'checklist');
  if (stages.some(({total}) => total !== undefined && (!Number.isSafeInteger(total) || total < 0))) {
    throw new Error('Expected stage totals to be nonnegative integers.');
  }
  if (kind === 'autotest' && checklist.length) {
    throw new Error('Only peer-review modules may define a checklist.');
  }
  if (checklist.some(item => item.command !== undefined && !isCommand(item.command))) {
    throw new Error('Expected checklist commands to be arrays containing a program and its arguments.');
  }
  const manualReview = kind === 'peer-review' && checklist.length > 0;
  if ((command !== undefined || !manualReview) && !isCommand(command)) {
    throw new Error('Expected command to be an array containing a program and its arguments.');
  }
  const requiresImage = command !== undefined || checklist.some(item => item.command !== undefined);
  if ((requiresImage || image !== undefined) && (typeof image !== 'string' || !IMAGE_PATTERN.test(image))) {
    throw new Error('Expected a Docker image reference.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error('Expected timeoutMs to be a positive integer within Node.js timer range.');
  }

  return {
    id,
    name,
    kind,
    project: {id: project.id, name: project.name, directoryNames, markers},
    image,
    command,
    stages: stages.map(({id: stageId, name: label, total}) => ({id: stageId, name: label, total})),
    checklist: checklist.map(({id: itemId, name: label, command: argv}) => ({id: itemId, name: label, command: argv})),
    timeoutMs,
  };
}

function isMissing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

function visibleDirectories(entries) {
  return entries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((left, right) => left.name.localeCompare(right.name, 'en'));
}

export async function loadModules(modulesDir) {
  let entries;
  try {
    entries = await readdir(modulesDir, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const modules = [];
  for (const entry of visibleDirectories(entries)) {
    for (const file of ['module.yaml', 'verter.json']) {
      const manifestPath = join(modulesDir, entry.name, file);
      try {
        const metadata = await lstat(manifestPath);
        if (!metadata.isFile()) {
          throw new Error(`Expected ${file} to be a regular file.`);
        }

        const input = await readFile(manifestPath, 'utf8');
        const manifest = file === 'module.yaml' ? parseYaml(input) : JSON.parse(input);
        modules.push(validateManifest(manifest, entry.name));
        break;
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw new Error(`Invalid module at ${manifestPath}. ${error.message}`, {cause: error});
      }
    }
  }

  return modules;
}

function buildCatalog(modules) {
  const projects = new Map();
  const rules = [...BUILTIN_PROJECTS, ...modules.map(module => module.project)];

  for (const rule of rules) {
    if (!projects.has(rule.id)) {
      projects.set(rule.id, {id: rule.id, name: rule.name, aliases: new Set(), markerGroups: [], modules: []});
    }

    const project = projects.get(rule.id);
    for (const alias of rule.directoryNames) {
      project.aliases.add(alias.toLowerCase());
    }
    if (rule.markers.length > 0) {
      project.markerGroups.push(rule.markers);
    }
  }

  for (const module of modules) {
    projects.get(module.project.id).modules.push(module);
  }
  return [...projects.values()];
}

function directoryMatchScore(name, aliases) {
  let score = 0;
  for (const alias of aliases) {
    if (name === alias) return Infinity;
    if (name.startsWith(alias) && /[-_.]/.test(name[alias.length])) {
      score = Math.max(score, alias.length);
    }
  }
  return score;
}

async function hasMarker(directory, marker) {
  let path = directory;
  for (const segment of marker.split('/')) {
    path = join(path, segment);
    try {
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink()) return false;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
  return true;
}

async function matchProject(directory, catalog, warnings) {
  const name = basename(directory).toLowerCase();
  let bestScore = 0;
  let matches = [];

  for (const project of catalog) {
    const score = directoryMatchScore(name, project.aliases);
    if (score === 0 || score < bestScore) continue;
    if (score > bestScore) matches = [];
    matches.push(project);
    bestScore = score;
  }

  if (matches.length === 0) {
    const markers = new Map();
    const exists = marker => {
      if (!markers.has(marker)) markers.set(marker, hasMarker(directory, marker));
      return markers.get(marker);
    };

    for (const project of catalog) {
      for (const group of project.markerGroups) {
        if ((await Promise.all(group.map(exists))).every(Boolean)) {
          matches.push(project);
          break;
        }
      }
    }
  }

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    warnings.push(`Multiple projects match ${directory}: ${matches.map(project => project.name).join(', ')}.`);
  }
  return null;
}

export async function discoverProjects(root, modules = []) {
  const requestedRoot = resolve(root);
  const path = await realpath(requestedRoot);
  const entries = await readdir(path, {withFileTypes: true});
  const catalog = buildCatalog(modules);
  const projects = [];
  const warnings = [];

  async function search(directory, remainingDepth, directoryEntries) {
    const match = await matchProject(directory, catalog, warnings);
    if (match) {
      projects.push({id: match.id, name: match.name, path: directory, modules: match.modules});
      return;
    }
    if (remainingDepth === 0) return;

    const children = visibleDirectories(directoryEntries ?? await readdir(directory, {withFileTypes: true}));
    for (const child of children) {
      if (IGNORED_DIRECTORIES.has(child.name)) continue;
      const childPath = join(directory, child.name);
      try {
        await search(childPath, remainingDepth - 1);
      } catch (error) {
        warnings.push(`Could not scan ${childPath}. ${error.message}`);
      }
    }
  }

  await search(path, MAX_SCAN_DEPTH, entries);
  const supported = catalog.map(({id, name, aliases, markerGroups}) => ({
    id, name, directoryNames: [...aliases], markers: [...new Set(markerGroups.flat())],
  }));
  return {root: path, projects, warnings, supported, depth: MAX_SCAN_DEPTH};
}
