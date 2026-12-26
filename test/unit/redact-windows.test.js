// Passwords that Windows commands take on their command line, where no name with "password" in it stands before the value:
// the value goes, the command around it stays, and what only talks about such a command stays as written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { redact, redactDeep, MASK } from '../../src/core/redact.js';

/** Each row is a text with ▮ where the secret goes. Read with one made-up password after another. */
const SECRETS = ['S3cr3t!x9', 'hunter2hunter2', 'Cyk4^g3Bq', 'p@ss%w0rd#1', '비번1234!'];
const masksAt = (rows, secrets = SECRETS) => {
  for (const row of rows) {
    const want = row.replaceAll('▮', MASK);
    for (const secret of secrets) {
      assert.equal(redact(row.replaceAll('▮', secret)), want, row);
      assert.equal(redact(want), want, `${row}: masking twice changes nothing`);
    }
  }
};
const keeps = (texts) => { for (const text of texts) assert.equal(redact(text), text, text); };

test('setx NAME value: masked when the name is a credential\'s, by the judgement NAME=value gets', () => {
  masksAt([
    'setx DB_PASSWORD ▮', 'SETX.exe API_KEY ▮ /M', 'setx /M MYSQL_PWD ▮', 'setx "GITHUB_TOKEN" "▮" /m', "setx NPM_TOKEN '▮'",
    'setx /s srv01 /u corp\\bob CLIENT_SECRET ▮', 'setx /s srv01 /u corp\\bob /p %PW% /m CLIENT_SECRET ▮', '"C:\\Windows\\System32\\setx.exe" DB_PASSWORD ▮', 'cd app && setx DB_PASSWORD ▮',
    'C:\\> setx DB_PASSWORD ▮\r\n\r\nSUCCESS: Specified value was saved.', 'setx DB_PASSWORD ^\r\n  ▮', '{"command":"setx DB_PASSWORD \\"▮\\""}',
    'Run `setx DB_PASSWORD ▮` once.', 'setx SSH_PASSWORD "▮"',
  ]);
  assert.equal(redact('setx DB_PASSWORD "two words 1"'), `setx DB_PASSWORD "${MASK}"`);
  // Name by name and value by value, setx reads as an assignment does.
  for (const name of ['DB_PASSWORD', 'my-secret', 'TOKEN', 'max_tokens', 'MAX_TOKENS', 'PATH', 'NODE_ENV', 'PASS', 'SecretaryName']) {
    for (const value of ['S3cr3t!x9', '123456', 'abc12', 'true', 'undefined', '%DB%', '$DB', '${DB:-x}', '<your password>', 'xxxxxxxx', 'S3cr3t!x9,', '"S3cr3t!x9"', '"abc12"', '"%DB%"', '" S3cr3t!x9"', 'C:\\keys\\a.txt']) {
      assert.equal(redact(`setx ${name} ${value}`), `setx ${redact(`${name}=${value}`).replace('=', ' ')}`, `${name} ${value}`);
    }
  }
  keeps([
    'setx PATH "%PATH%;C:\\tools\\bin"', 'setx JAVA_HOME "C:\\Program Files\\Java\\jdk-21" /M', 'setx CENTAUR_HOME D:\\centaur-state', 'setx DB_PASSWORD', 'setx DB_PASSWORD ""',
    'setx DB_PASSWORD /k HKLM\\Soft', 'Use setx to set the password permanently.', 'setx API_TOKEN values are kept in the registry', 'resetx DB_PASSWORD S3cr3t!x9', 'setx은 새 터미널부터 적용된다. DB_PASSWORD 같은 비밀은 넣지 않는다.',
    'exec("setx DB_PASSWORD " + password + " /m")',         // the command put together in code: that quote closes a string
  ]);
});

test('SetEnvironmentVariable("NAME", "value"): the same judgement, for a value written in quotes', () => {
  masksAt([
    '[Environment]::SetEnvironmentVariable("DB_PASSWORD","▮")', '[Environment]::SetEnvironmentVariable("DB_PASSWORD", "▮", "User")',
    "[System.Environment]::SetEnvironmentVariable('API_KEY', '▮', [System.EnvironmentVariableTarget]::Machine)", 'Environment.SetEnvironmentVariable("CLIENT_SECRET", "▮");',
    '{"command":"powershell -Command \\"[Environment]::SetEnvironmentVariable(\'DB_PASSWORD\',\'▮\')\\""}', '"[Environment]::SetEnvironmentVariable(\\"DB_PASSWORD\\",\\"▮\\",\\"User\\")"',
    '[Environment]::SetEnvironmentVariable(\n  "DB_PASSWORD",\n  "▮",\n  "User")',
  ]);
  keeps([
    '[Environment]::SetEnvironmentVariable("PATH", "C:\\tools;" + $old, "User")', '[Environment]::SetEnvironmentVariable("MAX_TOKENS","120000")', '[Environment]::SetEnvironmentVariable("DB_PASSWORD", $null, "User")',
    '[Environment]::SetEnvironmentVariable("DB_PASSWORD", $password, "User")', 'Environment.SetEnvironmentVariable("DB_PASSWORD", config.Read(name));', '[Environment]::SetEnvironmentVariable("DB_PASSWORD","<your password>","User")',
    '[Environment]::SetEnvironmentVariable("DB_PASSWORD","")', '[Environment]::GetEnvironmentVariable("DB_PASSWORD","User-scope")', 'SetEnvironmentVariable(name, value) sets it for the user',
  ]);
});

test('ConvertTo-SecureString: the plain text it is given, wherever -AsPlainText stands', () => {
  masksAt([
    'ConvertTo-SecureString "▮" -AsPlainText -Force', "ConvertTo-SecureString '▮' -AsPlainText", 'ConvertTo-SecureString -String "▮" -AsPlainText -Force', 'convertto-securestring "▮" -Force -asplaintext',
    'ConvertTo-SecureString -AsPlainText "▮" -Force', "ConvertTo-SecureString -AsPlainText -Force -String '▮'", 'ConvertTo-SecureString ▮ -AsPlainText -Force', 'ConvertTo-SecureString -String:"▮" -AsPlainText',
    'ConvertTo-SecureString -AsPlainText:$true "▮"', 'ConvertTo-SecureString -Force:$true -AsPlainText:$True -String "▮"', 'ConvertTo-SecureString "▮" -Force:$true -AsPlainText:$true', 'pwsh -c "ConvertTo-SecureString -AsPlainText:\\$true \'▮\'"',
    'ConvertTo-SecureString `\r\n  -String "▮" `\r\n  -AsPlainText -Force', '{"command":"$s = ConvertTo-SecureString \\"▮\\" -AsPlainText -Force"}', '$cred = [pscredential]::new("bob", (ConvertTo-SecureString "▮" -AsPlainText -Force))',
  ]);
  // The name before it takes the cmdlet's own name for its value; the password goes as well.
  for (const secret of SECRETS) {
    const shown = redact(`New-LocalUser bob -Password (ConvertTo-SecureString '${secret}' -AsPlainText -Force)`);
    assert.equal(shown, `New-LocalUser bob -Password ${MASK} '${MASK}' -AsPlainText -Force)`);
    assert.equal(redact(`$password = ConvertTo-SecureString "${secret}" -AsPlainText -Force`).includes(secret), false);
  }
  assert.equal(redact("ConvertTo-SecureString 'it''s 1 secret' -AsPlainText"), `ConvertTo-SecureString '${MASK}' -AsPlainText`, 'a quote doubled inside the string does not end it');
  assert.equal(redact('ConvertTo-SecureString "abc" -AsPlainText'), `ConvertTo-SecureString "${MASK}" -AsPlainText`, 'however short');
  keeps([
    'ConvertTo-SecureString $pw -AsPlainText -Force', 'ConvertTo-SecureString "$pw" -AsPlainText -Force', 'ConvertTo-SecureString -AsPlainText -Force -String $env:DB_PW', 'ConvertTo-SecureString (Get-Content pw.txt) -AsPlainText -Force', 'ConvertTo-SecureString [string]$pw -AsPlainText -Force',
    'ConvertTo-SecureString "01000000d08c9ddf0115d1118c7a00c04fc297eb" -Key $key', 'Get-Content pw.txt | ConvertTo-SecureString', 'ConvertTo-SecureString -AsPlainText:$false "01000000d08c9ddf0115d1118c7a00c04fc297eb"', 'ConvertTo-SecureString "" -AsPlainText', 'ConvertTo-SecureString -AsPlainText is needed before PowerShell 7',
    'the ConvertTo-SecureString cmdlet with -AsPlainText takes a string', 'ConvertTo-SecureString -AsPlainText 옵션은 평문을 받는다', 'Use `ConvertTo-SecureString -AsPlainText`.',
  ]);
});

test('sqlcmd and osql: the value of -P, attached or not, among their own options; -p is not it', () => {
  masksAt([
    'sqlcmd -S db -U sa -P ▮', 'sqlcmd -S db -U sa -P ▮ -Q "SELECT 1"', 'osql -S . -U sa -P ▮ -i setup.sql', 'SQLCMD.EXE -S tcp:db,1433 -U sa -P▮ -C', 'sqlcmd -P "▮" -S db', "sqlcmd -S db -P '▮'",
    'sqlcmd -S db -Q "SELECT 1; SELECT \'x\' | 2" -U sa -P ▮', 'sqlcmd -S db -p 1 -h -1 -W -s , -v a=1 b="x y" -U sa -P ▮', '& "C:\\Program Files\\Tools\\sqlcmd.exe" -S db -P ▮', 'sqlcmd /S db /U sa /P ▮ /i C:\\Path\\a.sql',
    'docker exec db /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P ▮ -C -Q "SELECT 1"', 'sqlcmd -S db \\\n  -U sa \\\n  -P ▮ \\\n  -b', '{"command":"sqlcmd -S db -U sa -P \\"▮\\" -Q \\"SELECT 1\\""}', '`sqlcmd -S db -P ▮`로 붙는다.',
    'sqlcmd -S db -Q \'SELECT 1\' -U sa -P ▮', 'powershell -c "sqlcmd -S db -P "▮""', 'sqlcmd -S db -U sa -P ▮;dir', 'sqlcmd -S db -U sa -P ▮&dir', 'sqlcmd -S db -U sa -P ▮|more', 'sqlcmd -S db -U sa -P ▮>nul',
    'sqlcmd -S db -U sa -P ▮; echo done', 'sqlcmd -S db -U sa -P ▮ && sqlcmd -S db2 -U sa -P ▮', 'sqlcmd -S db -U sa -P ▮ > out.txt',
  ]);
  masksAt(['sqlcmd -S db -U sa -P ▮', 'sqlcmd -S db -U sa -P ▮ -Q "SELECT 1"'], ['!@#$%*-+']);          // signs alone, too many for a sentence's
  masksAt(['sqlcmd -S db -P "▮" -Q x', "sqlcmd -S db -P '▮'"], ['-S3cret1', '비밀번호입니다', 'value']);      // in quotes nothing is another option or a word
  keeps([
    'sqlcmd -S db -E -Q "SELECT 1"', 'sqlcmd -S db -U sa -P $SA_PASSWORD -Q "SELECT 1"', 'sqlcmd -S db -U sa -P "%SA_PW%"', 'sqlcmd -S db -U sa -P <password>', 'sqlcmd -S db -U sa -P', 'sqlcmd -S db -P ""', 'sqlcmd -S db -p 1',
    'sqlcmd -S db -E -i /Path/to/schema.sql', 'sqlcmd -S db -E -o C:\\Projects\\out.txt', 'sqlcmd -S db -E; pscp -P 2222 a b:', 'ssh -P 8080', 'sqlcmd [-S server] [-U login] [-P password]', 'sqlcmd takes -S, -U and -P options', 'sqlcmd still takes -P today', 'sqlcmd -S db -U sa -P -Q "SELECT 1"', 'sqlcmd -S db -P 비밀번호자리에는 값을 쓴다',
    'sqlcmd -S db -P is deprecated in favour of an environment variable', 'the sqlcmd -P option', 'sqlcmd and osql -P: their -p is another option', 'sqlcmd -S db -P → asks for it', 'sqlcmd -S -U -P 값을 차례로 준다', 'sqlcmd의 -P는 비밀번호를 받는다', 'sqlcmd -S db -P로 준다', 'mysqlcmd -S db -P S3cr3t!x9',
  ]);
});

test('cmdkey: the value of /pass:', () => {
  masksAt(['{"command":"cmdkey /add:srv /user:bob \\"/pass:▮\\""}', 
    'cmdkey /add:srv /user:bob /pass:▮', 'cmdkey.exe /generic:TERMSRV/srv /user:"corp\\bob" /pass:"▮"', 'cmdkey /add:srv /user:bob "/pass:▮"', 'CMDKEY /generic:"my app" /user:bob /PASS:▮ && dir', 'cmdkey /add:srv ^\r\n /user:bob ^\r\n /pass:▮',
    '{"command":"cmdkey /add:srv /user:bob /pass:\\"▮\\""}', 'cmdkey /generic:srv /v /smartcard /user:bob /pass:▮',
  ]);
  assert.equal(redact('cmdkey /add:srv /user:bob /pass:"two words 1"'), `cmdkey /add:srv /user:bob /pass:"${MASK}"`);
  assert.equal(redact('cmdkey /add:srv /user:bob "/pass:two words 1"'), `cmdkey /add:srv /user:bob "/pass:${MASK}"`);
  keeps(['cmdkey /list', 'cmdkey /add:srv /user:bob', 'cmdkey /add:srv /user:bob /pass', 'cmdkey /add:srv /user:bob /pass:', 'cmdkey /add:srv /user:bob /pass:%PW%', 'cmdkey /add:srv /user:bob /pass:<password>', 'cmdkey /add:srv /user:bob "/pass:%PW%"', 'cmdkey /add:srv /user:bob "/pass:"', 'cmdkey /delete:srv', 'xcmdkey /pass:S3cr3t!x9', 'npm run lint /pass:S3cr3t!x9']);
});

test('Windows commands: a switch written with two slashes, as Git Bash needs it, or with a dash is the same switch', () => {
  masksAt([
    'cmdkey //add:srv //user:bob //pass:▮', 'cmdkey "//add:srv" "//user:bob" "//pass:▮"', "cmdkey //add:srv '//pass:▮' //user:bob", 'cmdkey -add:srv -user:bob -pass:▮', 'cmdkey "-add:srv" "-pass:▮"', 'cmdkey.exe //generic:srv //user:bob //pass:"▮" && dir', 'cmdkey -generic:srv -PASS:"▮"',
    '{"command":"cmdkey //add:srv \\"//pass:▮\\""}', '{"command":"cmdkey -add:srv -pass:\\"▮\\""}',
    'setx //M DB_PASSWORD ▮', 'setx -m DB_PASSWORD ▮', 'setx //m DB_PASSWORD "▮"', 'setx //s srv01 //u corp\\bob //p %PW% //m CLIENT_SECRET ▮', 'setx -s srv01 -u corp\\bob -p %PW% -M CLIENT_SECRET ▮', 'setx DB_PASSWORD ▮ //M', 'setx DB_PASSWORD ▮ -m',
    'sqlcmd //S db //U sa //P ▮', 'sqlcmd //S db //P "▮" //Q x', 'osql //P ▮', 'sqlcmd -S db //P ▮ -C',
    'net user bob ▮ //add', 'net user //add bob ▮', 'net user bob //add ▮ //domain',
    'osql //P ▮ -S db /P ▮', 'sqlcmd -P ▮ //P ▮', 'cmdkey -pass:▮ /pass:▮', 'cmdkey "//pass:▮" "/pass:▮"', 'cmdkey /pass:▮ //pass:▮',      // each is looked for by itself
  ]);
  keeps([
    'cmdkey //list', 'cmdkey //add:srv //pass:', 'cmdkey //add:srv //pass:%PW%', 'cmdkey "//pass:%PW%"', 'cmdkey -pass:<password>', 'the "cmdkey //pass:" switch', "'cmdkey -pass:' takes the password", 'cmdkey ///pass:S3cr3t!x9', 'cmdkey --pass:S3cr3t!x9',
    'setx //M PATH "C:\\tools\\bin"', 'setx -m JAVA_HOME D:\\jdk-21', 'setx //M DB_PASSWORD %PW%', 'setx -m DB_PASSWORD', 'sqlcmd //S db //E //i //Path/to/schema1.sql', 'sqlcmd //S db //P %PW%', 'sqlcmd //S db //P',
  ]);
});

test('net user NAME value: the password of an account that is made or changed, and nothing where none is given', () => {
  masksAt([
    'net user bob ▮ /add', 'net user bob ▮', 'net.exe user "Bob Lee" "▮" /add /fullname:"Bob Lee"', 'NET USER bob ▮ /ADD /DOMAIN', 'net user /add bob ▮', 'net user /domain bob ▮ /times:M-F,8am-5pm', 'net user /add /domain /active:yes bob ▮', 'net ^\r\n user bob ▮ /add', 'net user /? net user bob ▮ /add', 'net user bob ▮ /add && net localgroup administrators bob /add',
    'net user bob ▮ > nul', 'net `\r\n user bob ▮ /add', '"C:\\Windows\\System32\\net.exe" user bob ▮ /add', 'Run `net user bob ▮ /add` as an administrator.', 'net user bob ▮ 로 바꾼다', '{"command":"net user bob \\"▮\\" /add"}', 'cmd /c "net user bob ▮ /add"',
    'net user bob /add ▮', 'net user bob /active:yes ▮', 'net user "Bob Lee" /add /fullname:"Bob Lee" /times:M-F,8am-5pm "▮"', 'net user bob /add ▮ /domain', 'net user /domain bob /add ▮', 'net user bob ^\r\n /add ^\r\n ▮', 'cmd /c "net user bob /add ▮"',
  ]);
  masksAt(['net user bob ▮ /add', 'net user bob "▮" /add', 'net user bob ▮ /add /active:yes', 'net user bob /add ▮ /domain'], ['hunter', '1234', 'Ab1!', 'a']);
  masksAt(['net user bob "▮"', 'net user bob ▮'], ['12345678', 'summer2026']);
  keeps([
    'net user bob /delete and then go on', 'net user bob /delete 뒤에는 남지 않는다', 'net user bob /delete && net user', 'net user bob /delete; dir', 'net user bob /delete | more', 'net user bob /delete\nhostname srv-web01', 'cmd /c "net user bob /delete" && ssh srv-web01 dir', '{"command":"net user bob /delete","by":"kim lee1234 x"}', 'Run "net user bob /delete" then "ssh srv-web01"',
    'net user bob /add *', 'net user bob /add * /domain', 'net user bob /add %PW%', 'net user bob /add <password>', 'net user bob /add > out2026.txt', 'net user bob /add makes the account, and /delete removes it',
    'net user', 'net user bob', 'net user bob /delete', 'net user bob /active:no', 'net user bob /times:M-F,8am-5pm', 'net user bob /add /expires:12/31/2026', 'net user bob *', 'net user bob * /add', 'net user bob /random /add', 'net user /domain', 'net user /domain bob', 'net user /domain bob2026x', 'net user > users2026.txt', 'net user bob ""',
    'net user %USERNAME% %PW% /add', 'net user bob <password> /add', 'net user bob $pw /add', 'net user > users.txt', 'net user bob > bob.txt', 'net user bob 2>nul', 'net user bob | findstr Active', 'net user bob && echo there', 'net localgroup administrators bob /add', 'net use \\\\srv\\share',
    'The net user command lists the accounts.', 'Net user growth was strong this quarter.', 'net user additions slowed', 'Net user additions: 1,200,000', 'net user additions 1,200,000', 'net user adds 12.5%', 'net user adds year-over-year', 'run net user with the /add option', 'use net user to add a user',
    'the ASP.NET user guide 2026-12', 'dotnet user-secrets set Name 12345678', 'NET USER\n[username [password | *] [options]] [/DOMAIN]', 'net user [<username> {<password> | *} [<options>]] [/domain]', 'net user [UserName {Password | *} [Options]]', 'the .net user manual2026x /add', 'the ASP.NET user guide v2026x',
    'net user docs: https://learn.example/cc771865(v=ws.11)', 'net user 명령으로 사용자를 추가한다', 'net user 명령은 위험하다', 'net user bob은 그 계정을 보여 준다', '`net user`는 계정을, `net user bob`은 한 계정을 보여 준다.', 'net user bob — the account', 'telnet user bob S3cr3t!x9',
  ]);
});

test('net user in a sentence: a file, a host or a product with a digit in its name stays; the same word after an account is a password', () => {
  keeps([
    'net user 목록을 accounts_2026.csv로 저장했습니다.', 'net user 명령이 Windows11에서 실패했다', 'net user 대신 New-LocalUser2를 쓴다', 'use net user in setup_accounts.ps1 to add accounts', 'I will run net user on srv-web01 to check',
    'net user 결과는 users_2026.txt', 'net user bob users01.txt를 연다', 'net user 확인: srv-db01에서는 bob이 없다', 'net user 대신 New-LocalUser2 명령을 쓴다', 'net user 추가는 scripts\\add-user2.ps1이 한다.', 'NET USER ON SERVER01 FAILS', 'net user 실행은 srv-web01에서', 'net user on srv-web01, then on srv-web02',
    'net user 결과는 users_2026.ts', 'The net user on users2.mjs', 'net user bob users2.toml를 연다', 'net user bob accounts_v2.TSX', 'net user bob conf/prod2.env', 'net user bob Users2.cs', 'net user 결과는 users_2026.tsv', 'net user 결과는 보고서_2026.xlsx에 있다',
  ]);
  const names = ['Summer2026', 'srv-web01', 'New-LocalUser2', 'v1.2.3_a'];
  masksAt([
    'net user bob ▮', 'net user bob ▮.', 'net user bob ▮ /add', 'net user bob ▮ to reset it', 'net user bob ▮ 로 바꾼다', 'net user 홍길동 ▮ 로 바꾼다', 'net user on ▮', 'net user on ▮ /add', 'net user 명령이 ▮', 'net user 명령이 ▮ /add', 'net user on ▮\nthen',
  ], names);
  // The word before it is an account's although it ends like a word of a sentence; the value holds a file's name or "_".
  masksAt(['net user admin ▮ to reset it', 'net user jason ▮ to reset it', 'net user martin ▮ for the test'], names);
  masksAt(['net user bob ▮', 'net user bob ▮ to reset it'], ['Qw.py!23x', 'a.sh1!x', 'my_password']);
  masksAt(['net user on ▮ to check', 'net user 명령이 ▮ 뒤에'], ['S3cr3t!x9', 'p@ss%w0rd#1', '비번1234!']);
  masksAt(['net user bob ▮ 바꾼다', 'net user bob ▮ /add', 'net user 명령이 ▮ /add'], ['Summer2026으로', 'hunter2를']);
  masksAt(['net user bob ▮ /add', 'net user bob ▮ /add /domain'], ['users01.txt', 'a1.csv로', 'users01.ts', 'prod2.env']);
});

test('net user in a sentence: a number with separators stays with a Korean counter or particle after it too', () => {
  keeps(['net user 수가 1,200명에서 1,350명으로 늘었다', 'net user 비율은 12.5%에서', 'net user 점검은 2026-12-26에', 'net user 확인은 10:30부터 한다', 'net user 수가 1,200명']);
  // Digits alone may be a password whatever is glued to them, and so may a number a sign or a letter stands in; an option says it is one.
  masksAt(['net user bob ▮', 'net user bob ▮ 바꾼다'], ['12345678로', '1,200!명', '1,200a명', '1,200명1']);
  masksAt(['net user bob ▮ /add'], ['1,200명', '1,200']);
});

test('PsExec: the value of -p among its own options, not one of the program it runs', () => {
  masksAt([
    'PsExec -u bob -p ▮', 'psexec \\\\srv -u corp\\bob -p ▮ cmd', 'PsExec64.exe -accepteula -nobanner \\\\srv1,srv2 -u bob -p "▮" -h cmd /c dir', 'psexec @hosts.txt -i 2 -d -s -w C:\\t -n 30 -u bob -p ▮ notepad', 'psexec /accepteula /u bob /p ▮ cmd',
    '"C:\\Sysinternals\\PsExec.exe" \\\\srv -u bob -p ▮ ipconfig /all', '{"command":"psexec \\\\\\\\srv -u bob -p \\"▮\\" cmd"}', 'psexec \\\\srv -u bob -p ▮ cmd /c ssh -p 2222 host',
    'psexec "\\\\srv" -u bob -p ▮ cmd', "psexec '\\\\srv' -u bob -p ▮ cmd", 'psexec "\\\\$server" -u bob -p ▮ cmd', 'psexec "@hosts.txt" -u bob -p ▮ cmd', '{"command":"psexec \\"\\\\\\\\srv\\" -u bob -p ▮ cmd"}', '& "C:\\Tools\\PsExec.exe" "\\\\$computer" -u $user -p "▮" -h cmd /c dir',
  ]);
  masksAt(['psexec \\\\srv -u bob -p ▮ cmd'], ['hunter', 'a']);
  keeps(['psexec \\\\srv cmd', 'psexec "\\\\srv" cmd /c ssh -p 2222 host', 'psexec "\\\\srv" -u bob -p "%PW%" cmd', 'psexec "a.exe" -p 8080', 'psexec -u bob -p -h cmd', 'psexec -s cmd /c ssh -p 2222 host', 'psexec \\\\srv -s cmd /c mkdir -p logs', 'psexec \\\\srv docker run -p 8080:80 web', 'psexec \\\\srv -u bob cmd', 'psexec \\\\srv -u bob -p %PW% cmd', 'psexec -u user [-p psswd]', 'the psexec -p option', 'psexec 뒤에 -p 값을 준다', 'psexec -u bob -p 뒤에 비밀번호를 쓴다']);
});

test('az login: the value of -p and --password among its options', () => {
  masksAt([
    'az login --service-principal -u app -p ▮', 'az login --service-principal -u app -p ▮ --tenant contoso.onmicrosoft.com', 'az login -u app -p "▮"', "az.cmd login -u app -p '▮' -o none", 'az login --service-principal \\\n  -u app \\\n  -p ▮ \\\n  --tenant t',
    'az login --service-principal --username app --password ▮ --tenant t', 'az login --service-principal -u app --password=▮', 'az login `\r\n  -u app `\r\n  -p ▮', '{"command":"az login -u app -p \\"▮\\""}', 'az login -u app -p ▮ && az account show',
    'az login --only-show-errors --allow-no-subscriptions --service-principal -u app --tenant t -p ▮ -o none', 'az ^\r\n  login -u app -p ▮', 'az `\r\n  login -u app -p ▮', 'az \\\n  login -u app -p ▮', 'az login --debug --verbose --only-show-errors --allow-no-subscriptions --service-principal --output none -u app --tenant t -p ▮',
  ]);
  masksAt(['az login -u app --password ▮', 'az login -u app --password "▮"', 'az login -u app --password=▮', 'az login -u app -p ▮'], ['abc', 'x1']);
  keeps([
    'az login', 'az login --use-device-code', 'az login --identity', 'az login && docker run -p 8080:80 web', 'az login; ssh -p 2222 host', 'az login --service-principal -u app -p $AZ_PASS --tenant t', 'az login -u app -p <client-secret>', 'az login -u app -p',
    'the az login -p flag is insecure', 'az login -p is deprecated for certificates', 'az login 뒤에 -p 값을 준다', 'az login still takes -p today', 'az login -p로 넘긴다', 'az login -p 값을 넘긴다', 'az group list -p 8080', 'quaz login -p S3cr3t!x9', 'az account set -s 3f9a07c4-e1b8-4d26-83f9-a07c4e1b85d2',
  ]);
});

test('ConvertTo-SecureString and net user: a password that ends in the punctuation of a sentence is told by the switch after it', () => {
  const secrets = ['Summer2026.', 'Summer2026,', 'Summer2026;', 'correcthorse)', 'correcthorse].', 'hunter}', 'S3cr3t!x9.', 'S3cr3t!x9)),'];
  masksAt(['ConvertTo-SecureString ▮ -AsPlainText -Force', 'ConvertTo-SecureString -String ▮ -Force -AsPlainText', 'net user bob ▮ /add', 'net user bob ▮ /add /domain', 'net.exe user bob ▮ //add && dir', 'net user bob /domain ▮ /add'], secrets);
  // With no switch after it the punctuation is the sentence's, as after any other value; and words after the option are a sentence's too.
  masksAt(['net user bob ▮.', '(net user bob ▮), then', 'net user bob ▮; dir /b', 'ConvertTo-SecureString -AsPlainText ▮. Then']);
  keeps(['net user growth slowed, /domain users aside', '(net user bob correcthorse) and /add', 'net user bob correcthorse. /add makes it', 'ConvertTo-SecureString Summer2026. Then -AsPlainText', 'ConvertTo-SecureString $pw; -AsPlainText']);
});

test('Windows commands: $env:NAME, a variable as PowerShell writes it, stands in for a password as $NAME does', () => {
  const commands = ['setx DB_PASSWORD ▮', 'sqlcmd -S db -U sa -P ▮ -Q x', 'osql -P▮', 'cmdkey /add:srv /user:bob /pass:▮', 'cmdkey "/pass:▮"', 'net user bob ▮ /add', 'psexec \\\\srv -u bob -p ▮ cmd', 'az login -u app -p ▮ --tenant t'];
  for (const command of commands) {
    keeps(['$env:DB_PW1', '$Env:SA_PASSWORD', '${env:DB_PW1}'].map((name) => command.replace('▮', name)));
    if (!command.includes('"')) keeps([command.replace('▮', '"$env:DB_PW1"')]);
    // A value that only begins like one is a value.
    assert.equal(redact(command.replace('▮', '$env:S3cr3t!x9')), command.replace('▮', MASK));
  }
  keeps(['ConvertTo-SecureString $env:DB_PW1 -AsPlainText -Force', 'ConvertTo-SecureString "$env:DB_PW1" -AsPlainText -Force', '[Environment]::SetEnvironmentVariable("DB_PASSWORD","$env:DB_PW1","User")']);
});

test('Windows commands: a value ends where it does for the shells, and nothing of a longer secret is left (D27)', () => {
  const ghp = ['gh', 'p_', 'Qx7Jk2Vw9Zp4Bq8Lm3Rt6Yn5Hd1Gf0ScQx7J'].join('');
  for (const command of ['setx DB_PASSWORD ', 'sqlcmd -S db -P ', 'net user bob ', 'psexec -u bob -p ', 'az login -u app -p ', 'cmdkey /add:srv /user:bob /pass:']) {
    assert.equal(redact(`${command}ab_${ghp}_cd1`), `${command}${MASK}`, command);
    assert.equal(redact(`${command}"ab ${ghp} cd"`), `${command}"${MASK}"`, command);
    assert.equal(redact(`(${command}S3cr3t!x9).`), `(${command}${MASK}).`, command);
    assert.equal(redact(`${command}pa^&ss^|w0rd1`), `${command}${MASK}`, `${command}: a character cmd escapes with ^ belongs to the value`);
  }
  // What the other rules mask in the same command is still masked.
  assert.equal(redact('setx DB_SECRET password="two words 1" /m'), `setx DB_SECRET ${MASK}"${MASK}" /m`);
  assert.deepEqual(redactDeep({ 'net user bob S3cr3t!x9 /add': ['sqlcmd -S db -P S3cr3t!x9'] }), { [`net user bob ${MASK} /add`]: [`sqlcmd -S db -P ${MASK}`] });
});

test('Windows commands: an apostrophe inside an unquoted value belongs to it, and one that closes a string around the command does not', () => {
  const inner = ["O'Brien2026!", "It'sS3cret!", "S3cr3t'x9!", "it''s1secret", "S3cr3t').x9", "a'b'c'd1!"];
  masksAt([
    'net user bob ▮ /add', 'net user bob ▮', 'cmdkey /add:srv /user:bob /pass:▮', 'sqlcmd -S db -U sa -P ▮ -Q "x"', 'osql -S . -U sa -P▮', 'psexec64 \\\\srv -accepteula -u bob -p ▮ cmd', 'az login --service-principal -u id -p ▮ --tenant t', 'az login -u app --password ▮',
    'setx DB_PASSWORD ▮', 'setx API_KEY ▮ /M', "cmd /c 'net user bob ▮ /add'", 'sqlcmd -S db -U sa -P ▮;dir',
  ], inner);
  masksAt([
    "cmd /c 'net user bob ▮'", "cmd /c 'net user bob ▮' && dir", "ssh win 'sqlcmd -S db -P ▮' > out.txt", "run('sqlcmd -S db -P ▮');", "['sqlcmd -S db -P ▮','dir']", "{'a':'psexec -u bob -p ▮'}", "It was 'az login -u app -p ▮'.", "('setx DB_PASSWORD ▮')", "'setx DB_PASSWORD ▮', then",
    "powershell -c '& sqlcmd -S db -P ▮'", "\"cmd /c 'cmdkey /add:srv /pass:▮'\"", '{"command":"sh -c \\"cmd /c \'net user bob ▮\'\\""}',
  ], [...SECRETS, ...inner]);
});

test('Windows commands: a quote doubled in a string, or written after a backtick in double quotes, does not end it', () => {
  for (const [command, end] of [['setx DB_PASSWORD ', ' /m'], ['[Environment]::SetEnvironmentVariable("DB_PASSWORD",', ',"User")'], ['ConvertTo-SecureString -AsPlainText ', ' -Force'], ['sqlcmd -S db -P ', ' -Q "SELECT 1"'], ['cmdkey /add:srv /pass:', ' /user:bob'], ['net user bob ', ' /add'], ['psexec -u bob -p ', ' cmd'], ['az login -u app -p ', ' --tenant t']]) {
    for (const string of ['"S3cr3t""x9!"', '"S3cr3t`"x9!"', '"it`"s ""1"" secret`""', "'S3cr3t''x9!'", "'''S3cr3t x9'"]) {
      const quote = string[0];
      assert.equal(redact(`${command}${string}${end}`), `${command}${quote}${MASK}${quote}${end}`, `${command}${string}`);
      const inJson = (text) => JSON.stringify({ command: text });
      assert.equal(redact(inJson(`${command}${string}${end}`)), inJson(`${command}${quote}${MASK}${quote}${end}`), `${command}${string}, inside JSON`);
    }
    // In single quotes a backtick is a character like another; and where no quote follows, the one after it closes the string.
    assert.equal(redact(`${command}'S3cr3t!x9\`'${end} 'x'`), `${command}'${MASK}'${end} 'x'`, command);
    assert.equal(redact(`${command}"S3cr3t!x9\`"`), `${command}"${MASK}"`, command);
  }
  // bash joins the pieces of a word: '\'' and '"'"' are how a string in single quotes holds an apostrophe.
  for (const [command, end] of [['setx DB_PASSWORD ', ' //m'], ['ConvertTo-SecureString ', ' -AsPlainText'], ['sqlcmd -S db -P ', ' -Q "SELECT 1"'], ['sqlcmd -S db -P', ''], ['cmdkey //add:srv //pass:', ' //user:bob'], ['net user bob ', ' //add'], ['psexec -u bob -p ', ' cmd'], ['az login -u app -p ', ' --tenant t']]) {
    for (const string of ["'O'\\''Brien2026!'", `'O'"'"'Brien2026!'`, "''\\''Brien2026!'", "'it'\\''s 1 '\\''secret'\\'''"]) {
      const inJson = (text) => JSON.stringify({ command: text });
      const [given, want] = [`${command}${string}${end}`, `${command}'${MASK}'${end}`];
      assert.equal(redact(given), want, given);
      assert.equal(redact(inJson(given)), inJson(want), `${given}, inside JSON`);
      assert.equal(redact(inJson(inJson(given))), inJson(inJson(want)), `${given}, twice inside JSON`);
    }
  }
  assert.equal(redact("cmdkey //add:srv '//pass:O'\\''Brien2026!' //user:bob"), `cmdkey //add:srv '//pass:${MASK}' //user:bob`);
  assert.equal(redact("sqlcmd -S db -P 'S3cr3t!x9'\\''\nnext 'line'"), `sqlcmd -S db -P '${MASK}'\\''\nnext 'line'`, 'not when nothing closes the string after it');
  assert.equal(redact('ConvertTo-SecureString "S3cr3t`"x9!" -AsPlainText'), `ConvertTo-SecureString "${MASK}" -AsPlainText`);
  assert.equal(redact('cmdkey /add:srv "/pass:S3cr3t""x9!" /user:bob'), `cmdkey /add:srv "/pass:${MASK}" /user:bob`);
  assert.equal(redact('powershell -c "sqlcmd -S db -P "S3cr3t!x9""\nnext "line"'), `powershell -c "sqlcmd -S db -P "${MASK}""\nnext "line"`, 'not when no quote of the same line closes the string after it');
  keeps(['setx DB_PASSWORD "a""b"', '[Environment]::SetEnvironmentVariable("DB_PASSWORD","%PW%")']);
});

test('Windows commands: a quote glued to the flag that closes a mention of the command opens no value', () => {
  keeps([
    'git commit -m "Stop using sqlcmd -P" && git push --force origin main', 'grep -rn "az login -p" .github && rm -rf dist', 'const usage = "sqlcmd -S db -U sa -P"; run(usage);', '"sqlcmd -P" 대신 SQLCMDPASSWORD를 쓴다.', '{"usage":"cmdkey /add:srv /pass:","next":"run it"}',
    "git commit -m 'Stop using sqlcmd -P' && git push --force origin main", "grep -rn 'az login -p' .github && rm -rf dist", "const usage = ['osql -P', 'cmdkey /pass:'].join(' or ');", "{'az login --password=': 'the flag', 'sqlcmd -P': 1}",
  ]);
  // Whatever follows the closing quote: a blank, an operator, closing punctuation, the string around it, the end of the line.
  for (const command of ['sqlcmd -S db -P', 'osql -P', 'cmdkey /add:srv /pass:', 'az login -u app -p', 'az login -u app --password=']) {
    for (const after of [' + value + " -x"', '\t| wc -l', ' && dir', '&&dir', '| more', '|more', '; dir', ';dir', ', then "this"', ',"next one"', ': the flag', ') and the rest', '); next()', '] next', '}\'', '>out.txt', '<in.txt', '. Then this.', '? Then this.', '!\nThen this.', '.', '" && dir', '`. Then this.', '\nnext line', '']) {
      for (const quote of ['"', "'", '\\"']) keeps([`say ${quote}${command}${quote}${after}`]);
    }
  }
  // One that opens a value is followed by its first character; after a blank it opens one whatever comes next.
  masksAt(['sqlcmd -S db -P"▮"', "sqlcmd -S db -P'▮' -Q x", 'osql -P"▮"', 'az login -u app -p"▮" -o none', "az login -u app -p'▮'", 'az login -u app --password="▮"', 'cmdkey /add:srv /pass:"▮"', "cmdkey /pass:'▮' /add:srv", '{"command":"sqlcmd -S db -P\\"▮\\""}'], [...SECRETS, '.x9~Secret', '!x9Secret', '?x9 Secret']);
  assert.equal(redact('cmdkey /add:srv "/pass:\', x9Secret" /user:bob'), `cmdkey /add:srv "/pass:${MASK}" /user:bob`, 'nor is a quote inside the quotes of the whole argument one that closes');
  masksAt(['sqlcmd -S db -P "▮"', "osql -P '▮'", 'az login -u app -p "▮" -o none', 'az login -u app --password "▮"'], [';x9Secret', ', x9Secret', ')x9Secret', '&x9Secret', ' x9Secret', ': x9Secret']);
});

test('Windows commands: a quoted value goes whole however long it is; past the length one is followed for, with the rest of its line', () => {
  const long = (n) => 'S3cr3t!x9 '.repeat(n / 10);
  for (const start of ['setx DB_PASSWORD "', '[Environment]::SetEnvironmentVariable("DB_PASSWORD", "', 'ConvertTo-SecureString -AsPlainText "', 'ConvertTo-SecureString "', 'sqlcmd -S db -P "', 'cmdkey /add:srv /pass:"', 'cmdkey /add:srv "/pass:', 'net user bob "', 'psexec -u bob -p "', 'az login -u app -p "']) {
    assert.equal(redact(`${start}${long(1000)}" -AsPlainText\nnext`), `${start}${MASK}" -AsPlainText\nnext`, start);
    for (const value of [long(5000), `it""s ${long(5000)}`]) assert.equal(redact(`${start}${value}" -AsPlainText\nnext "line"`), `${start}${MASK}\nnext "line"`, start);
    for (const value of [long(5000), 'x'.repeat(5000)]) assert.equal(redact(`${start}${value}`), `${start}${MASK}`, `${start}, cut off before its closing quote`);
  }
  assert.equal(redact('first line\nsqlcmd -S db -P "S3cr3t!x9\nnext line'), `first line\nsqlcmd -S db -P "${MASK}\nnext line`, 'a string its own line does not close ends with the line');
  // What another command inside such a string is given lies in it: it is one mask, not one for each.
  assert.equal(redact(`psexec -p 'net user bob ${'L1'.repeat(600)} cmdkey /pass:${'x1'.repeat(600)}`), `psexec -p '${MASK}`);
  // Each with the rest of its own line, in whatever order the commands and their values stand.
  assert.equal(redact(`cmdkey /add:x net user bob '${'L1'.repeat(1000)}' ^\n /pass:"${long(2000)}" x\nnext`), `cmdkey /add:x net user bob '${MASK}\n /pass:"${MASK}\nnext`);
});

const STARTS = [
  'setx DB_PASSWORD ', 'setx /m ', '[Environment]::SetEnvironmentVariable("DB_PASSWORD","', 'SetEnvironmentVariable(', 'ConvertTo-SecureString "', 'ConvertTo-SecureString -AsPlainText ', 'ConvertTo-SecureString -String ', 'sqlcmd -S db -P ', 'osql -P', 'sqlcmd -v a=1 ',
  'cmdkey /add:x /pass:', 'cmdkey "/pass:', 'cmdkey \\"/pass:', 'net user ', 'net user bob ', 'net user /add ', 'net user bob /add ', 'psexec -u bob -p ', 'psexec \\\\srv -i ', 'psexec "\\\\srv" ', 'az login -p ', 'az login --password ', 'az login --password=', 'az login -u ', 'ConvertTo-SecureString -AsPlainText:$true ',
  'cmdkey "//pass:', 'cmdkey -add:x -pass:', 'setx //m -s a -u ', 'sqlcmd //S db //P ',
];
test('Windows commands: any text is read without a throw — lone surrogates, NUL, line ends, quotes, pieces of commands in any order', () => {
  const pieces = [...STARTS, ...STARTS.map((s) => s.trimEnd()), 'S3cr3t!x9', ' -AsPlainText', ' /add', ' -Q "', '\ud800', '\udc00', '\0', '\n', '\r\n', ' ', '\t', '"', "'", '`', '\\', '^', '^\n', '`\r\n', '\\\n', '&', '|', '>', '<', '$', '%PW%', '*', '‹redacted›', '가', '😀', 'password=', 'a@b.example'];
  let seed = 20261226;
  const next = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  for (let i = 0; i < 6000; i += 1) {
    const text = Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)]).join('');
    // A rule that threw would leave the mask alone for the whole text (see redact()): what stands before the pieces is still there.
    for (const emails of [false, true]) assert.ok(redact(`ordinary line\n${text}`, { emails }).startsWith('ordinary line\n'), JSON.stringify(text));
  }
});

test('Windows commands: hostile input stays linear — commands again and again, options and quotes that never end', () => {
  const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
  const shapes = {};
  for (const start of STARTS) {
    shapes[`${start}…again and again`] = (n) => rep(start, n);
    shapes[`${start}…and one long word`] = (n) => start + 'a1'.repeat(n / 2);
    shapes[`${start}…and blanks`] = (n) => start + ' '.repeat(n);
    shapes[`${start}…and options`] = (n) => start + rep(' -a b', n);
    shapes[`${start}…and switches`] = (n) => start + rep(' /a -u', n);
    shapes[`${start}…and assignments`] = (n) => start + rep(' -v a=1', n);
    shapes[`${start}…and quotes`] = (n) => start + rep('"', n);
    shapes[`${start}…and quoted words`] = (n) => start + rep(' "a b" \'c d\'', n);
    shapes[`${start}…on lines that go on`] = (n) => rep(`${start.trimEnd()} ^\n`, n);
    shapes[`${start}…with an open quote each`] = (n) => rep(`${start.trimEnd()} -a "b 'c `, n);
    shapes[`${start}…with carets`] = (n) => start + '^'.repeat(n);
    shapes[`${start}…with brackets`] = (n) => start + ')'.repeat(n);
    shapes[`${start}…and a word of apostrophes`] = (n) => start + rep("a'b').", n);
    shapes[`${start}…and an apostrophe before brackets`] = (n) => `${start}a'${')'.repeat(n)}`;
    for (const run of ['.', '."', '\\', ' \\\\', "'"]) shapes[`${start}…and a glued quote, then ${run} on and on`] = (n) => `${start.trimEnd()}"${rep(run, n)}`;
    // Every quote that opens a value is followed by quotes that do not close it: escaped, doubled, or after a backtick.
    for (const quotes of ['\\"""', "\\'''", '"""', "'''", '\\"\\"\\"', '"`"`"', '\\"`\\"`\\"', '"\\"""`"', '`""', "'\\''", `'"'"'`]) shapes[`${start}${quotes} again and again`] = (n) => rep(`${start}${quotes}`, n);
    shapes[`${start}…and a quote with one more backslash each time`] = (n) => { let text = ''; for (let k = 0; text.length < n; k += 1) text += `${start}${'\\'.repeat(k)}"a `; return text.slice(0, n); };
  }
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(60_000), make(15_000), (text) => { redact(text); });
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
  // Many options to a command cost no more for their length than few: each can be read in one way only.
  for (const [command, option] of [['sqlcmd', ' -v a=1'], ['sqlcmd', ' -v a=1 b=2'], ['psexec', ' -i 2 -u b'], ['psexec', ' \\\\srv @f'], ['az login', ' -u -o b'], ['cmdkey', ' /add:x'], ['net user', ' /a'], ['net user bob', ' /a:"b c"'], ['net user bob', ' /a:b'], ['psexec', ' "\\\\s" "@f"']]) {
    const g = growth(rep(`${command}${option.repeat(24)} ;\n`, 60_000), rep(`${command}${option.repeat(2)} ;\n`, 15_000), (text) => { redact(text); });
    assert.ok(g.ok, `${command}${option}…: ${g.detail}`);
  }
});
