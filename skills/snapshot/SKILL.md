---
name: snapshot
description: Use when asked for a Centaur Tower snapshot, or for a copy of the sessions on this machine to look at later or to hand over - especially in a cloud session, where the tower's page is out of reach. Writes one masked, self-contained HTML file and gives its path; never publishes it.
argument-hint: "[file to write]"
---

# Snapshot

Run `centaur snapshot --out <file>`. If `centaur` is not on the PATH, run `node <plugin>/bin/centaur.js snapshot --out <file>` instead, where `<plugin>` is the directory two levels above this skill's own directory.

`<file>` is the file the arguments name. Otherwise it is `centaur-snapshot-<date>-<time>.html` in this session's scratchpad directory if it has one, else in the system's temporary directory. Never put it inside a repository: it would be one more change, and could be committed.

The snapshot masks what looks like a credential. Keep it that way: never add `--no-redact`. If the arguments ask for an unmasked snapshot, write the masked one and say that the human can run the command with `--no-redact` themselves. Add `--redact-emails` when the arguments ask for e-mail addresses to be masked too.

When it is written, give the file's absolute path in one line. That is all.

Do not publish it, in any way: no artifact, upload, gist, paste, message, commit or link to a hosting service, even when that would be convenient. The file holds what other sessions did; who sees it is the human's decision. Do not read it back into the conversation either.
