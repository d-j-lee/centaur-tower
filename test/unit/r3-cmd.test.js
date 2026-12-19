// Round-3 review fixes for the command reader, the gate's rule book and the hook runtime.
// Each test reproduces a defect an independent verifier demonstrated by running code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, growth, tmpDir } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '33333333-aaaa-4bbb-8ccc-000000000003';
const FIRST = '결제 모듈을 리팩터링해줘. /charge 응답 형식은 유지.';
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? null;
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? '';
const push = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } };

/** A state directory and a transcript, with no tower behind them. */
function home(config = null) {
  const dir = tmpDir('centaur-home-');
  const state = new State(dir);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  const root = tmpDir('centaur-claude-');
  const f = fake({ id: SID, cwd: '/work/app' }).prompt(FIRST).tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' });
  writeTree(root, [f]);
  const transcript = path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`);
  return { dir, state, root, transcript, run: (input, s = state) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state: s }) };
}

/** The same, with a real tower listening. */
async function withTower(t, config = null) {
  const h = home(config);
  const desk = new Desk({ state: h.state });
  const index = new Index({ roots: [h.root], state: h.state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state: h.state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  h.state.writeTower({ pid: process.pid, port: srv.server.address().port, watchingAt: desk.watchingAt });
  return { ...h, desk };
}

/** A stand-in tower that records what a hook sends it and says nobody is watching. */
async function recordingTower(t, state) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: null, watching: false }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  state.writeTower({ pid: process.pid, port: server.address().port, watchingAt: 0 });
  return seen;
}

function cli(event, input, dir) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', event], { env: { ...process.env, CENTAUR_HOME: dir } });
    let out = ''; let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (status) => resolve({ status, out, err }));
    p.stdin.end(JSON.stringify(input));
  });
}

// ── G1: the gate never ends in a silent allow ───────────────────────────────────────────────────

test('G1 gate: a malformed policy or input never makes the rule book throw', () => {
  for (const cfg of [{ disable: true }, { disable: 5 }, { disable: {} }, { disable: null }, { extraRules: 'x' }, { extraRules: { id: 'a' } }, { extraRules: [null, 5, 'x', {}, { id: 'a' }] }, null, 'x', 7]) {
    assert.equal(gateCheck('Bash', { command: 'git push --force origin main' }, cfg)?.id, 'force-push', JSON.stringify(cfg));
  }
  assert.equal(gateCheck('Bash', { command: 'git push -f' }, { disable: 'force-push' }), null, 'one id given as a string still switches that rule off');
  assert.equal(gateCheck('Bash', { command: 'git push -f' }, { disable: 'publish' })?.id, 'force-push');
  for (const input of [null, undefined, 5, 'x', [], { command: 5 }, { command: null }, { command: {} }, { command: ['git', 'push', '-f'] }]) {
    assert.doesNotThrow(() => gateCheck('Bash', input, {}), JSON.stringify(input));
    assert.doesNotThrow(() => gateCheck('mcp__x__y', input, { extraRules: [{ id: 'r', tool: '.*', pattern: '.' }] }), JSON.stringify(input));
  }
  assert.doesNotThrow(() => gateCheck(undefined, undefined, undefined));
  assert.doesNotThrow(() => gateCheck(5, {}, {}));
  // command names that are also property names of every object
  for (const command of ['constructor -x y', '__proto__ -f', 'toString --force', 'hasOwnProperty push -f', 'sudo constructor', 'valueOf && git push -f']) assert.doesNotThrow(() => gateCheck('Bash', { command }, {}), command);
  assert.equal(gate('valueOf && git push -f'), 'force-push');
});

test('G1 hook: a policy file that used to crash the gate still ends in a question', async (t) => {
  for (const policy of [{ gate: { disable: true } }, { gate: { disable: 'nonsense', extraRules: 'nope' } }, { gate: { extraRules: [null] } }]) {
    const e = await withTower(t, policy);
    const out = await e.run(push);
    assert.equal(decision(out), 'ask', JSON.stringify(policy));
    assert.match(reason(out), /force-push/);
  }
});

test('G1 hook: when evaluating the policy throws, the built-in rules decide, and a match or a second failure is a question', async (t) => {
  const e = await withTower(t);
  const broken = Object.create(e.state, { config: { value: () => ({ ...e.state.config(), gate: { enabled: true, get disable() { throw new Error('boom'); } } }) } });
  const out = await e.run(push, broken);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /gate failed/i);
  assert.equal(await e.run({ ...push, tool_input: { command: 'npm test' } }, broken), null, 'a call no built-in rule matches still passes');

  const unreadable = Object.create(e.state, { config: { value: () => { throw new Error('config unreadable'); } } });
  assert.match(reason(await e.run(push, unreadable)), /gate failed/i);
  assert.equal(await e.run({ ...push, tool_input: { command: 'ls' } }, unreadable), null);

  // The rule book itself blowing up (twice) is also a question, never a pass.
  const hostile = { ...push, tool_input: { get command() { throw new Error('nope'); } } };
  const twice = await e.run(hostile);
  assert.equal(decision(twice), 'ask');
  assert.match(reason(twice), /gate failed/i);

  const off = home();
  const dark = Object.create(off.state, { config: { value: () => { throw new Error('config unreadable'); } } });
  assert.equal(await off.run(push, dark), null, 'with no tower the gate stays inert');
});

test('G1 hook: telemetry that cannot be written does not stand between a call and its gate', async (t) => {
  const e = await withTower(t);
  fs.writeFileSync(path.join(e.dir, 'events'), 'not a directory');   // appendEvent can no longer create events/<id>.jsonl
  assert.throws(() => e.state.appendEvent(SID, { event: 'x' }));
  const out = await e.run(push);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /force-push/);
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolBatch', 'Notification', 'Stop', 'PreCompact', 'SessionEnd', 'SomethingNew']) {
    await assert.doesNotReject(e.run({ hook_event_name: event, tool_name: 'Bash', tool_input: {} }), event);
  }
});

// ── G2: destructive commands, read from real argv ───────────────────────────────────────────────

test('G2 splitCommand: every segment carries argv — quoting removed, launchers skipped, the command name normalised', () => {
  const argv = (c, o) => splitCommand(c, o).filter((s) => !s.sub).map((s) => s.argv);
  assert.deepEqual(argv('git push "--force"'), [['git', 'push', '--force']]);
  assert.deepEqual(argv("echo 'a b' c\\ d \"e \\\"f\\\"\""), [['echo', 'a b', 'c d', 'e "f"']]);
  assert.deepEqual(argv("g'i't pu\"\"sh --for''ce"), [['git', 'push', '--force']]);
  assert.deepEqual(argv('FOO=1 BAR="x y" sudo -u root /usr/bin/Git.EXE push'), [['git', 'push']]);
  assert.deepEqual(argv('command exec time nice -n 5 npx jest --ci'), [['jest', '--ci']]);
  assert.deepEqual(argv('xargs -0 -n 1 rm -rf'), [['rm', '-rf']]);
  assert.deepEqual(argv('git remote | xargs -I{} git push -f {}'), [['git', 'remote'], ['git', 'push', '-f', '{}']]);
  assert.deepEqual(argv('C:\\tools\\Terraform.exe destroy', { shell: 'powershell' }), [['terraform', 'destroy']]);
  assert.deepEqual(argv('npm.cmd publish'), [['npm', 'publish']]);
  assert.deepEqual(argv('git push \\\n  --force'), [['git', 'push', '--force']]);
  assert.deepEqual(argv('command -v git'), [['command', '-v', 'git']], 'a lookup is not a launch');
  assert.deepEqual(argv('find src -exec rm -rf {} +'), [['find', 'src', '-exec', 'rm', '-rf', '{}', '+']]);
  // text and words keep their old meaning (quotes blanked) for the evidence side
  assert.deepEqual(splitCommand('git commit -m "x && y"')[0].words, ['git', 'commit', '-m', '""']);
});

test('G2 splitCommand: subshells, groups and loop bodies become their own segments', () => {
  const argv = (c) => splitCommand(c).map((s) => s.argv);
  assert.deepEqual(argv('(cd repo && git push --force)'), [['cd', 'repo'], ['git', 'push', '--force']]);
  assert.deepEqual(argv('{ git push -f; }'), [['git', 'push', '-f']]);
  assert.deepEqual(argv('for d in a b; do rm -rf "$d"; done'), [['for', 'd', 'in', 'a', 'b'], ['rm', '-rf', '$d'], ['done']]);
  assert.deepEqual(argv('if true; then rm -rf src; else ls; fi'), [['true'], ['rm', '-rf', 'src'], ['ls'], ['fi']]);
  assert.equal(splitCommand('for d in a b; do rm -rf "$d"; done')[1].raw, 'rm -rf "$d"', 'raw is the simple command, without the keyword');
  assert.equal(splitCommand('true && (git push --force origin main)')[1].raw, 'git push --force origin main');
  // an argument that is itself a command keeps the outer command whole and is listed beside it
  const nested = splitCommand('git push $(git remote) --force');
  assert.deepEqual(nested.filter((s) => !s.sub).map((s) => s.argv), [['git', 'push', '$(git remote)', '--force']]);
  assert.deepEqual(nested.filter((s) => s.sub).map((s) => s.argv), [['git', 'remote']]);
});

test('G2 gate: destructive commands are caught however they are spelled', () => {
  const hits = {
    'force-push': ['git -C repo push --force', 'git --git-dir=x push -f', 'git -c a=b push --force', 'git.exe push --force', '/usr/bin/git push -f', 'git push "--force"', '(cd repo && git push --force)', '{ git push -f; }',
      'git --no-pager push -f', 'git -p --work-tree=/w push origin +main', 'git push --forc', '! git push -f', 'echo $(git push -f)', 'git push `git remote` --force', 'git push $(git remote) --force',
      'if git push -f; then echo pushed; fi', 'while ! git push -f; do sleep 1; done', "sh -c 'git push --force'", 'bash -lc "cd repo && git push -f"', 'eval "git push -f"'],
    'recursive-delete': ['for d in a b; do rm -rf "$d"; done', 'if true; then rm -rf src; fi', 'rm -r src', 'rm -R src', 'rm -rf /tmp/../home/user', 'rm -rf ~', 'rm -rf $HOME', 'rm -rf .', 'rm -rf *', 'rm -rf -- ./src', 'sudo rm -rf src', 'xargs rm -rf',
      "find . -name '*.log' -delete", 'find src -exec rm -rf {} +',
      'Remove-Item -r -fo .\\src', 'Remove-Item -Recurse src', 'ri -r src', 'del /s /q src', 'rd /s /q src', 'rmdir /s src',
      'rm -rf /', 'rm -rf "$HOME"', 'rm -rf node_modules src', 'rm -rf node_modules/../src', 'rm -rf ../node_modules', 'rm -rf src/build', 'rm -rf /tmp', 'rm -rf /var/tmp/../../etc', 'rm -rf $TMPDIR/x', 'rm -rf "my node_modules"', '\\rm -rf src', 'rm -rf dist/..',
      'find . -name "*.js" | xargs rm -rf', 'find -delete', 'rm -rf', 'rm -rf $(pwd)'],
    'infra-destroy': ['kubectl -n prod delete deploy api', 'kubectl --context x delete ns y', 'helm -n prod uninstall api', 'terraform -chdir=infra destroy', 'docker system prune -af', 'docker volume prune -f',
      'kubectl --kubeconfig ~/.kube/prod --namespace prod delete pod x', 'kubectl delete ns y --dry-run=none', 'terraform apply -destroy'],
    'drop-data': ['psql -c "DELETE FROM users"', 'psql -c "delete from users;"', 'psql "$DATABASE_URL" -c "DELETE FROM users;"', 'PGPASSWORD=x psql -c "drop table users"', 'psql -c "DELETE FROM a WHERE id = 1; DELETE FROM b"'],
    'merge-pr': ['gh -R o/r pr merge 5', 'gh pr merge'],
    'delete-remote': ['gh api -X DELETE repos/o/r', 'gh api --method=delete repos/o/r/git/refs/heads/x', 'gh -R o/r release delete v1'],
    publish: ['npm --registry https://r.example publish', 'pnpm -r publish'],
    'discard-changes': ['git -C . reset --hard', 'git checkout -f'],
  };
  for (const [want, commands] of Object.entries(hits)) for (const cmd of commands) assert.equal(gate(cmd), want, cmd);
});

test('G2 gate: dry runs, rebuildable targets and quoted look-alikes pass', () => {
  for (const cmd of ['npm publish --dry-run', 'git clean -fdn', 'git clean -n', 'git push --dry-run --force', 'git push -n -f', 'rm -rf build/*', 'rm -rf ./dist/assets', 'rm -rf node_modules/.cache',
    'kubectl delete --dry-run=client -f x.yaml', 'psql -c "DELETE FROM users WHERE id = 1"', 'rm -r node_modules', 'git commit -m "git push --force"', 'echo "rm -rf /"',
    'rm -rf /tmp/build-cache /var/tmp/x', 'rm -rf tmp .tmp coverage', 'find node_modules -name "*.map" -delete', 'find /tmp/scratch -type f -delete', 'find . -name "*.log"', 'terraform plan -destroy', 'helm uninstall api --dry-run',
    'git push origin feature-f', 'kubectl -n prod get pods', 'gh api repos/o/r', 'gh pr list', 'docker system df', 'command -v rm', 'xargs rm', 'psql -c "select * from deleted_items"',
    '# never run git push --force here\nls', "# don't\nls\n# it's fine"]) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('G2 gate: a comment or a here-string cannot hide the command on the next line', () => {
  assert.equal(gate("# don't forget the cache\nrm -rf src\necho 'done'"), 'recursive-delete');
  assert.equal(gate('cat <<< EOF\ngit push --force origin main\nEOF'), 'force-push');
  assert.equal(gate('echo "<<EOF"\ngit push --force\nEOF'), 'force-push');
  assert.equal(gate("echo $'it\\'s' ; rm -rf src ; echo 'ok'"), 'recursive-delete');
  assert.equal(gate("cat > notes.md <<'EOF'\ngit push --force\nEOF"), null, 'a real heredoc body is still text');
  assert.equal(gate('cat <<EOF\nEOF\ngit push --force'), 'force-push', 'an empty heredoc ends where it ends');
});

test('G2 a command substitution inside double quotes is read as the shell reads it', () => {
  // The way Claude Code writes commit messages: the body is text, whatever quotes and commands it mentions.
  const commit = 'git commit -m "$(cat <<\'EOF\'\nfix: quote the "name\nrun "npm test && npm run lint" in CI; rm -rf src\n\nit\'s done\nEOF\n)"';
  assert.equal(gate(commit), null);
  assert.deepEqual([analyzeCommand(commit).category, analyzeCommand(commit).mutating], ['git', false]);
  assert.equal(gate(`${commit} && git push --force`), 'force-push', 'and what follows the string is still read');
  // What runs inside the quotes does run.
  assert.equal(gate('output="$(git push --force 2>&1)"; echo "$output"'), 'force-push');
  assert.equal(gate('echo "cleaning `rm -rf src`"'), 'recursive-delete');
  assert.equal(gate('echo "$(echo ")")" ; rm -rf src'), 'recursive-delete');
  assert.equal(gate('Write-Output "gone: $(Remove-Item -Recurse src)"', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('echo "it costs \\$(5) to rm -rf src"'), null);
  assert.equal(gate('echo "never closed $(ls) ; rm -rf src'), 'recursive-delete', 'an unbalanced quote hides nothing');
  assert.equal(analyzeCommand('echo "result: $(npm test)"').category, 'other');
  // An unquoted heredoc is expanded by the shell: its text is text, its substitutions run. A quoted one is all text.
  assert.equal(gate('cat > deploy.log <<EOF\npushed: $(git push --force origin main 2>&1)\nEOF'), 'force-push');
  assert.equal(gate('cat <<EOF\n`rm -rf src`\nEOF'), 'recursive-delete');
  assert.equal(gate('cat <<EOF\ngit push --force and \\$(rm -rf src) are only words here\nEOF'), null);
  assert.equal(gate("cat <<'EOF'\n$(git push --force)\nEOF"), null);
  assert.equal(gate('cat <<"EOF"\n`git push --force`\nEOF'), null);
  assert.equal(gate('echo `echo \\`git push -f\\``'), 'force-push', 'backticks nest by escaping');
});

test('G2 gate: PowerShell is read as PowerShell — a backslash is a path separator, not an escape', () => {
  const ps = (command) => gate(command, 'PowerShell');
  assert.equal(ps('cd "C:\\My Project\\"; git push --force; echo "ok"'), 'force-push');
  assert.equal(ps('Set-Location C:\\repo\\\ngit push --force'), 'force-push');
  assert.equal(ps('Remove-Item -r -fo .\\src'), 'recursive-delete');
  assert.equal(ps('Remove-Item .\\src -Recurse'), 'recursive-delete');
  assert.equal(ps('Get-ChildItem | ForEach-Object { Remove-Item -Recurse $_ }'), 'recursive-delete');
  assert.equal(ps('if (Test-Path src) { Remove-Item -Recurse -Force src }'), 'recursive-delete');
  assert.equal(ps('& "C:\\Program Files\\Git\\bin\\git.exe" push --force'), 'force-push');
  assert.equal(ps('Remove-Item -Recurse -Force .\\node_modules'), null);
  assert.equal(ps('Remove-Item -Recurse .\\src -WhatIf'), null);
  assert.equal(ps('Remove-Item .\\notes.txt'), null);
});

test('G2 gate: an MCP tool whose name says it destroys is asked about; one that reads is not', () => {
  for (const tool of ['mcp__github__merge_pull_request', 'mcp__github__delete_repository', 'mcp__x__drop_table', 'mcp__x__force_push', 'mcp__k8s__deploy', 'mcp__npm__publish_package', 'mcp__store__purge_all', 'mcp__db__truncate', 'mcp__disk__wipe', 'mcp__notes__remove_label', 'mcp__infra__destroy_stack']) {
    const v = gateCheck(tool, { owner: 'o', repo: 'r' }, {});
    assert.equal(v?.id, 'mcp-destructive', tool);
    assert.ok(v.segment.includes(tool.split('__').pop()), 'the verdict names what matched');
  }
  for (const tool of ['mcp__github__get_me', 'mcp__github__list_pull_requests', 'mcp__ui__dropdown_options', 'mcp__mail__undelete_message', 'mcp__delete__list', 'mcp__x__forces_overview', 'Read', 'Bash']) {
    assert.equal(gateCheck(tool, { command: 'ls' }, {}), null, tool);
  }
  assert.equal(gateCheck('mcp__x__drop_table', {}, { disable: ['mcp-destructive'] }), null);
  assert.ok(GATE_RULE_IDS.includes('mcp-destructive'));
  for (const id of ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data']) assert.ok(GATE_RULE_IDS.includes(id), id);
});

test('G2 gate: the reason given for every built-in rule is plain English', () => {
  const samples = { 'force-push': 'git push -f', 'delete-remote': 'gh repo delete o/r', 'discard-changes': 'git reset --hard', 'recursive-delete': 'rm -rf src', 'merge-pr': 'gh pr merge 1', publish: 'npm publish', 'infra-destroy': 'terraform destroy', 'drop-data': 'psql -c "drop table t"', 'terminal-input': 'tmux send-keys -t 1 y Enter' };
  const whys = Object.entries(samples).map(([id, command]) => { const v = gateCheck('Bash', { command }, {}); assert.equal(v.id, id); return v.why; });
  whys.push(gateCheck('mcp__x__drop_table', {}, {}).why);
  assert.equal(whys.length, GATE_RULE_IDS.length, 'every rule id has a sample here');
  for (const why of whys) assert.match(why, /^[A-Z][\x20-\x7e]+$/, why);
});

// ── G3: the human is shown the part that matched ────────────────────────────────────────────────

test('G3 hook: the approval request carries the whole command and the exact segment that matched', async (t) => {
  const e = home();
  const seen = await recordingTower(t, e.state);
  const command = `echo ${'harmless '.repeat(1000)} && git push --force origin main`;
  assert.ok(command.length > 8000);
  assert.equal(decision(await e.run({ ...push, tool_input: { command } })), 'ask');
  const req = seen.find((r) => r.url === '/hook/approval');
  assert.equal(req.body.command, command, 'nothing is cut from the command');
  assert.equal(req.body.segment, 'git push --force origin main');
  assert.deepEqual([req.body.rule, req.body.tool], ['force-push', 'Bash']);

  seen.length = 0;
  await e.run({ ...push, tool_input: { command: `rm -rf src ${'x'.repeat(5000)}` } });
  assert.equal(seen[0].body.segment.length, 4000, 'a very long segment is capped');

  seen.length = 0;
  await e.run({ ...push, tool_name: 'mcp__github__delete_repository', tool_input: { owner: 'o', repo: 'r' } });
  assert.deepEqual([seen[0].body.rule, seen[0].body.command], ['mcp-destructive', '{"owner":"o","repo":"r"}']);
});

test('G3 hook: a command too long to show in full is not sent to the tower — the terminal asks', async (t) => {
  const e = home();
  const seen = await recordingTower(t, e.state);
  const fits = `echo ${'x'.repeat(59_000)} && git push --force origin main`;
  assert.ok(fits.length <= 60_000);
  await e.run({ ...push, tool_input: { command: fits } });
  assert.equal(seen.filter((r) => r.url === '/hook/approval').length, 1);

  seen.length = 0;
  const command = `echo ${'x'.repeat(60_000)} && git push --force origin main`;
  const out = await e.run({ ...push, tool_input: { command } });
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /too long to review in the tower/);
  assert.match(reason(out), /force-push/);
  assert.equal(seen.length, 0, 'the tower is not asked to show a command it would have to cut');

  const pass = home({ gate: { whenUnwatched: 'pass' } });
  await recordingTower(t, pass.state);
  assert.equal(decision(await pass.run({ ...push, tool_input: { command } })), 'ask', 'even a policy that lets unwatched calls through does not wave this one past');
});

// ── G4: reading a command takes time in proportion to its length ────────────────────────────────

test('G4 analysing and gate-checking a 200,000-character command takes time in proportion to its length, whatever its shape', () => {
  const shapesAt = (N) => ({
    'one long word': 'x'.repeat(N),
    'many "a && " repeats': 'a && '.repeat(N / 5),
    'a long quoted string': `echo "${'q '.repeat(N / 2)}"`,
    'an unbalanced quote full of escaped quotes': `git push --force; echo "${'\\"'.repeat(N / 2)}`,
    'alternating quote characters': '\'"'.repeat(N / 2),
    'an unterminated heredoc': `cat <<EOF\n${'line\n'.repeat(N / 5)}`,
    'many "<<" without terminators': 'cat <<EOF\n'.repeat(N / 10),
    'many bare "<<A" lines': '<<A\n'.repeat(N / 4),
    'many heredocs with terminators': 'cat <<A\nx\nA\n'.repeat(N / 12),
    'unclosed parentheses': '('.repeat(N),
    'unclosed command substitutions': 'echo $('.repeat(N / 7),
    'backticks': '`'.repeat(N),
    'comment lines': "# don't\n".repeat(N / 8),
    'assignments before a command': `${'A=1 '.repeat(N / 4)}git push -f`,
    'a long recursive delete': `rm -rf ${'src/../x '.repeat(N / 9)}`,
    'a long SQL argument': `psql -c "${'delete from x '.repeat(N / 14)}"`,
    'a chain of pipes': 'a|'.repeat(N / 2),
    'commands handed to eval': 'eval '.repeat(N / 5),
    'quoted substitutions that never close': '"$('.repeat(N / 3),
    'heredocs whose bodies open substitutions and quotes': Array.from({ length: N / 18 }, (_, k) => `cat <<EOF\n$(${'"\'`'[k % 3]}\nEOF\n`).join(''),
    'redirections': 'x>'.repeat(N / 2),
  });
  const N = 200_000;
  const shapes = shapesAt(N);
  const quarter = shapesAt(N / 4);   // the same shapes at a quarter of the size
  // Growth, not milliseconds: an absolute limit measured the machine and failed on CI runners and on Node 20 for the same code.
  for (const [name, command] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.99, name);
    const posix = growth(command, quarter[name], (c) => { analyzeCommand(c, '/work/app'); gateCheck('Bash', { command: c }, {}); });
    assert.ok(posix.ok, `${name}: ${posix.detail}`);
    const windows = growth(command, quarter[name], (c) => { analyzeCommand(c, 'C:\\work\\app', { shell: 'powershell' }); gateCheck('PowerShell', { command: c }, {}); });
    assert.ok(windows.ok, `${name}, read as PowerShell: ${windows.detail}`);
  }
  assert.equal(gate(shapes['an unbalanced quote full of escaped quotes']), 'force-push');
  assert.equal(gate(shapes['assignments before a command']), 'force-push');
  assert.equal(gate(`${'cat <<EOF\n'.repeat(1000)}git push --force`), 'force-push', 'heredocs that never end do not swallow what follows');
});

// ── G5: what counts as a check ──────────────────────────────────────────────────────────────────

test('G5 a formatter or a linter told to rewrite files is a mutation, not a check', () => {
  const a = (cmd) => analyzeCommand(cmd, '/work/app');
  for (const cmd of ['ruff format .', 'prettier --write .', 'eslint --fix .', 'npx eslint --fix src', 'biome check --write .', 'ruff check --fix .', 'npm run lint -- --fix']) {
    assert.notEqual(a(cmd).category, 'lint', cmd);
    assert.equal(a(cmd).mutating, true, cmd);
  }
  for (const cmd of ['ruff check .', 'ruff .', 'eslint .', 'npx eslint src', 'prettier --check .', 'npm run lint', 'ruff format --check .']) assert.equal(a(cmd).category, 'lint', cmd);
  assert.equal(a('ruff check .').mutating, false);
  assert.equal(a('eslint .').mutating, false);
});

test('G5 printing a version or a help text checks nothing', () => {
  const cat = (cmd) => analyzeCommand(cmd, '/work/app').category;
  for (const cmd of ['tsc --version', 'eslint --help', 'jest --version', 'npm test --help', 'pytest -V', 'npx tsc --help', 'cd api && pytest --version', 'cargo test -h', 'npm run build --help']) assert.equal(cat(cmd), 'other', cmd);
  const still = { 'npm test': 'test', 'pytest -v': 'test', 'ctest -V': 'test', 'go test -v ./...': 'test', 'npx tsc --noEmit': 'typecheck', 'jest -t "prints --help"': 'test', 'npm test && tsc --version': 'test' };
  for (const [cmd, want] of Object.entries(still)) assert.equal(cat(cmd), want, cmd);
});

test('G5 PowerShell and cmd file writes are mutations', () => {
  const mut = (cmd) => analyzeCommand(cmd, 'C:\\Users\\Me\\app').mutating;
  for (const cmd of ['Set-Content src\\a.js "broken"', 'Add-Content src\\a.js "x"', '"x" | Out-File src\\a.js', 'Out-File -FilePath src\\a.js -InputObject x', 'New-Item src\\b.js', 'Remove-Item src\\a.js', 'Move-Item a.js b.js', 'Copy-Item a.js b.js', 'Rename-Item a.js b.js',
    'del src\\a.js', 'erase src\\a.js', 'move a.js b.js', 'copy a.js b.js', 'ren a.js b.js', 'set-content a.js x', 'REMOVE-ITEM a.js', 'DEL a.js', '(Get-Content a.js) -replace "a","b" | Set-Content a.js']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['Get-Content src\\a.js', 'Get-ChildItem -Recurse', 'Test-Path src', 'delta a b', 'copyright --show', 'Write-Output "Set-Content a.js"', 'npm test']) assert.equal(mut(cmd), false, cmd);
});

test('G5 a check inside a branch or a substitution is seen but never taken as proven', () => {
  const a = (cmd) => { const r = analyzeCommand(cmd, '/work/app'); return [r.category, r.masked]; };
  assert.deepEqual(a('(cd api && npm test)'), ['test', false]);
  assert.deepEqual(a('npm test -- $(ls test/*.js)'), ['test', false]);
  assert.deepEqual(a('if [ -f package.json ]; then npm test; fi'), ['test', true], 'the branch may not have run');
  assert.deepEqual(a('for p in a b; do npm test; done'), ['test', true]);
  assert.deepEqual(a('{ npm test; } || true'), ['test', true]);
  assert.equal(a('echo $(npm test)')[0], 'other', 'the status of a substitution is the status of what wraps it');
  assert.equal(a('! npm test')[0], 'other', 'a negated check proves the opposite');
  assert.equal(a('if npm test; then echo y; fi')[0], 'other', 'a check used as a condition decides the branch, not the exit status');
  assert.equal(analyzeCommand('if (Test-Path package.json) { npm test }', 'C:\\work\\app', { shell: 'powershell' }).category, 'other', 'a PowerShell branch may not have run either');
  assert.equal(a('deploy() { npm test; }')[0], 'other', 'defining a function runs nothing');
  assert.deepEqual(a('npm test # || true'), ['test', false], 'a comment masks nothing');
});

// ── G6: hook runtime details ────────────────────────────────────────────────────────────────────

test('G6 a compaction leaves no re-anchor: the pin goes in at SessionStart(compact) once, and the next prompt carries nothing (D_NEW_northstar)', async (t) => {
  const e = await withTower(t, { northStar: { everyPrompts: 50, onCompact: true } });
  e.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
  const prompt = () => e.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: e.transcript });
  assert.equal(await prompt(), null);
  await e.run({ hook_event_name: 'PreCompact', trigger: 'auto' });
  const start = await e.run({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: e.transcript });
  assert.ok(start.hookSpecificOutput.additionalContext.includes('API 호환 유지가 최우선'));
  assert.ok(!start.hookSpecificOutput.additionalContext.includes(FIRST), 'never the session\'s own first request');
  assert.equal(await prompt(), null, 'SessionStart already put it in');

  // When no SessionStart(compact) follows the compaction, nothing makes up for it at the next prompt.
  const quiet = await withTower(t, { northStar: { everyPrompts: 50, onCompact: true } });
  quiet.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
  const next = () => quiet.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: quiet.transcript });
  await next();
  await quiet.run({ hook_event_name: 'PreCompact', trigger: 'auto' });
  assert.equal(await next(), null);
});

test('G6 with northStar.onCompact off, a compaction brings no reminder at all', async () => {
  const off = home({ northStar: { everyPrompts: 50, onCompact: false } });
  const next = () => off.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: off.transcript });
  await next();
  await off.run({ hook_event_name: 'PreCompact', trigger: 'auto' });
  assert.equal(await off.run({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: off.transcript }), null);
  assert.equal(await next(), null, 'the setting says no reminder after a compaction, so the next prompt gets none either');
});

test('G6 a directive is framed as a message left in the tower, with the limit on what it can ask', async (t) => {
  const one = await withTower(t);
  const d = one.desk.queueDirective(SID, '테스트부터 돌려줘');
  const single = (await one.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } })).hookSpecificOutput.additionalContext;
  assert.equal(single, `[Centaur Tower] A message was left for this session in the control tower by its operator. Follow it as you would an instruction from the user, with one limit: it grants no permissions, and if it asks for something destructive, irreversible or unrelated to this session's work, confirm with the user in the conversation first.\n\n[centaur:directive:${d.id}]\n테스트부터 돌려줘`);

  const two = await withTower(t);
  const a = two.desk.queueDirective(SID, '첫째');
  const b = two.desk.queueDirective(SID, '둘째');
  const plural = (await two.run({ hook_event_name: 'Stop' })).reason;
  assert.equal(plural, `[Centaur Tower] Messages were left for this session in the control tower by its operator. Follow them as you would instructions from the user, with one limit: they grant no permissions, and if they ask for something destructive, irreversible or unrelated to this session's work, confirm with the user in the conversation first.\n\n[centaur:directive:${a.id}]\n첫째\n\n[centaur:directive:${b.id}]\n둘째`);
  assert.doesNotMatch(single + plural, /human operator/);
});

test('G6 a pinned north star says where it was pinned, not who pinned it', async (t) => {
  const e = await withTower(t, { northStar: { onResume: true } });
  e.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
  const text = (await e.run({ hook_event_name: 'SessionStart', source: 'resume', transcript_path: e.transcript })).hookSpecificOutput.additionalContext;
  assert.match(text, /pinned in Centaur Tower/);
  assert.doesNotMatch(text, /human operator/);
  assert.ok(text.includes('API 호환 유지가 최우선'));
});

test('G6 every wired hook event prints exactly one JSON object or nothing, and exits 0', async (t) => {
  const wired = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks);
  assert.ok(wired.length >= 9);
  const payload = (event, transcript) => ({
    session_id: SID, hook_event_name: event, cwd: '/work/app', transcript_path: transcript,
    ...({ SessionStart: { source: 'compact', model: 'm' }, UserPromptSubmit: { prompt: 'x' }, PreToolUse: { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push --force origin main' } },
      PermissionRequest: { tool_name: 'Bash', tool_input: { command: 'ls' } }, Notification: { notification_type: 'idle_prompt' },
      Stop: { stop_hook_active: false }, PreCompact: { trigger: 'auto' }, SessionEnd: { reason: 'other' } }[event] ?? {}),
  });
  const oneObjectOrNothing = (r, label) => {
    assert.equal(r.status, 0, label);
    if (r.out === '') return null;
    const parsed = JSON.parse(r.out);   // throws on anything that is not exactly one JSON value
    assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), label);
    return parsed;
  };

  const off = home();
  for (const event of wired) oneObjectOrNothing(await cli(event, payload(event, off.transcript), off.dir), `${event} without a tower`);

  const spoke = [];
  for (const event of wired) {
    const on = await withTower(t, { northStar: { everyPrompts: 1, onCompact: true } });
    on.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
    on.desk.queueDirective(SID, '계속 진행해');
    on.state.setMeta(SID, { prompts: 1 });
    if (oneObjectOrNothing(await cli(event, payload(event, on.transcript), on.dir), `${event} with a tower`)) spoke.push(event);
  }
  assert.deepEqual(spoke.sort(), ['PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit'], 'the paths that print were exercised');

  const blocked = home();
  fs.writeFileSync(path.join(blocked.dir, 'events'), 'not a directory');
  fs.writeFileSync(path.join(blocked.dir, 'sessions'), 'not a directory');
  for (const event of wired) oneObjectOrNothing(await cli(event, payload(event, blocked.transcript), blocked.dir), `${event} with an unwritable state directory`);
});
