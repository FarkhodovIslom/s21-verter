# Verter

Verter is an open-source terminal test launcher for School 21 projects. Use it to check your own submission or run checks during peer review. Every check is an independent module. Modules for the same project appear together in the terminal UI.

## Getting started

Use Node.js 22 or newer. Test execution also requires `tar` and a running Docker daemon configured for Linux containers.

```sh
npm ci
npm link
verter
```

Verter opens a full-screen workspace and restores the previous terminal screen when you quit. From a recognized project directory, it opens the mode picker. From a parent directory such as your desktop, it looks up to three levels down and shows the projects it found and their last result.

The workspace requires a terminal of at least 80 columns by 24 rows. The run screen adds a stage sidebar and diff preview at 100 columns. To try the full interface with simulated results and a sample checklist, run `npm start -- --demo`. The demo uses temporary folders and requires no Docker daemon.

| Keys | Action |
| --- | --- |
| `/` / `d` / `Ctrl+R` | Search projects, open another folder, or rescan |
| Arrows / `m` | Select an item or switch between Autotest and Peer review |
| `Enter` | Open the selection, start the selected mode, or inspect output |
| `Ctrl+P` | Open the filterable command palette |
| `r` / `f` | Rerun failures from the last run or show only failed checks |
| Arrows / `PgUp` / `PgDn` / `c` in diff | Scroll output or copy the command via OSC 52 on supported terminals |
| `y` / `n` / `c` / `Ctrl+S` in peer review | Mark a checklist item, add a comment, or finish the review |
| `Esc` / `q` / `Ctrl+C` | Go back, quit, or cancel and quit. `Esc` during a run asks for confirmation |

Mouse clicks select a row. The mouse wheel scrolls the active list or output.

The initial release recognizes `C2_SimpleBashUtils` and shows how many tests are installed. Project checks are distributed as modules. See the installation format below.

## Commands

```sh
verter
verter --dir ~/Desktop
verter scan --dir ~/Desktop --json
verter run --dir ~/Desktop/C2_SimpleBashUtils
verter run --dir ~/Desktop/C2_SimpleBashUtils --test example --json
```

`verter run` takes a project root and starts without a prompt. It exits with `0` when checks pass, `1` for a failed or timed-out check, `2` for a setup or usage error, and `130` when interrupted. With redirected input or output, bare `verter` prints the discovered projects.

## Installing a test module

Save a module manifest as `~/.verter/modules/<id>/module.yaml`. Existing `verter.json` manifests are also supported. Both the UI and headless commands accept `--modules-dir <path>` to use a different directory. Use a module and a container image from a source you trust. Build or obtain the image on the Docker daemon before running the module.

For a minimal runnable example, save the following as `example/module.yaml` and make `alpine:3.23` available with `docker pull alpine:3.23`.

```yaml
schemaVersion: 1
id: example
name: Check the project layout
kind: autotest
project:
  id: c2-simplebashutils
  name: C2_SimpleBashUtils
  directoryNames: [C2_SimpleBashUtils]
  markers: [src/cat, src/grep]
image: alpine:3.23
command: ["/bin/sh", "-c", "test -d src/cat && test -d src/grep"]
timeoutMs: 10000
```

Use `kind: "autotest"` for automated submission checks and `kind: "peer-review"` for checks meant to accompany a review. Each module has its own unique ID. Use a common `project.id` for all modules that apply to the same project. A directory matches by an alias, an alias followed by a clone suffix, or the presence of every path in a marker list.

The image needs `/bin/sh`, `tar`, and any toolchain or fixtures the check uses. Verter runs each command from a fresh writable copy of the submission inside the container. The container uses a non-root user, resource limits, and no network during the test. It reads the local image and reports the command's exit code, stdout, and stderr.

### Stages and structured output

A module can declare ordered `stages: [{id, name, total}]` in its manifest, with an optional check count. Print one JSON record per line on stdout to show live progress and diffs. Plain text and invalid JSON are kept in the output log.

```jsonl
{"type":"stage","stage":"tests","status":"running","total":1}
{"id":"cat-tab","stage":"tests","name":"cat -b fixture.txt","status":"failed","command":["./s21_cat","-b","fixture.txt"],"expected":"     1\thello\n","got":"     1 hello\n"}
{"type":"stage","stage":"tests","status":"failed"}
```

Use stable check IDs within a module. To support rerunning individual checks, read the optional `VERTER_TEST_IDS` environment variable as a JSON array of IDs and execute that subset. Modules that report only a command result are retried as one check.

### Peer-review checklist

Add `checklist: [{id, name, command}]` to a `peer-review` manifest. Each `command` is an optional argv array, launched explicitly through Docker. For an entirely manual checklist, omit the image and commands. The reviewer records each decision and can add a comment before opening the report. The [demo fixtures](src/demo-modules/) show both formats.

## License

MIT. See [LICENSE](LICENSE).
