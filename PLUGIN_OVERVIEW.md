See what a thread changed and why: its diff on the left, the agent's
explanation of each block of changes on the right.

## What you get

- A **Review** button in the header of a thread that changed code. It opens a
  Review tab in the thread's side panel.
- The thread's diff in one column, with syntax highlighting and wrapped long
  lines.
- An explanation beside each logically related block of lines, with a bar
  that marks the lines it covers.
- **В чат**: select code or an explanation and send it to the thread's
  composer as a quote, then add your own comment. Code quotes carry the file
  path and line numbers.

## How it works

The explanations are written by a hidden fork of the thread itself, so they
say why each change was made, not only what it does. The fork reads the diff
file by file and starts only when you open the tab. The result is stored: the
next open is instant, and the tab tells you when the code has changed since.

Everything runs inside your bb. The fork uses the thread's own agent and
counts against that agent's usage.

The interface is in Russian.
