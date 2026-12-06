# Do random local ports make loopback connects fail on this Windows? Chromium sets SO_RANDOMIZE_PORT on each TCP socket
# before connect() on Windows 11 22H2 and later, build 22621 and up, which Windows Server 2025 (build 26100) is
# (net/socket/tcp_socket_win.cc, feature TcpPortRandomizationWin, on by default). Four Windows e2e attempts failed with
# ERR_NO_BUFFER_SPACE (WSAENOBUFS); three of them named a stylesheet, which a page load asks for on new connections.
#
# Two arms of loopback connects, made in turn on the same listeners so that neither meets a fuller table than the other:
# with the option (random) and without it (control). A round is a burst of six connects, as a page load opens them, to
# one of 251 listeners in turn (the e2e's towers listened on 216 ports over a run), and the server ends each connection
# first, as the tower does, so the TIME_WAIT is the server's. The arms grow until, at the e2e's 1.4e-4 failures per
# connect, the random arm expects 10 (5 at least is wanted), or until the time budget ends; the budget leaves room in the
# step's two minutes for start-up and the verdict. It writes each arm's connects and failures by Winsock error, and the
# TIME_WAIT count and nonpaged pool before and after, to -Out; `node scripts/sockets.js probe` reads that and gives the
# verdict by fixed rules. A failing control means ports or buffers ran out, not H4.
#
# Unlike the e2e's, each listener here gathers hundreds of TIME_WAIT entries (the e2e's fewer than ten); a random port
# that meets one of them may fail where the e2e's would not, and the Winsock error says how it failed.
#
# CI evidence only (.github/workflows/ci.yml): it decides nothing, and it runs last because of what it leaves behind.
# Never parsed or run where it was written (no PowerShell or .NET there): its first run is on the CI runner.
param(
  [string]$Out = 'probe.json',
  [int]$PerArm = 71429,     # 10 failures expected at 1.4e-4 per connect
  [int]$BudgetSec = 80,
  [int]$Listeners = 251,
  [int]$Width = 6
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading.Tasks;

public sealed class ProbeArm
{
    public bool Randomize;
    public int Attempts;
    public int First;                                   // the attempt that failed first; 0 when none did
    public Dictionary<string, int> Errors = new Dictionary<string, int>();
}

public sealed class ProbeResult
{
    public ProbeArm RandomArm = new ProbeArm { Randomize = true };
    public ProbeArm ControlArm = new ProbeArm { Randomize = false };
    public string StoppedBy = "target";
    public long ElapsedMs;
}

public static class RandomPortProbe
{
    // ws2def.h: #define SO_RANDOMIZE_PORT 0x3005
    private const SocketOptionName RandomizePort = (SocketOptionName)0x3005;

    public static ProbeResult Run(int perArm, int budgetMs, int listeners, int width)
    {
        ProbeResult r = new ProbeResult();
        Socket[] pool = new Socket[listeners];
        Stopwatch watch = Stopwatch.StartNew();
        try
        {
            for (int i = 0; i < listeners; i++)
            {
                pool[i] = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                pool[i].Bind(new IPEndPoint(IPAddress.Loopback, 0));
                pool[i].Listen(64);
            }
            for (int k = 0; r.RandomArm.Attempts < perArm; k++)
            {
                if (watch.ElapsedMilliseconds >= budgetMs) { r.StoppedBy = "time"; break; }
                // Both arms on the same listener, each first in turn.
                Socket listener = pool[k % listeners];
                Round(listener, width, k % 2 == 0 ? r.RandomArm : r.ControlArm);
                Round(listener, width, k % 2 == 0 ? r.ControlArm : r.RandomArm);
            }
        }
        finally
        {
            foreach (Socket l in pool) if (l != null) l.Close();
        }
        r.ElapsedMs = watch.ElapsedMilliseconds;
        return r;
    }

    public static int TimeWaits()
    {
        int n = 0;
        foreach (TcpConnectionInformation c in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpConnections())
            if (c.State == TcpState.TimeWait) n++;
        return n;
    }

    private static string Key(Exception e)
    {
        SocketException s = e as SocketException;
        return s != null ? s.SocketErrorCode + " (" + s.NativeErrorCode + ")" : e.GetType().Name + ": " + e.Message;
    }

    // `width` connects at once to one listener; each one that fails is counted under its arm by how it failed.
    private static void Round(Socket listener, int width, ProbeArm arm)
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
                string stage = "option: ";
                try
                {
                    Socket c = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                    clients[i] = c;
                    c.ReceiveTimeout = 5000;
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

$timeWaitBefore = [RandomPortProbe]::TimeWaits()
$poolBefore = PoolBytes
$r = [RandomPortProbe]::Run($PerArm, $BudgetSec * 1000, $Listeners, $Width)
$result = [ordered]@{
  windows        = [Environment]::OSVersion.Version.ToString()
  perArm         = $PerArm
  budgetSec      = $BudgetSec
  listeners      = $Listeners
  width          = $Width
  stoppedBy      = $r.StoppedBy
  elapsedMs      = $r.ElapsedMs
  timeWaitBefore = $timeWaitBefore
  timeWaitAfter  = [RandomPortProbe]::TimeWaits()
  poolBefore     = $poolBefore
  poolAfter      = PoolBytes
  random         = [ordered]@{ attempts = $r.RandomArm.Attempts; first = $r.RandomArm.First; errors = $r.RandomArm.Errors }
  control        = [ordered]@{ attempts = $r.ControlArm.Attempts; first = $r.ControlArm.First; errors = $r.ControlArm.Errors }
}
$dir = Split-Path -Parent $Out
if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$result | ConvertTo-Json -Depth 4 | Set-Content -Path $Out -Encoding utf8
"random port: $($r.RandomArm.Attempts) connects, control: $($r.ControlArm.Attempts), in $($r.ElapsedMs) ms; written to $Out"
