---
name: handoff
description: Use when work will continue in another session or be picked up by a person - before ending a long session, before context compaction on a large task, or when asked for a handoff. Writes a brief the next reader can act on without this conversation.
argument-hint: "[file to write, default HANDOFF.md]"
---

# Handoff

The next reader — a fresh session or a person — has none of this conversation. Whatever is not written down is lost. Write the brief to the file named in the arguments, or `HANDOFF.md` in the project root, and say where you put it. If a brief is already there, rewrite it to where things stand now; do not append to it.

## What goes in

**Goal.** What this work is for, in the words of the person who asked, including any constraints they set ("the /charge response format must not change"). If the goal shifted along the way — in the conversation, or through a north star pinned in Centaur Tower (its reminder says "pinned in Centaur Tower") — give the current one and say that it shifted.

**State.** What exists now. Name files, branches and commands, not intentions. For each claim say how you know:

- *checked* — you ran or read it in this session; give the command or path.
- *derived* — it follows from something checked; say from what.
- *assumed* — you believe it but did not check.

Never promote an assumption to a fact by leaving the label off.

**Next.** The steps that remain, in order, each small enough to start on without asking a question. Put the one to start with first.

**Open.** Decisions that belong to the human, things that failed or were denied and why, and anything that looked wrong but was out of scope.

**How to verify.** The exact commands that show the work is healthy, and what a pass looks like.

## What stays out

The history of how you got here, tool output, restated requirements, and anything the reader can get from `git log` or the code. A handoff is a map of where things stand, not a diary.

## Before you finish

Read the brief as someone who has never seen this project. If any sentence needs this conversation to make sense, rewrite it. Keep it under a page unless the work genuinely needs more.

The brief is a file in the project, so writing it is a change. Run the commands from *How to verify* before you write it, and say in your closing message that the brief is the only change since they passed. If Centaur Tower counted them as checks and they passed, it will show the session as "Edited after last check", and your message says why.
