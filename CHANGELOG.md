# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## [0.2.0] — 2026-12-15

### Changed

- Review shows uncommitted changes only. Comparing with the environment's base
  branch pulled in unrelated commits when the work had branched from another
  branch. The Review action appears only while there are uncommitted changes.

## [0.1.1] — 2026-12-14

### Fixed

- Reviews of Codex threads failed with no explanations: a forked Codex session
  keeps its source thread's tools, so the fork never saw the plugin's. The
  fork now reads diffs and submits explanations through `bb explainer`
  commands, on every provider.

## [0.1.0] — 2026-12-14

### Added

- Review action in the thread header and Review tab in the thread's side
  panel: the thread's diff with an explanation beside each block of changes.
- Explanations written by a hidden fork of the thread, which reads the diff
  file by file.
- One stored review per thread, a notice when the code changed after the
  generation, and regeneration on request.
- Quoting a selection from the diff or an explanation into the thread's
  composer.
