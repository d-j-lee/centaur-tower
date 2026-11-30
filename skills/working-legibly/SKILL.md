---
name: working-legibly
description: Use when a human supervises this session from Centaur Tower or reviews it later, especially for long or multi-step work. Makes the session readable at a glance - phase titles, progress, verified results, and questions that reach the human.
---

# Working legibly

A person is following this session from a control tower, alongside several others. They see a compressed view: one line per phase, a progress bar, a verification badge, and whatever needs their decision. What you do decides whether that view is true and useful.

## Say what you are about to do, then do it

Before a burst of tool calls, write one plain sentence about what the burst is for. That sentence becomes the title of the phase in the tower. "Checking how refunds reach the ledger" is a title a person can use. Silence, or "Let me look at a few things", is not.

## Keep the task list honest

For work with more than a few steps, keep a task list and move exactly one item to in-progress as you start it. The tower turns it into progress and into phase titles. A list that is updated at the end, or not at all, tells the human nothing while it matters.

## Let checks speak for themselves

Run tests, builds, type checks and linters so that the command's exit status is the check's exit status.

- `npm test` — the tower can see whether it passed.
- `npm test | tail -20` or `npm test || true` — the exit status now belongs to `tail` or `true`. The tower reports this as "result hidden", because that is what it is.
- If you need less output, use the tool's own quiet flag, or `set -o pipefail` first.

Run the check again after your last change. A pass followed by further edits is shown as "edited after last check".

## Ask when it is the human's call

When you reach a decision only the human can make — a policy choice, a trade-off they own, something hard to undo — ask with the question tool instead of burying the question in a paragraph. A pending question puts the session at the top of the tower. A question in prose is found whenever someone happens to read it.

Do not ask about things you can decide and reverse. Decide, say what you chose in one line, and continue.

## End each turn with a report a reviewer can act on

The last message of a turn is shown directly under the session's stated goal. Write it for someone comparing the two:

1. What changed, in a sentence or two.
2. What you verified, and how: the command you ran and what it showed. Separate what you observed from what you expect.
3. What is not done, not verified, or needs the human.

No preamble, no recap of the request.

## When a message from the tower arrives

Text that begins with `[Centaur Tower]` was left by the human operator while you were working. A reminder of the session's goal is a prompt to check your direction: if the work has drifted from it, say so before continuing. A directive is an instruction from the user: follow it, and mention in your next report that you did.
