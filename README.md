# Explainer

A [bb](https://getbb.app) plugin that shows a thread's diff with the agent's
explanation beside each block of changes.

## What it does

A thread that changed code and is not running gets a **Review** action in its
header. It opens a Review tab in the thread's side panel:

- the diff of everything the thread changed, in one column (removed and added
  lines under each other), with syntax highlighting and wrapped long lines;
- an explanation beside each logically related block of lines, with a bar
  marking the lines it covers;
- **В чат**: select code or explanation text and a button appears; it appends
  the selection to the thread composer's draft as a quote and focuses the
  composer. A selection inside one file's diff is prefixed with
  `path:from-to`.

The explanations are written by a hidden fork of the thread, which knows why
each change was made. It explains; it does not review or look for bugs.

When several plugins add header actions, bb groups them in one split button,
so Review may sit in that button's menu.

## How a review is made

1. Opening the tab snapshots the diff through the bundled Git plugin.
2. The plugin forks the thread, hidden, into the same environment. The fork
   gets a table of contents and runs two CLI commands: `bb explainer read`
   prints one file's diff with numbered lines, `bb explainer submit` stores
   that file's blocks. Commands, not agent tools, so it works on every
   provider: a forked Codex session keeps its source thread's tool set.
3. Explanations appear in the tab file by file. When the fork finishes, it is
   archived.

One review is stored per thread. Opening the tab again shows it without a new
generation; **Перегенерировать** replaces it. If the code changed after the
generation, the tab says so and keeps showing the stored snapshot, so
explanations always match the diff on screen.

### Which diff

Uncommitted changes only, in the thread's folder and in repositories inside
it. Commits are not compared with a base branch: the environment's base can
differ from the branch the work started from, and the review would then show
changes the thread never made. Open Review before committing.

Binary files, files too large for the Git plugin, truncated patches and
changes without lines (a rename, a mode change) are listed without a diff and
are not explained.

A generation does not survive a plugin or bb restart: the review is marked
failed and can be regenerated.

## Limits

- The fork cannot be made read-only. It is told not to edit files; after it
  finishes, the plugin compares the diff with the snapshot and shows a
  warning if the working tree changed.
- The diff snapshot, including any secret that sits in an uncommitted file,
  is stored in the plugin's database until the thread is deleted, and is read
  by the fork's model.
- The fork spends the thread agent's usage: the thread's context plus the
  diffs it reads. A diff larger than one agent's context fails the review.
- Note placement reads the host diff's rendered markup, which is not an SDK
  contract. After a bb update notes may stop finding their lines; they are
  then hidden and the diff stays.
- Selection inside the diff is verified in Chromium only.
- The interface is in Russian.

## Install

```sh
bb plugin install https://github.com/romandots/bb-plugin-explainer
```

Requires bb 0.52 or later and the bundled Git plugin enabled.

## Development

```sh
npm install
npm test          # unit tests and server tests against the SDK's fake host
npm run typecheck
bb plugin install .
bb plugin dev     # rebuild and reload on save
```

Design, decisions and risks: [SPEC.md](SPEC.md).
