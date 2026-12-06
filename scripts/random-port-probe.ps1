# Do random local ports make loopback connects fail on this Windows? Chromium sets SO_RANDOMIZE_PORT on each TCP socket
# before connect() on Windows 11 22H2 and later, build 22621 and up, which Windows Server 2025 (build 26100) is
# (net/socket/tcp_socket_win.cc, feature TcpPortRandomizationWin, on by default). Four Windows e2e attempts failed with
# ERR_NO_BUFFER_SPACE (WSAENOBUFS); three of them named a stylesheet, which a page load asks for on new connections.
#
# Two arms of loopback connects, made in turn: with the option (random) and without it (control). Each arm has
# listeners of its own, so that the control never meets a TIME_WAIT the random arm left (a TIME_WAIT is the listener's
# port and the client's: on other listeners the 4-tuples cannot match). A round is a burst of six connects, as a page
# load opens them, to one of an arm's 251 listeners in turn (the e2e's towers listened on 216 ports over a run), and the
# server ends each connection first, as the tower does, so the TIME_WAIT is the server's. The arms grow until, at the
# e2e's 1.4e-4 failures per connect, the random arm expects 10 (5 at least is wanted), or until the time budget ends.
# It writes each arm's connects and failures by Winsock error to -Out, every few seconds while it runs (so a step
# stopped from outside still leaves counts) and once more at the end, with the TIME_WAIT count and the nonpaged pool
# before and after. A failure not at the connect names its stage: 'socket: ' (the socket could not be made), 'option: '
# (the option could not be set), 'read: ' (after the connect). `node scripts/sockets.js probe` reads the file and gives
# the verdict by fixed rules.
#
# Unlike the e2e's, each listener here gathers hundreds of TIME_WAIT entries (the e2e's fewer than ten); a random port
# that meets one of them may fail where the e2e's would not, and the Winsock error says how it failed.
#
# A lab, never a pull request's check: .github/workflows/win-probe.yml runs it on a push to lab/win-probe, or by hand.
# Never parsed or run where it was written (no PowerShell or .NET there): its first run is on the runner.
param(
  [string]$Out = 'probe.json',
  [int]$PerArm = 71429,     # 10 failures expected at 1.4e-4 per connect
  [int]$BudgetSec = 300,    # of connects; the step's limit leaves room for start-up and the reads before and after
  [int]$Listeners = 251,    # for each arm
  [int]$Width = 6,
  [int]$WriteEverySec = 5
)

$ErrorActionPreference = 'Stop'
# -IgnoreWarnings: Add-Type otherwise fails on a compiler warning as on an error.
Add-Type -IgnoreWarnings -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

public sealed class ProbeArm
{
    public bool Randomize;
    public int Attempts;
    public int First;                                   // the attempt that failed first; 0 when none did
    public Dictionary<string, int> Errors = new Dictionary<string, int>();
}

public sealed class RandomPortProbe : IDisposable
{
    // ws2def.h: #define SO_RANDOMIZE_PORT 0x3005
    private const SocketOptionName RandomizePort = (SocketOptionName)0x3005;

    public readonly ProbeArm RandomArm = new ProbeArm { Randomize = true };
    public readonly ProbeArm ControlArm = new ProbeArm { Randomize = false };
    public string StoppedBy = "running";
    private readonly Socket[] randomListeners;
    private readonly Socket[] controlListeners;
    private readonly int width;
    private readonly Stopwatch watch = new Stopwatch();
    private int round;

    public RandomPortProbe(int listeners, int width)
    {
        this.width = width;
        // A burst's connects start together, not as the pool's few threads come free.
        int workers, ports;
        ThreadPool.GetMinThreads(out workers, out ports);
        ThreadPool.SetMinThreads(Math.Max(workers, 4 * width), ports);
        randomListeners = new Socket[listeners];
        controlListeners = new Socket[listeners];
        try
        {
            for (int i = 0; i < listeners; i++)
            {
                randomListeners[i] = Listen();
                controlListeners[i] = Listen();
            }
        }
        catch
        {
            Dispose();
            throw;
        }
        watch.Start();
    }

    public long ElapsedMs { get { return watch.ElapsedMilliseconds; } }

    // Rounds, the arms in turn and each first in turn, until the random arm has made perArm connects or budgetMs has
    // passed since the start (true: the probe is over, StoppedBy says which), or until sliceMs has passed in this call
    // (false: call again; the caller writes the counts so far in between).
    public bool Run(int perArm, long budgetMs, long sliceMs)
    {
        long until = watch.ElapsedMilliseconds + sliceMs;
        while (RandomArm.Attempts < perArm)
        {
            long now = watch.ElapsedMilliseconds;
            if (now >= budgetMs) { StoppedBy = "time"; return true; }
            if (now >= until) return false;
            int i = round % randomListeners.Length;
            bool randomFirst = round % 2 == 0;
            Round(randomFirst ? randomListeners[i] : controlListeners[i], randomFirst ? RandomArm : ControlArm);
            Round(randomFirst ? controlListeners[i] : randomListeners[i], randomFirst ? ControlArm : RandomArm);
            round++;
        }
        StoppedBy = "target";
        return true;
    }

    public void Dispose()
    {
        Close(randomListeners);
        Close(controlListeners);
    }

    public static int TimeWaits()
    {
        int n = 0;
        foreach (TcpConnectionInformation c in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpConnections())
            if (c.State == TcpState.TimeWait) n++;
        return n;
    }

    private static Socket Listen()
    {
        Socket l = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        l.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        l.Listen(64);
        return l;
    }

    private static void Close(Socket[] list)
    {
        if (list == null) return;
        foreach (Socket l in list) if (l != null) l.Close();
    }

    private static string Key(Exception e)
    {
        SocketException s = e as SocketException;
        return s != null ? s.SocketErrorCode + " (" + s.NativeErrorCode + ")" : e.GetType().Name + ": " + e.Message;
    }

    // `width` connects at once to one listener; each one that fails is counted under its arm by how it failed.
    private void Round(Socket listener, ProbeArm arm)
    {
        IPEndPoint to = (IPEndPoint)listener.LocalEndPoint;
        Socket[] clients = new Socket[width];
        string[] errors = new string[width];
        Task[] tasks = new Task[width];
        for (int k = 0; k < width; k++)
        {
            int i = k;
            tasks[i] = Task.Run(() =>
            {
                string stage = "socket: ";
                try
                {
                    Socket c = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                    clients[i] = c;
                    c.ReceiveTimeout = 5000;
                    stage = "option: ";
                    if (arm.Randomize) c.SetSocketOption(SocketOptionLevel.Socket, RandomizePort, true);
                    stage = "";
                    c.Connect(to);
                }
                catch (Exception e) { errors[i] = stage + Key(e); }
            });
        }
        if (!Task.WaitAll(tasks, 5000))
            for (int k = 0; k < width; k++) if (!tasks[k].IsCompleted) errors[k] = "connect took over 5 s";
        int connected = 0;
        for (int k = 0; k < width; k++) if (errors[k] == null) connected++;
        EndAccepted(listener, connected);
        byte[] one = new byte[1];
        for (int k = 0; k < width; k++)
        {
            arm.Attempts++;
            if (errors[k] == null)
            {
                try { clients[k].Receive(one); }           // the server's end arrives; then the client closes
                catch (Exception e) { errors[k] = "read: " + Key(e); }
            }
            if (clients[k] != null) clients[k].Close();
            if (errors[k] != null)
            {
                int seen;
                arm.Errors.TryGetValue(errors[k], out seen);
                arm.Errors[errors[k]] = seen + 1;
                if (arm.First == 0) arm.First = arm.Attempts;
            }
        }
    }

    // Accepts what is waiting and ends each from the server's side first, as the tower does when it stops; then any
    // stray a connect that gave up left, so the next round on this listener meets only its own.
    private static void EndAccepted(Socket listener, int expected)
    {
        for (int n = 0; n < expected && listener.Poll(2000000, SelectMode.SelectRead); n++) End(listener);
        for (int n = 0; n < 64 && listener.Poll(0, SelectMode.SelectRead); n++) End(listener);
    }

    private static void End(Socket listener)
    {
        try
        {
            Socket s = listener.Accept();
            try { s.Shutdown(SocketShutdown.Both); } catch (SocketException) { }
            s.Close();
        }
        catch (SocketException) { }
    }
}
'@

function PoolBytes {
  try { [long](Get-Counter -Counter '\Memory\Pool Nonpaged Bytes' -ErrorAction Stop).CounterSamples[0].CookedValue } catch { $null }
}

function ArmOf($arm) {
  if ($null -eq $arm) { return [ordered]@{ attempts = 0; first = 0; errors = @{} } }
  [ordered]@{ attempts = $arm.Attempts; first = $arm.First; errors = $arm.Errors }
}

# The counts so far, or the last ones with what came after: written beside -Out and moved over it, so that a step
# stopped in the middle of a write leaves the previous file whole.
function Write-Result([string]$StoppedBy, [switch]$Final) {
  $result = [ordered]@{
    windows        = [Environment]::OSVersion.Version.ToString()
    perArm         = $PerArm
    budgetSec      = $BudgetSec
    listeners      = $Listeners
    width          = $Width
    stoppedBy      = $StoppedBy
    elapsedMs      = $(if ($null -ne $probe) { $probe.ElapsedMs } else { 0 })
    timeWaitBefore = $timeWaitBefore
    timeWaitAfter  = $(if ($Final) { [RandomPortProbe]::TimeWaits() } else { $null })
    poolBefore     = $poolBefore
    poolAfter      = $(if ($Final) { PoolBytes } else { $null })
    random         = ArmOf $(if ($null -ne $probe) { $probe.RandomArm } else { $null })
    control        = ArmOf $(if ($null -ne $probe) { $probe.ControlArm } else { $null })
  }
  $part = "$Out.part"
  $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $part -Encoding utf8
  Move-Item -Force -LiteralPath $part -Destination $Out
}

$dir = Split-Path -Parent $Out
if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$probe = $null
$state = 'running'
$timeWaitBefore = [RandomPortProbe]::TimeWaits()
$poolBefore = PoolBytes
try {
  $probe = [RandomPortProbe]::new($Listeners, $Width)
  # The running counts are written only so that a step stopped from outside still leaves them: a failed write of
  # them warns and the measurement goes on. Only the final write, in finally, may fail the step.
  $writeRunning = { try { Write-Result 'running' } catch { Write-Warning "could not write the running counts: $($_.Exception.Message)" } }
  & $writeRunning
  while (-not $probe.Run($PerArm, [long]$BudgetSec * 1000, [long]$WriteEverySec * 1000)) { & $writeRunning }
  $state = $probe.StoppedBy
} catch {
  $state = "error: $($_.Exception.Message)"
  throw
} finally {
  if ($null -ne $probe) { $probe.Dispose() }
  Write-Result $state -Final
}
"random port: $($probe.RandomArm.Attempts) connects, control: $($probe.ControlArm.Attempts), in $($probe.ElapsedMs) ms ($state); written to $Out"
