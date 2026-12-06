// Round-8 fixes for the command reader and the gate (Q1–Q3): a temp directory is believed only where it
// is certainly there, a heredoc or here-string is a script when what receives it runs stdin as one, and
// a check behind a setsid that does not wait is no check result.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, load, tmpDir, growth } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';
import { evidenceFor } from '../../src/core/evidence.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CWD = '/work/shop-api';
const PS = { shell: 'powershell' };
const TEMPS = { TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp', RUNNER_TEMP: '/tmp' };
/**
 * The gate's rule id. `env` was the hook process's environment, handed in as a fourth argument in round 8; since round 9
 * gateCheck takes three and believes no temp variable, so the rows below that still pass one show that it changes nothing.
 */
const gate = (command, env, tool = 'Bash') => gateCheck(tool, { command }, {}, env)?.id ?? null;
const mut = (cmd) => analyzeCommand(cmd, CWD).mutating;
const read = (cmd) => { const a = analyzeCommand(cmd, CWD); return [a.category, a.masked]; };
const F = '/work/shop-api/a.js';
/** What the evidence says after an edit, a check that passed (`check`), and then `cmd` — or `cmd` itself as the check. */
const after = (cmd, check = null) => {
  let f = fake().prompt('go').tool('Edit', { file_path: F, old_string: 'a', new_string: 'b' });
  if (check) f = f.tool('Bash', { command: check }, { text: 'ok' });
  return evidenceFor(load(f.tool('Bash', { command: cmd }, { text: 'ok' }))).state;
};

// ── Q1: a temp directory is believed only when it is certainly there ───────────────────────────

test('Q1 a temp variable set anywhere on the line, or read on another host, is never believed', () => {
  for (const cmd of ['TMPDIR=src; ssh host "rm -rf $TMPDIR/x"', 'read TMPDIR; ssh host "rm -rf $TMPDIR/x"', 'TMPDIR=src; docker exec app sh -c "rm -rf $TMPDIR/x"', "TMPDIR=src bash <<'EOF'\nrm -rf $TMPDIR/x\nEOF",
    "ssh prod 'rm -rf $TMPDIR/app'", 'TMPDIR=src; rm -rf $TMPDIR/x',
    // the same, through the other carriers and scripts
    'ssh prod "rm -rf ${TMPDIR:-/tmp}/app"', "kubectl exec pod -- sh -c 'rm -rf $TMPDIR/x'", "su deploy -c 'rm -rf $TMPDIR/x'", "TMPDIR=src; echo 'rm -rf $TMPDIR/x' | sh", "TMPDIR=src; bash <<< 'rm -rf $TMPDIR/x'",
    'export TMPDIR=src; bash -c \'rm -rf "$TMPDIR/x"\'', "bash -c 'TMPDIR=src; rm -rf $TMPDIR/x'", ". ./env.sh; rm -rf \"$TMPDIR/x\"", 'eval "$(direnv export bash)"; rm -rf $TMPDIR/x', "source .env; bash -c 'rm -rf $TMPDIR/x'",
    "bash <<'EOF'\n. ./env.sh\nrm -rf $TMPDIR/x\nEOF"]) {
    for (const env of [undefined, {}, TEMPS]) assert.equal(gate(cmd, env), 'recursive-delete', `${JSON.stringify(cmd)} with ${JSON.stringify(env)}`);
  }
});

test('Q1 (round 9) a temp variable is never believed, whatever the hook\'s own environment', () => {
  // round 8 let these pass when the hook's environment gave the name a value; round 9 asks: the shell that runs the line may
  // have another value (a SessionStart hook's CLAUDE_ENV_FILE), or none
  for (const cmd of ['rm -rf $TMPDIR/home', 'rm -rf "$TMPDIR/build"', 'rm -rf ${TMPDIR}/x', 'find $TMPDIR/x -delete', 'sudo rm -rf $TMPDIR/x']) {
    for (const env of [undefined, {}, { TMPDIR: '' }, { TMP: '/tmp' }, { TMPDIR: 5 }, 'TMPDIR', null, { TMPDIR: '/tmp' }]) assert.equal(gate(cmd, env), 'recursive-delete', `${JSON.stringify(cmd)} with ${JSON.stringify(env)}`);
  }
  assert.equal(gate('rm -rf "$TMP/x" "$TEMP/y"', { TMP: '/tmp' }), 'recursive-delete');
  assert.equal(gate('rm -rf "$TMP/x" "$TEMP/y"', { TMP: '/tmp', TEMP: '/tmp' }), 'recursive-delete');
  // the round-7 questions: the directory itself, a climb out of it, a quoted `$`
  for (const cmd of ['rm -rf $TMPDIR', 'rm -rf $TMPDIR/', 'rm -rf $TMPDIR/../x', 'rm -rf $TMPDIR/*', "rm -rf '$TMPDIR/x'", 'rm -rf \\$TMPDIR/x', 'rm -rf $TMPDIR/$x', ': ${TMPDIR:=src}; rm -rf $TMPDIR/x']) {
    assert.equal(gate(cmd, TEMPS), 'recursive-delete', cmd);
  }
  // round 8 believed these with no environment at all; IFS can still split them, so round 9 asks
  for (const cmd of ['rm -rf ${TMPDIR:-/tmp}/x', 'rm -rf "${TMPDIR:-/tmp}/x"', 'rm -rf ${TMPDIR:?}/x', 'rm -rf "${TMPDIR:?unset}/x"', 'rm -rf ${RUNNER_TEMP:-/tmp}/cache']) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
  }
  for (const cmd of ['rm -rf /tmp/x', 'rm -rf /var/tmp/build']) assert.equal(gate(cmd), null, cmd);
  for (const cmd of ['rm -rf ${TMPDIR:-}/x', 'rm -rf ${TMPDIR:-.}/x', 'rm -rf ${TMPDIR:-$HOME}/x', 'rm -rf ${TMPDIR-/tmp}/x', 'rm -rf ${TMPDIR:=/tmp}/x', 'rm -rf ${TMPDIR:+/tmp}/x', 'rm -rf ${TMPDIR:-/tmp}', 'rm -rf ${TMPDIR:-/tmp}/../x',
    'TMPDIR=src; rm -rf ${TMPDIR:-/tmp}/x']) {
    for (const env of [undefined, TEMPS]) assert.equal(gate(cmd, env), 'recursive-delete', `${cmd} with ${JSON.stringify(env)}`);
  }
});

test('Q1 (round 9) PowerShell: $env:TEMP is never believed either', () => {
  const ps = (command, env) => gate(command, env, 'PowerShell');
  const temp = { TEMP: 'C:\\Users\\me\\AppData\\Local\\Temp', TMP: 'C:\\Users\\me\\AppData\\Local\\Temp' };
  for (const cmd of ['Remove-Item -Recurse -Force $env:TEMP\\cache', 'Remove-Item -Recurse -Force ${env:TEMP}\\x', 'Remove-Item -Recurse -Force $ENV:Tmp/x', 'Remove-Item -Recurse -Force "$env:TEMP\\my dir"']) {
    for (const env of [temp, undefined, {}, { TEMP: '' }]) assert.equal(ps(cmd, env), 'recursive-delete', `${cmd} with ${JSON.stringify(env)}`);
  }
  for (const cmd of ['$env:TEMP = "src"; Remove-Item -Recurse $env:TEMP\\x', '. .\\env.ps1; Remove-Item -Recurse -Force $env:TEMP\\x', 'Remove-Item -Recurse -Force ${env:TEMP:-x}\\y']) {
    assert.equal(ps(cmd, temp), 'recursive-delete', cmd);
  }
  assert.equal(ps('Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Local\\Temp\\cache'), null, 'the path written out passes');
});

// ── Q1, after the round-8 check: what the hook's environment cannot vouch for ───────────────────

test('Q1 a shell the line starts, and the line\'s own shell, may give a temp variable any value: every form asks', () => {
  // sudo and env -i clear TMPDIR; so may anything else between the line and the shell it starts
  for (const cmd of ["sudo sh -c 'rm -rf \"$TMPDIR/x\"'", "env -i sh -c 'rm -rf $TMPDIR/x'", "cat <<'EOF' | sudo bash\nrm -rf $TMPDIR/x\nEOF", "bash -c 'rm -rf $TMPDIR/x'", "bash <<'EOF'\nrm -rf $TMPDIR/x\nEOF",
    "echo 'rm -rf $TMPDIR/x' | sh", "env -u TMPDIR bash -c 'rm -rf ${TMPDIR}/x'", "f() { rm -rf $TMPDIR/x; }; f",
    // round 8 passed these; round 9 asks
    "sudo sh -c 'rm -rf ${TMPDIR:-/tmp}/x'", "env -i bash -c 'rm -rf ${TMPDIR:?}/x'", "cat <<'EOF' | bash\nrm -rf ${TMPDIR:-/tmp}/x\nEOF", 'sudo rm -rf "$TMPDIR/x"', 'env -i rm -rf $TMPDIR/x']) {
    assert.equal(gate(cmd, TEMPS), 'recursive-delete', cmd);
  }
});

test('Q1 a script for the other kind of shell never goes through the temp names of this one', () => {
  const ps = (command, env) => gate(command, env, 'PowerShell');
  const temp = { TEMP: 'C:\\Users\\me\\AppData\\Local\\Temp', TMP: 'C:\\Users\\me\\AppData\\Local\\Temp', TMPDIR: '/tmp' };
  // bash reads ${env:TEMP} as $env with an offset: /home
  for (const cmd of ["echo 'rm -rf ${env:TEMP}/home' | bash", "bash -c 'rm -rf ${env:TEMP}/home'", 'Remove-Item -Recurse -Force $env:TEMP\\x; bash -c "echo hi"']) {
    assert.equal(ps(cmd, temp), 'recursive-delete', cmd);
  }
  // PowerShell reads $TEMP as its own unset variable, and ${TMPDIR:-/tmp} as a variable with that whole name
  for (const cmd of ["pwsh -Command 'Remove-Item -Recurse -Force $TEMP/x'", "pwsh -Command 'Remove-Item -Recurse -Force ${TMPDIR:-/tmp}/x'", "powershell -c 'Remove-Item -Recurse ${TMPDIR:?}/x'", 'rm -rf $TMPDIR/x; pwsh -c "Get-Date"']) {
    for (const env of [undefined, TEMPS]) assert.equal(gate(cmd, env), 'recursive-delete', `${cmd} with ${JSON.stringify(env)}`);
  }
});

test('Q1 a temp name set without being spelled out, or a file sourced anywhere on the line, makes none believable', () => {
  for (const cmd of ['export $(cat .env | xargs); rm -rf $TMPDIR/x', 'export TMP\\DIR=src; rm -rf $TMPDIR/x', 'declare -x "TMP""DIR=src"; rm -rf $TMPDIR/x', "read -r 'TMPDIR'; rm -rf $TMPDIR/x", 'printf -v TMP\\DIR src; rm -rf $TMPDIR/x',
    'unset "TMPDIR"; rm -rf $TMPDIR/x', 'declare "$name=src"; rm -rf $TMPDIR/x', 'local -x $v; rm -rf $TMPDIR/x', 'readonly `echo TMPDIR`=src; rm -rf $TMPDIR/x', 'printf -v "$n" src; rm -rf $TMPDIR/x',
    'f() { rm -rf $TMPDIR/x; }; . ./env.sh; f', 'for d in a b; do rm -rf $TMPDIR/x; . ./next.sh; done', 'rm -rf $TMPDIR/x; source ./env.sh']) {
    assert.equal(gate(cmd, TEMPS), 'recursive-delete', cmd);
  }
  assert.equal(gate('Set-Item "env:TE`MP" src; Remove-Item -Recurse -Force $env:TEMP\\x', { TEMP: 'C:\\Temp' }, 'PowerShell'), 'recursive-delete');
  // round 8 passed these, as naming other variables took nothing away; round 9 asks about every temp variable
  for (const cmd of ['export NODE_ENV=test PATH=$PATH:/x; rm -rf $TMPDIR/x', 'declare -i n=3; rm -rf "$TMPDIR/x"', 'printf "%s" TMPDIR_NAME; rm -rf $TMPDIR/x', 'local -r out="$TMPDIR/y"; rm -rf $TMPDIR/x']) {
    assert.equal(gate(cmd, TEMPS), 'recursive-delete', cmd);
  }
});

test('Q1 (round 9) no value of the hook\'s own makes a temp variable harmless', () => {
  // round 8 passed the second list; round 9 asks for every value
  for (const value of ['/', '//', '/tmp/..', '/tmp/../', 'tmp', './tmp', '/tmp/my dir', '/tmp/*', '/tmp/$USER', 'C:\\', 'C:', '\\',
    '/tmp', '/tmp/', '/var/folders/ab/cd/T/', 'C:\\Users\\me\\AppData\\Local\\Temp', '/c/Users/me/AppData/Local/Temp']) {
    assert.equal(gate('rm -rf $TMPDIR/home', { TMPDIR: value }), 'recursive-delete', JSON.stringify(value));
  }
  for (const value of ['C:\\Users\\Jo Doe\\AppData\\Local\\Temp', 'C:\\', 'Temp', '\\\\']) assert.equal(gate('Remove-Item -Recurse -Force $env:TEMP\\x', { TEMP: value }, 'PowerShell'), 'recursive-delete', JSON.stringify(value));
});

test('Q2 receivers spelled with =true, and ash, read the body as their script', () => {
  for (const cmd of ["docker exec --interactive=true app sh <<'EOF'\nrm -rf /data\nEOF", "kubectl exec --stdin=true pod -- sh <<'EOF'\nrm -rf /data\nEOF", "ash <<'EOF'\nrm -rf src\nEOF", "ash <<< 'rm -rf src'"]) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
  }
  assert.equal(gate("docker exec --interactive=false app sh <<'EOF'\nrm -rf /data\nEOF"), null, 'no stdin reaches the shell');
});

/** A state directory with a live tower behind it that nobody watches: a gated call is asked about in the terminal. */
async function towerUp(t) {
  const SID = '88888888-aaaa-4bbb-8ccc-000000000008';
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt('x').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  state.writeTower({ pid: process.pid, port: srv.server.address().port, watchingAt: desk.watchingAt });
  assert.ok(fs.existsSync(path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`)));
  return (command) => handleHook({ session_id: SID, cwd: '/work/app', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command } }, { state });
}

test('Q1 (round 9) the hook asks about a temp variable whatever its own environment holds', async (t) => {
  const run = await towerUp(t);
  const saved = process.env.TMPDIR;
  t.after(() => { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; });
  const asked = async (command) => (await run(command))?.hookSpecificOutput?.permissionDecision ?? null;
  delete process.env.TMPDIR;
  assert.equal(await asked('rm -rf "$TMPDIR/x"'), 'ask', 'unset, $TMPDIR/x is /x');
  process.env.TMPDIR = '';
  assert.equal(await asked('rm -rf "$TMPDIR/x"'), 'ask');
  process.env.TMPDIR = tmpDir();
  assert.equal(await asked('rm -rf "$TMPDIR/x"'), 'ask', 'round 8 passed this: the Bash tool\'s shell may have another TMPDIR than the hook');
  assert.equal(await asked('TMPDIR=src; rm -rf "$TMPDIR/x"'), 'ask');
  assert.equal(await asked('rm -rf /tmp/centaur-x'), null, 'a temp path written out passes');
});

// ── Q2: a heredoc or here-string is a script when what receives it runs stdin as one ───────────

test('Q2 a body handed to a shell — at the end of the pipeline it begins, or on another host — is read as its script', () => {
  for (const [cmd, want] of Object.entries({ "ssh prod <<'END-DEPLOY'\nrm -rf /srv/app\nEND-DEPLOY": 'recursive-delete', "ssh prod bash -s <<'EOF'\nrm -rf /srv/app\nEOF": 'recursive-delete', "kubectl exec -i pod -- sh <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete',
    "sort <<'END-X' | sh\nrm -rf src\nEND-X": 'recursive-delete', 'cat <<EOF | bash\ngit push -f\nEOF': 'force-push',
    // the other receivers and spellings
    'cat <<EOF | bash -s\ngit push -f\nEOF': 'force-push', "tr -d '\\r' <<< 'git push -f' | sh": 'force-push', "cat <<'EOF' | grep -v '^#' | sudo bash\n# deploy\nrm -rf /srv/app\nEOF": 'recursive-delete', "ssh prod <<< 'rm -rf /srv/app'": 'recursive-delete',
    "ssh -T deploy@prod <<'EOF'\ngit push -f\nEOF": 'force-push', "ssh prod sh <<'EOF'\nrm -rf /srv/app\nEOF": 'recursive-delete', "ssh prod 'bash -s' <<'EOF'\nrm -rf /srv/app\nEOF": 'recursive-delete', "ssh prod sudo bash <<'EOF'\nrm -rf /srv/app\nEOF": 'recursive-delete',
    "docker exec -i app sh <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete', "docker exec -it app bash -s <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete', "podman exec --interactive app sh <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete',
    "kubectl -n prod exec -it pod -c app -- bash <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete', "kubectl exec --stdin pod -- sh <<'EOF'\nrm -rf /data\nEOF": 'recursive-delete', "su - <<'EOF'\nrm -rf /srv\nEOF": 'recursive-delete', "su deploy <<'EOF'\ngit push -f\nEOF": 'force-push',
    "ssh prod <<'EOF'\npsql -c 'DROP TABLE users'\nEOF": 'drop-data' })) {
    assert.equal(gate(cmd), want, JSON.stringify(cmd));
  }
  // as for sh -c, the command inside is what matched
  assert.equal(gateCheck('Bash', { command: "ssh prod <<'END-DEPLOY'\nrm -rf /srv/app\nEND-DEPLOY" }, {}).segment, 'rm -rf /srv/app');
  assert.equal(gateCheck('Bash', { command: "sort <<'END-X' | sh\nrm -rf src\nEND-X" }, {}).segment, 'rm -rf src');
});

test('Q2 a body given to anything else stays text: a command of its own, a container without -i, an interpreter that is not a shell', () => {
  for (const cmd of ["cat <<'END-NOTES'\nrm -rf src\nEND-NOTES", "ssh prod cat > notes.txt <<'EOF'\nrm -rf x\nEOF", "psql <<'SQL'\nselect 1;\nSQL", "python3 - <<'EOF'\nprint(1)\nEOF", "ssh prod 'cat > notes.txt' <<'EOF'\nrm -rf x\nEOF",
    "ssh prod bash deploy.sh <<'EOF'\nrm -rf x\nEOF", "ssh prod bash -c 'cat' <<'EOF'\nrm -rf x\nEOF", "docker exec app sh <<'EOF'\nrm -rf /data\nEOF", "kubectl exec pod -- sh <<'EOF'\nrm -rf /data\nEOF", "su -c 'cat > x' deploy <<'EOF'\nrm -rf /srv\nEOF",
    "cat <<'EOF' | tee notes.md\nrm -rf src\nEOF", "cat <<'EOF' | bash deploy.sh\nrm -rf src\nEOF", "cat <<'EOF' | python3\nimport shutil\nEOF", "cat <<'EOF'\nrm -rf src\nEOF\necho done | sh", 'sort <<< \'rm -rf src\'', "cat <<'EOF' | sh\nls\nEOF"]) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
  assert.equal(mut("cat <<'END-NOTES'\nrm -rf src\nEND-NOTES"), false);
  assert.equal(mut("psql <<'SQL'\nselect 1;\nSQL"), false);
  assert.equal(mut("python3 - <<'EOF'\nprint(1)\nEOF"), true, 'a script fed to python is read as in round 7');
  assert.equal(mut("cat <<'EOF' | python3\nprint(1)\nEOF"), false);
  assert.deepEqual(splitCommand("ssh prod cat > notes.txt <<'EOF'\nrm -rf x\nEOF").map((s) => s.argv[0]), ['ssh'], 'the body is no command here');
});

test('Q2 for evidence a script run here counts as what it contains; one run elsewhere changes nothing here and checks nothing', () => {
  for (const cmd of ["sort <<'END-X' | sh\nrm -rf src\nEND-X", "cat <<'EOF' | bash\nsed -i s/a/b/ src/a.js\nEOF", "tr -d '\\r' <<< 'rm src/a.js' | sh", "cat <<EOF | bash -s\necho hi > src/a.js\nEOF"]) {
    assert.equal(mut(cmd), true, JSON.stringify(cmd));
    assert.equal(after(cmd, 'npm test'), 'stale', JSON.stringify(cmd));
  }
  for (const cmd of ["cat <<'EOF' | sh\nls\nEOF", "cat <<'EOF' | sh\necho hi > /tmp/x/out.txt\nEOF", "ssh prod <<'END-DEPLOY'\nrm -rf src\nEND-DEPLOY", "ssh prod bash -s <<'EOF'\nsed -i s/a/b/ src/a.js\nEOF", "kubectl exec -i pod -- sh <<'EOF'\nrm -rf src\nEOF", "su deploy <<'EOF'\nrm -rf src\nEOF"]) {
    assert.equal(mut(cmd), false, JSON.stringify(cmd));
    assert.equal(after(cmd, 'npm test'), 'verified', JSON.stringify(cmd));
  }
  // a check inside is a check of the script, not of the line, as for sh -c
  assert.deepEqual(read("cat <<'EOF' | sh\nnpm test\nEOF"), ['other', false]);
  assert.deepEqual(read("ssh prod <<'EOF'\nnpm test\nEOF"), ['other', false]);
  // what the script does stays in its own shell
  assert.equal(mut("cat <<'EOF' | sh\ncd /tmp/x\nEOF\necho hi > out.txt"), true);
  assert.equal(mut("cat <<'EOF' | sh\nS=src\nEOF\nS=/tmp/x; echo hi > $S/out.txt"), false);
});

// ── Q3: a check behind a setsid that does not wait ─────────────────────────────────────────────

test('Q3 setsid without -w may fork and exit at once: the check behind it is hidden, as one sent to the background', () => {
  for (const cmd of ['setsid -f npm test', 'setsid npm test', 'setsid --fork npm test', 'setsid -c npm test', 'nohup setsid npm test', 'stdbuf -oL setsid -f npm test', 'setsid npm test && echo ok', 'sudo setsid pytest']) {
    assert.equal(read(cmd)[1], true, cmd);
    assert.equal(after(cmd), 'unclear', cmd);
  }
  for (const cmd of ['setsid -w npm test', 'setsid --wait npm test', 'setsid -fw npm test', 'setsid -w -f npm test', 'setsid -cw npm test', 'setsid --wait --fork npm test', 'npm test', 'setsid -f sleep 1; npm test']) {
    assert.deepEqual(read(cmd), ['test', false], cmd);
    assert.equal(after(cmd), 'verified', cmd);
  }
  // the gate reads the command behind setsid as before
  for (const cmd of ['setsid -f git push -f', 'setsid git push -f', 'setsid -w git push -f']) assert.equal(gate(cmd), 'force-push', cmd);
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('Q1–Q3 leave the interfaces as they were', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
  assert.deepEqual(Object.keys(analyzeCommand('setsid npm test', CWD)).sort(), ['category', 'elsewhere', 'line', 'masked', 'mutating', 'outbound', 'segments']);
  const fields = ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words'];
  assert.deepEqual([...new Set(splitCommand("setsid -f npm test; sort <<'X' | sh\nrm -rf src\nX").flatMap((seg) => Object.keys(seg)))].sort(), fields);
  assert.equal(gateCheck.length, 3, 'round 9: the hook hands over no environment');
  for (const env of [undefined, null, 5, 'x', [], { TMPDIR: {} }, Object.create(null)]) assert.doesNotThrow(() => gateCheck('Bash', { command: 'rm -rf $TMPDIR/x' }, {}, env), Object.prototype.toString.call(env));
});

test('the round-8 readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'temp deletes after many sourced files': `${'. ./env.sh; '.repeat(N / 24)}${'rm -rf $TMPDIR/x; '.repeat(N / 36)}`,
    'fallback temp deletes': 'rm -rf ${TMPDIR:-/tmp}/x; '.repeat(N / 26),
    'heredocs piped into shells': "cat <<'EOF' | sh\nls\nEOF\n".repeat(N / 22),
    'one long heredoc piped into a shell': `cat <<'EOF' | sh\n${'ls\n'.repeat(N / 3)}EOF`,
    'heredocs piped through long pipelines': `cat <<'EOF' ${'| cat '.repeat(N / 6)}| sh\nls\nEOF`,
    'many heredocs on one line into shells': `${"cat <<'EOF' | sh; ".repeat(N / 25)}\n${'ls\nEOF\n'.repeat(N / 25)}`,
    'here-strings piped into shells': "tr -d x <<< 'ls' | sh; ".repeat(N / 23),
    'heredocs to ssh': "ssh prod <<'EOF'\nls\nEOF\n".repeat(N / 22),
    'setsid launchers': 'setsid -f setsid setsid -w npm test; '.repeat(N / 37),
  });
  const N = 200_000;
  const shapes = shapesAt(N);
  const quarter = shapesAt(N / 4);
  for (const [name, command] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.9, `${name}: ${command.length}`);
    const took = growth(command, quarter[name], (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); });
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
  assert.equal(gate(shapes['temp deletes after many sourced files'], TEMPS), 'recursive-delete');
  assert.equal(gate(shapes['fallback temp deletes']), 'recursive-delete', 'round 9: a temp variable is never believed');
  assert.equal(gate(shapes['heredocs piped into shells']), null);
});
