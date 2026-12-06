// Round-6 fixes for the command reader and the gate's rule book: what an independent skeptic proved
// against round 5 (C1–C6). The reader says "scratch" or "elsewhere" only where the line makes it certain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const WIN = 'C:\\work\\app';
const PS = { shell: 'powershell' };
const mut = (cmd) => analyzeCommand(cmd, CWD).mutating;
const cat = (cmd) => analyzeCommand(cmd, CWD).category;
const away = (cmd) => analyzeCommand(cmd, CWD).elsewhere;
const psMut = (cmd) => analyzeCommand(cmd, WIN, PS).mutating;
const psAway = (cmd) => analyzeCommand(cmd, WIN, PS).elsewhere;
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;

// ── C1: a chain that ends behind a subshell, an arithmetic command or a group ───────────────────

test('C1 what a command after "&&" set is unknown once its chain has ended, whatever the last link was', () => {
  for (const cmd of ['test -d /tmp/x && cd /tmp/x && (ls); echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && (( n > 1 )); echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && (ls) || echo hi > out.txt',
    'S=src; test -n "$CI" && S=/tmp/x && (true); echo x > $S/a.js', 'test -d /tmp/x && cd /tmp/x && (ls)\necho hi > out.txt', 'test -d /tmp/x && cd /tmp/x && { (ls); }; echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && ((ls); (pwd)); echo hi > out.txt',
    'test -d /tmp/x && cd /tmp/x && ls | (cat); echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && (ls) & echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && (ls); echo "$(echo hi > out.txt)"', 'test -d /tmp/x && cd /tmp/x && (ls); (echo hi > out.txt)',
    'test -d /tmp/x && cd /tmp/x && (cd sub; ls); echo hi > out.txt', 'test -n "$CI" && export S=/tmp/x && (true); echo x > $S/a.js', '(test -d /tmp/x && cd /tmp/x && (ls); echo hi > out.txt)',
    'test -d /tmp/x && cd /tmp/x && for f in a b; do (echo $f); done; echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && if [ -f a ]; then (ls); fi; echo hi > out.txt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(away('test -d /tmp/x && cd /tmp/x && (ls); npm test'), false);
  assert.equal(away('test -d /tmp/x && cd /tmp/x && (ls) || npm test'), false);
  // while the chain goes on — through the subshell, and inside it — what it set holds
  for (const cmd of ['test -d /tmp/x && cd /tmp/x && (ls) && echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x && (echo a > one.txt; echo b > two.txt)', 'test -d /tmp/x && cd /tmp/x && (ls) | cat > out.txt', 'cd /tmp/x && (ls); echo hi > out.txt',
    'test -n "$CI" && S=/tmp/x && (true) && cmd > $S/out.log', 'test -d /tmp/x && cd /tmp/x && if [ -f a ]; then (ls); echo hi > out.txt; fi']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.equal(away('test -d /tmp/r && cd /tmp/r && (ls) && npm test'), true);
});

// ── C2: a list sent to the background ───────────────────────────────────────────────────────────

test('C2 a list sent to the background runs in a subshell: nothing it set holds for what follows', () => {
  for (const cmd of ['cd /tmp/x && npm start & sleep 2; curl -s localhost:3000 > result.html', 'cd /tmp/x && nohup npm start > server.log 2>&1 & echo started > status.txt', '{ cd /tmp/x && npm start; } & echo hi > out.txt',
    'cd /tmp/x && npm start &\necho hi > out.txt', 'S=/tmp/x && npm start & echo hi > $S/out.txt', 'S=src; S=/tmp/x && npm start & echo hi > $S/a.js', 'export S=/tmp/x && npm start & echo hi > $S/out.txt', '{ S=/tmp/x; npm start; } & echo hi > $S/out.txt',
    'eval "cd /tmp/x" && npm start & echo hi > out.txt', 'eval "cd /tmp/x; npm start" & echo hi > out.txt', 'cd /tmp/x && (npm start) & echo hi > out.txt', 'cd /tmp/x && npm start | tee log & echo hi > out.txt', 'cd /tmp/x && npm start &>/dev/null & echo hi > out.txt',
    'cd /tmp/x && npm start & echo "$(echo hi > out.txt)"', '(cd /tmp/x && npm start & echo hi > out.txt)', 'bash -c "cd /tmp/x && npm start & echo hi > out.txt"', 'TMPDIR=/tmp/mine && npm start & cmd > "$(mktemp)"', 'cd /tmp/x && npm start & cd sub && echo hi > out.txt',
    'S=/tmp/x && T=/tmp/y & echo hi > $S/a', 'cd /tmp/x && { S=/tmp/y && npm start & echo hi > $S/out.txt; }', 'cd /tmp/x && cat > f <<EOF &\n$(echo hi > out.txt)\nEOF',
    // a loop or a branch is one command of the list it stands in
    'cd /tmp/x && for i in 1 2 3; do sleep 1; done & echo hi > out.txt', 'cd /tmp/x && while sleep 1; do date >> log; done & echo started > status.txt', 'cd /tmp/x && if true; then npm start; fi & echo hi > out.txt',
    'cd /tmp/x && for i in 1 2; do if true; then sleep 1; fi; done && echo ok > log & echo hi > out.txt', 'cd /tmp/x && case $1 in a) npm start ;; esac & echo hi > out.txt', 'S=/tmp/x && until false; do break; done & echo hi > $S/a',
    'cd /tmp/x && if a; then b; fi | cat & echo hi > out.txt', 'cd /tmp/x; if c; then cd /work/shop-api; npm start & fi; echo hi > out.txt', 'cd /tmp/x; cd /work/shop-api && if a & b; then :; fi; echo hi > out.txt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(away('cd /tmp/x && sleep 1 & npm test'), false);
  assert.equal(away('{ cd /tmp/x; sleep 1; } & npm test'), false);
  assert.equal(away('cd /tmp/x && while true; do break; done & npm test'), false);
  assert.equal(analyzeCommand('cd C:\\Users\\me\\AppData\\Local\\Temp\\x && npm start & echo hi > out.txt', WIN, PS).mutating, true);
  // inside the list its own cd and assignments hold, and a list that goes nowhere leaves the line where it stood
  for (const cmd of ['cd /tmp/x && npm start > server.log 2>&1 &', 'cd /tmp/x && nohup npm start > server.log 2>&1 & sleep 2', 'S=/tmp/x && npm start > $S/server.log 2>&1 & echo started', 'cd /tmp/x && while sleep 1; do date >> log; done &',
    'S=/tmp/x; cd /tmp/y && npm start & echo hi > $S/out.txt', 'cd /tmp/x; npm start & echo hi > out.txt', '{ cd /tmp/x && npm start > server.log; } &', 'cd /tmp/x && npm start > a.log & cd /tmp/y && npm start > b.log &', 'cd /tmp/x && (npm start &); echo hi > out.txt',
    'cd /tmp/x; cd sub & echo hi > out.txt', 'cd /tmp/x; (cd sub && npm start) & echo hi > out.txt', 'cd /tmp/x; for f in a b; do npm start & done; echo hi > out.txt', 'cd /tmp/x && for i in 1 2; do sleep 1 & done; echo hi > out.txt',
    'for f in a b; do echo $f; done & S=/tmp/x; echo hi > $S/out.txt', 'cd /tmp/x && npm start & wait; echo done > /tmp/x/done']) {
    assert.equal(mut(cmd), false, cmd);
  }
  // what the list assigned and, if it went anywhere, the directory are unknown afterwards — as after an assignment that carries the "&" itself
  for (const cmd of ['S=/tmp/x; S=src & echo x > $S/a.js', 'S=/tmp/x; S=src && npm start & echo x > $S/a.js', 'S=/tmp/x; true && S=src && npm start & echo x > $S/a.js', 'TMPDIR=build & cmd > $TMPDIR/x', 'TMPDIR=build && npm start & cmd > $TMPDIR/x',
    'cd /tmp/x; cd sub && npm start & echo hi > out.txt', 'cd /tmp/x; { cd sub; npm start; } & echo hi > out.txt', 'cd /tmp/x; true && cd /work/shop-api && npm start & echo hi > out.txt', 'cd /tmp/x; for f in a b; do cd /work/shop-api; done & echo hi > out.txt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(away('cd /tmp/review/base; sleep 1 & npm test'), true);
  assert.equal(away('cd /tmp/x && npm start & cd /tmp/y && npm test'), true);
  assert.equal(cat('cd /tmp/x && sleep 1 & npm test'), 'test');
});

// ── C3: PowerShell variables ────────────────────────────────────────────────────────────────────

test('C3 PowerShell: only $env:TEMP, $env:TMP and $env:TMPDIR name the temp directory, and an assignment makes its name unknown', () => {
  for (const cmd of ['$TMP = "src"; echo hi > $TMP\\a.js', '$TEMP = "C:\\work\\app\\src"; echo hi > $TEMP\\a.js', '$TMPDIR = "src"; npm test > $TMPDIR\\out.log', '$TMP = "src"; cd $TMP; echo hi > a.js', 'echo hi > $TMP\\a.js', 'echo hi > $TEMP/a.js',
    'echo hi > $TMPDIR\\a.js', 'echo hi > ${TMP}\\a.js', '$tmp = "src"; echo hi > $tmp\\a.js', 'cd $TEMP; echo hi > a.js', 'rm -r $TMP\\cache', '$env:TEMP = "C:\\work\\app\\src"; echo hi > $env:TEMP\\a.js',
    '$env:TMP = "src"; echo hi > "$env:TMP\\a.js"', '$Env:Temp = "src"; echo hi > $ENV:TEMP\\a.js', '${env:TEMP} = "src"; echo hi > $env:TEMP\\a.js', '$env:TEMP="src"; echo hi > $env:TEMP\\a.js', '$env:TEMP += "\\..\\..\\work"; echo hi > $env:TEMP\\a.js',
    '$env:TEMP = "src"; cd $env:TEMP; echo hi > a.js', 'echo hi > $env:USERPROFILE\\a.js', 'echo hi > $env:TEMPX\\a.js', 'S=/tmp/x; $S = "src"; echo hi > $S\\a.js', "echo hi > '$env:TEMP\\a.js'",
    // … for the rest of the line, wherever on it the assignment stands
    'if ($x) { $env:TEMP = "src" }; echo hi > $env:TEMP\\a.js', '($env:TEMP = "src"); echo hi > $env:TEMP\\a.js', 'gci | % { $env:TMP = $_.Name }; echo hi > $env:TMP\\a.js', '$env:TEMP="C:\\work\\export"; echo hi > $env:TEMP\\a.js',
    'S=/tmp/x; if ($x) { $S = "src" }; echo hi > $S\\a.js', '$env:TEMP = "src" & echo hi > $env:TEMP\\a.js', 'if ($x) { $env:TEMP = "src" }; cd $env:TEMP; echo hi > a.js',
    // … and however one of the temp directory's names is given a value
    '[string]$env:TEMP = "src"; echo hi > $env:TEMP\\a.js', '$env:TEMP, $x = "src", 1; echo hi > $env:TEMP\\a.js', 'Set-Item env:TEMP src; echo hi > $env:TEMP\\a.js', 'Set-Item -Path Env:\\TMP -Value src; echo hi > $env:TMP\\a.js',
    'Remove-Item env:TMPDIR; echo hi > $env:TMPDIR\\a.js', 'if (($env:TEMP = "src")) { }; echo hi > $env:TEMP\\a.js']) {
    assert.equal(psMut(cmd), true, cmd);
  }
  for (const cmd of ['Write-Host $env:TEMP; echo hi > $env:TEMP\\a.js', '$p = $env:TEMP; echo hi > $env:TEMP\\a.js', 'if ($env:TEMP -eq "x") { exit }; echo hi > $env:TEMP\\a.js', '$p = "$env:TEMP\\x"; echo hi > $env:TEMP\\a.js',
    'if ($env:TEMP.Length -ge 3) { echo hi > $env:TEMP\\a.js }', '$env:TEMPLATE = "src"; echo hi > $env:TEMP\\a.js']) {
    assert.equal(psMut(cmd), false, cmd);
  }
  assert.equal(psMut('echo hi > $env:TEMP\\a.js; $env:TEMP = "src"'), false, 'the write came first');
  assert.equal(psMut('$env:TMP = "src"; echo hi > $env:TEMP\\a.js'), false, 'another name');
  assert.equal(psAway('$TMP = "C:\\work\\app"; cd $TMP; npm test'), false);
  assert.equal(psAway('cd $TMP; npm test'), false);
  assert.equal(psAway('$env:TEMP = "C:\\work\\app"; cd $env:TEMP; npm test'), false);
  for (const cmd of ['echo hi > $env:TEMP\\a.js', 'echo hi > $env:TMP\\a.js', 'echo hi > $env:TMPDIR\\a.js', 'echo hi > "$env:TEMP\\a.js"', 'echo hi > $Env:Temp\\a.js', 'echo hi > ${env:TEMP}\\a.js', 'npm test > $env:TEMP\\out.log 2>&1',
    'cd $env:TEMP; echo hi > a.js', 'rm -r $env:TEMP\\cache', '$log = "x"; echo hi > $env:TEMP\\a.js']) {
    assert.equal(psMut(cmd), false, cmd);
  }
  assert.equal(psAway('cd $env:TEMP; npm test'), true);
  // in a POSIX shell the names mean what they meant
  for (const cmd of ['echo hi > $TMP/a.js', 'echo hi > "$TMPDIR/out.txt"', 'cmd > $TEMP/x', 'cmd > ${TMPDIR:-/tmp}/x.log']) assert.equal(mut(cmd), false, cmd);
  assert.equal(mut('echo hi > $env:TEMP/a.js'), true, 'in bash $env is a variable like any other');
});

// ── C4: constructs the reader does not follow ───────────────────────────────────────────────────

test('C4 from a construct that changes a variable or the directory in a way nobody follows, nothing the line states is believed', () => {
  for (const cmd of ['S=/tmp/x; f() { S=src; }; f; echo x > $S/a.js', 'A=/tmp/x; f() { echo x > $A/f; }; A=src; f', 'S=/tmp/x; . ./env.sh; echo x > $S/a.js', "S=/tmp/x; printf -v S '%s' src; echo x > $S/a.js", 'select S in a b; do echo x > $S/a.js; done',
    'S=/tmp/x; ((S=1)); echo x > $S/a.js', 'S=/tmp/x; S[0]=src; echo x > $S/a.js', "cd /tmp/x; env -C /work/shop-api sh -c 'echo hi > a.js'",
    // a function, however it is written, and whatever it does when it is called
    'cd /tmp/x; f() { cd /work/shop-api; }; f; echo hi > a.js', 'S=/tmp/x; function f { S=src; }; f; echo x > $S/a.js', 'S=/tmp/x; function f() { S=src; }; f; echo x > $S/a.js', 'S=/tmp/x; f () { S=src; }; f; echo x > $S/a.js',
    'S=/tmp/x; f()\n{\n  S=src\n}\nf; echo x > $S/a.js', 'A=/tmp/x; f() ( echo x > $A/f ); A=src; f', 'f() { TMPDIR=src; }; f; echo x > $TMPDIR/a.js', 'f() { S=src; }; S=/tmp/x; f; echo x > $S/a.js', 'f() { cd /work/shop-api; }; cd /tmp/x; f; echo hi > a.js',
    'f() { :; }; T=$(mktemp); cmd > $T', 'A=/tmp/x; f() { (echo x > $A/f); }; A=src; f', 'A=/tmp/x; f() { echo "$(echo x > $A/f)"; }; A=src; f', 'S=/tmp/x; f(){ S=src; }; f; echo x > $S/a.js', 'S=/tmp/x; f ( ) { S=src; }; f; echo x > $S/a.js',
    'S=/tmp/x; function f\n{\n  S=src\n}\nf; echo x > $S/a.js', 'cd /tmp/x; f(){ echo hi > a.js; cd /work/shop-api; }; f; f',
    // a sourced file, and the builtins that assign by a name of their own
    'S=/tmp/x; source ./env.sh; echo x > $S/a.js', 'cd /tmp/x; . ./env.sh; echo hi > a.js', 'S=/tmp/x; let S=1; echo x > $S/a.js', 'S=/tmp/x; read -r T; echo x > $S/a.js', 'S=/tmp/x; while read -r l; do echo $l > $S/a.js; done < in.txt',
    'S=/tmp/x; getopts ab S; echo x > $S/a.js', 'S=/tmp/x; mapfile -t S < in.txt; echo x > $S/a.js', 'S=/tmp/x; readarray S < in.txt; echo x > $S/a.js', 'S=/tmp/x; select S in a b; do echo x > $S/a.js; done', 'S=/tmp/x; printf -vS %s src; echo x > $S/a.js',
    "S=/tmp/x; trap 'S=src' DEBUG; echo x > $S/a.js", "cd /tmp/x; trap 'cd /work/shop-api' DEBUG; echo hi > a.js", 'S=/tmp/x; declare -n R=S; R=src; echo x > $S/a.js', 'S=/tmp/x; local -n R=S; R=src; echo x > $S/a.js', 'S=/tmp/x; typeset -n R=S; R=src; echo x > $S/a.js',
    'S=/tmp/x; declare S[0]=src; echo x > $S/a.js', 'S=/tmp/x; S[0]+=/../../work/shop-api; echo x > $S/a.js',
    // arithmetic, as a command, a condition or a loop
    'S=/tmp/x; (( S = 1 )); echo x > $S/a.js', 'S=/tmp/x; (( S++ )); echo x > $S/a.js', 'S=/tmp/x; if (( S = 1 )); then echo x > $S/a.js; fi', 'S=/tmp/x; while (( S-- > 0 )); do echo x > $S/a.js; done', 'for ((A=0;A<1;A++)); do echo x > $A/f; done',
    'A=/tmp/x; for ((A=0;A<1;A++)); do echo x > $A/f; done', 'A=/tmp/x; for (( i = 0; i < 2; i++ )); do A=src; done; echo x > $A/f',
    // env -C, whatever it runs and wherever it stands among the launchers
    'cd /tmp/x; env -C /work/shop-api touch a.js', 'cd /tmp/x; env --chdir=/work/shop-api touch a.js', 'cd /tmp/x; env --chdir /work/shop-api touch a.js', 'cd /tmp/x; env -i -C /work/shop-api touch a.js', 'cd /tmp/x; env -u A -C /work/shop-api touch a.js',
    'cd /tmp/x; nohup env -C /work/shop-api touch a.js', 'cd /tmp/x; sudo env -C /work/shop-api touch a.js', 'cd /tmp/x; A=1 env -C /work/shop-api touch a.js', 'cd /tmp/x; /usr/bin/env -C /work/shop-api touch a.js',
    // … and nothing the line states after it is believed either
    'f() { S=src; }; S=/tmp/x; echo x > $S/a.js', '. ./env.sh; cd /tmp/x && echo hi > out.txt', 'source ./env.sh; echo hi > "$TMPDIR/out.txt"', 'trap cleanup EXIT; T=$(mktemp); cmd > $T', '(( n++ )); cmd > "$(mktemp)"']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['cd /tmp/x; env -C /work/shop-api npm test', 'cd /tmp/x; . ./env.sh; npm test', 'cd /tmp/x; f() { cd /work/shop-api; }; f; npm test', 'f() { :; }; cd /tmp/x && npm test', 'cd /tmp/x; (( n++ )); npm test', 'cd /tmp/x; read -r l; npm test']) {
    assert.equal(away(cmd), false, cmd);
  }
  assert.equal(away('. ./env.sh; make -C /tmp/other test'), true, 'a directory the tool itself is given needs nothing the line said before');
  // what the line stated is no longer enough to call a write scratch — but it still counts against one
  for (const cmd of ['S=../..; f() { :; }; echo x > /tmp/$S/work/shop-api/a.js', 'S=/tmp/x/../..; . ./env.sh; echo x > $S/work/shop-api/a.js', 'TMPDIR=build; . ./env.sh; cmd > $TMPDIR/x', 'cd /tmp/x; . ./env.sh; echo x > ../../work/shop-api/a.js']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(analyzeCommand('S=/tmp/x; function f { $S = "src" }; f; echo x > $S\\a.js', WIN, PS).mutating, true);
  assert.equal(analyzeCommand('cd C:\\Users\\me\\AppData\\Local\\Temp\\x; . .\\env.ps1; echo hi > out.txt', WIN, PS).mutating, true);
});

test('C4 what came before the construct, a path written out, and the round-5 readings stay as they were', () => {
  for (const cmd of ['S=/tmp/x; echo hi > $S/out.txt', 'cd /tmp/x && echo hi > out.txt', 'echo hi > "$TMPDIR/out.txt"', 'T=$(mktemp); cmd > $T', 'S=/tmp/x; echo hi > $S/out.txt; f() { S=src; }; f', 'cd /tmp/x && echo hi > out.txt; . ./env.sh',
    'f() { :; }; echo hi > /tmp/x/out.txt', '. ./env.sh; npm test > /dev/null', 'S=/tmp/x; echo $((1 + 2)) > $S/out.txt', 'S=/tmp/x; x=$(( n + 1 )); echo $x > $S/out.txt', 'S=/tmp/x; for f in a b; do echo $f > $S/$f.log; done',
    'S=/tmp/x; env CI=1 make -C sub > $S/make.log', 'S=/tmp/x; env -u CI npm test > $S/test.log', 'S=/tmp/x; printf "%s\\n" -v > $S/out.txt', 'S=/tmp/x; declare -i n=5; echo $n > $S/out.txt', 'S=/tmp/x; time { npm test > $S/out.log; }',
    'S=/tmp/x; echo "source ./env.sh" > $S/notes.txt', 'S=/tmp/x; git commit -m "let it be" > $S/log', 'S=/tmp/x; arr=(a b); echo ${arr[0]} > $S/out.txt', 'S=/tmp/x; echo "f() { S=src; }" > $S/notes.txt',
    'S=/tmp/x; [[ ( -f a || -f b ) && -d c ]] && echo hi > $S/out.txt', 'S=/tmp/x; grep -n "main()" $(git ls-files) > $S/out.txt', 'S=/tmp/x; test \\( -f a \\) && echo hi > $S/out.txt', 'S=/tmp/x; arr=(); echo hi > $S/out.txt',
    'S=/tmp/x; export -n S; echo hi > $S/out.txt', 'S=/tmp/x; unset T; echo hi > $S/out.txt']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.equal(away('cd packages/api && npm test'), false);
  assert.equal(away('cd /tmp/review/base && npm test'), true);
  assert.equal(away('make -C ../other test'), true);
  assert.equal(away('cd /tmp/review/base && npm test; . ./env.sh'), true, 'the check ran before the construct');
  assert.equal(analyzeCommand('cd C:\\Users\\me\\AppData\\Local\\Temp\\x; Get-ChildItem | select Name > out.txt', WIN, PS).mutating, false, 'in PowerShell select is Select-Object');
  assert.equal(analyzeCommand('cd C:\\Users\\me\\AppData\\Local\\Temp\\x; $sw.Stop(); echo hi > out.txt', WIN, PS).mutating, false, 'in PowerShell name() calls a method');
});

// ── C5: the action word of a cloud CLI ──────────────────────────────────────────────────────────

test('C5 gate: a word is the same word whether or not it was quoted — a cloud delete is told by position', () => {
  for (const cmd of ['gcloud compute instances "delete" x', 'gcloud "compute" "instances" "delete" "x"', 'az group "delete" -n x', 'gcloud compute instances del""ete x', 'bash -c \'gcloud compute instances "delete" x\'', "gcloud compute instances 'delete' x",
    'gcloud compute instances \\delete x', 'az vm "delete" -n x', 'gcloud projects "delete" p', 'gcloud compute instances delete x', 'az group delete -n x', 'gcloud compute instances delete>log x', 'gcloud compute --project p instances "delete" x',
    'gcloud logging write l "delete"', 'gcloud compute instances delete list', 'gcloud compute instances delete "describe"', 'az group delete -n show', 'ssh host \'gcloud compute instances "delete" x\'', 'gcloud compute instances "delete-access-config" x']) {
    assert.equal(gate(cmd), 'infra-destroy', cmd);
  }
  assert.equal(gate('az group "delete" -n x', 'PowerShell'), 'infra-destroy');
  // after a verb that only reads, a word is an argument, quoted or not
  for (const cmd of ['gcloud logging read "delete"', 'gcloud compute instances list --filter=delete', 'gcloud logging read delete', "gcloud logging read 'delete' --limit 5", 'gcloud compute instances describe delete', 'gcloud compute instances list delete',
    'az vm show -g rg -n delete-me', 'az group show delete', 'gcloud config get delete', 'gcloud compute instances list --filter="name~delete"', 'gcloud compute instances "list" delete', 'gcloud compute instances delete --help', 'gcloud compute instances list']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

// ── C6: gradle options ──────────────────────────────────────────────────────────────────────────

test('C6 gradle: only an option known to take a value takes the next word', () => {
  for (const cmd of ['./gradlew --no-problems-report test', './gradlew --show-version test', './gradlew --export-keys test', './gradlew --refresh-keys test', './gradlew --no-continue test', './gradlew clean --no-problems-report test',
    './gradlew --some-flag check', './gradlew test --tests X', './gradlew --info --stacktrace test', './gradlew --console plain test', './gradlew --tests PayTest test', './gradlew dependencies --configuration runtimeClasspath test']) {
    assert.equal(cat(cmd), 'test', cmd);
  }
  assert.equal(cat('./gradlew --no-problems-report build'), 'build');
  assert.equal(cat('./gradlew build -x test'), 'build');
  // the value of an option gradle or one of its own tasks is known to take is still no task
  for (const cmd of ['./gradlew dependencies --configuration testRuntimeClasspath', 'gradle help --task test', './gradlew dependencyInsight --dependency test', './gradlew bootRun --args test', './gradlew --tests PayTest', 'gradle tasks --group build',
    'gradle properties --property testResultsDir', './gradlew --project-cache-dir build tasks', './gradlew --include-build test tasks', './gradlew --init-script test tasks', './gradlew dependencies --exclude-task check', 'gradle wrapper --gradle-version 8.5',
    './gradlew --no-problems-report dependencies', './gradlew --version test']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  for (const [cmd, want] of Object.entries({ 'mvn -q verify': 'test', 'mvn test -Dtest=Foo': 'test', 'mvn --no-transfer-progress verify': 'test', 'mvn --fail-at-end test': 'test', 'mvn -P test dependency:tree': 'other' })) assert.equal(cat(cmd), want, cmd);
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('C1–C6 leave the interfaces as they were', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
  assert.deepEqual(Object.keys(analyzeCommand('cd /tmp/x && npm start & (( n++ )); f() { :; }; npm test', CWD)).sort(), ['category', 'elsewhere', 'line', 'masked', 'mutating', 'outbound', 'segments']);
  const keys = (cmd, opts) => [...new Set(splitCommand(cmd, opts).flatMap((seg) => Object.keys(seg)))].sort();
  const fields = ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words'];
  assert.deepEqual(keys('cd /tmp/x && npm start & (( n++ )); f() { S=src; }; env -C /w sh -c "ls"; (ls); echo hi'), fields);
  assert.deepEqual(keys('$TMP = "src"; echo hi > $env:TEMP\\a.js', PS), fields);
  assert.deepEqual(splitCommand('cd /tmp/x && (ls) & f() { a; }').map((s) => [s.raw, s.sep, s.sub]), [['cd /tmp/x', '&&', false], ['ls', '&', false], ['a', ';', true], ['f() { a; }', '', false]]);
  const v = gateCheck('Bash', { command: 'gcloud compute instances "delete" x' }, {});
  assert.deepEqual([v.id, v.why, v.segment], ['infra-destroy', 'Deletes live infrastructure.', 'gcloud compute instances "delete" x']);
});

test('the round-6 readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'chains that end behind a subshell': 'test -d /tmp/x && cd /tmp/x && (ls); echo hi > out.txt; '.repeat(N / 56),
    'one chain of subshells': `test -d /tmp/x && cd /tmp/x && ${'(ls) && '.repeat(N / 8)}echo hi > out.txt`,
    'lists sent to the background': 'cd /tmp/x && S=/tmp/y && npm start > $S/log & '.repeat(N / 46),
    'assignments, each in a background list of its own': Array.from({ length: N / 22 }, (_, k) => `V${k}=/tmp/d && true & `).join(''),
    'many assignments, then many background lists': `${Array.from({ length: N / 30 }, (_, k) => `V${k}=/tmp/d; `).join('')}${'cd /tmp/x && npm start & '.repeat(N / 50)}`,
    'background lists inside groups inside background lists': `${'{ cd /tmp/x && '.repeat(8)}S=/tmp/y & ${'} & '.repeat(8)}`.repeat(N / 165),
    'one background list of many commands': `${'S=/tmp/x && cd /tmp/x && '.repeat(N / 24)}npm start & echo hi > $S/out.txt`,
    'function definitions': 'f() { S=src; }; f; echo x > $S/a.js; '.repeat(N / 37),
    'a function with a long name': `${'f'.repeat(N)}() { S=src; }`,
    'a long word, then many substitutions': `${'f'.repeat(N / 2)} ${'$(a) '.repeat(N / 10)}`,
    'one word of many substitutions': `f${'()$(a)'.repeat(N / 6)}`,
    'one command with many blocks': `function f ${'{ a; } '.repeat(N / 7)}`,
    'arithmetic commands between assignments': 'S=/tmp/x; (( n++ )); echo x > $S/a.js; '.repeat(N / 39),
    'sourced files between directory changes': 'cd /tmp/x && . ./env.sh && echo hi > out.txt; '.repeat(N / 46),
    'env with many options': `env ${'-u A '.repeat(N / 5)}-C /w npm test`,
    'many words, none of them env': `echo ${'env- '.repeat(N / 5)}`,
    'array assignments': 'S[0]=src; echo x > $S/a.js; '.repeat(N / 28),
  });
  const psShapesAt = (N) => ({
    'PowerShell assignments': '$TMP = "src"; echo hi > $TMP\\a.js; '.repeat(N / 35),
    'PowerShell assignments to the environment': '$env:TEMP = "src"; echo hi > $env:TEMP\\a.js; '.repeat(N / 45),
    'one target with many environment variables': `echo hi > ${'$env:TEMP/'.repeat(N / 10)}a.js`,
    'many targets through the environment': 'echo hi > $env:TEMP/a$env:TMP.js; '.repeat(N / 34),
    'one target with many plain variables': `echo hi > ${'$TMP/'.repeat(N / 5)}a.js`,
  });
  const gateShapesAt = (N) => ({
    'a cloud command with many plain words': `gcloud compute ${'instances '.repeat(N / 10)}list`,
    'a cloud command with many quoted words': `gcloud compute ${'"instances" '.repeat(N / 12)}"delete" x`,
    'gradle with many unknown options': `./gradlew ${'--no-problems-report '.repeat(N / 21)}test`,
    'gradle with many valued options': `./gradlew ${'--tests X '.repeat(N / 10)}test`,
  });
  const N = 200_000;
  const quick = { noiseMs: 100 };   // a shape read in under 100 ms is not measured a second time
  const measure = (at, run) => {
    const shapes = at(N);
    const quarter = at(N / 4);       // the same shapes at a quarter of the size
    for (const [name, command] of Object.entries(shapes)) {
      assert.ok(command.length >= N * 0.95, `${name}: ${command.length}`);
      const took = growth(command, quarter[name], run, quick);
      assert.ok(took.ok, `${name}: ${took.detail}`);
    }
    return shapes;
  };
  const posix = measure(shapesAt, (c) => { analyzeCommand(c, CWD); });
  const windows = measure(psShapesAt, (c) => { analyzeCommand(c, WIN, PS); });
  const gated = measure(gateShapesAt, (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); });
  assert.equal(mut(posix['chains that end behind a subshell']), true);
  assert.equal(mut(posix['one chain of subshells']), false);
  assert.equal(mut(posix['lists sent to the background']), false);
  assert.equal(mut(posix['one background list of many commands']), true);
  assert.equal(mut(posix['function definitions']), true);
  assert.equal(mut(posix['env with many options']), false);
  assert.equal(psMut(windows['one target with many environment variables']), true, 'a target too long to follow is judged as it is written');
  assert.equal(psMut(windows['many targets through the environment']), false);
  assert.equal(psMut(windows['one target with many plain variables']), true);
  assert.equal(gate(gated['a cloud command with many plain words']), null);
  assert.equal(gate(gated['a cloud command with many quoted words']), 'infra-destroy');
  assert.equal(cat(gated['gradle with many unknown options']), 'test');
});
