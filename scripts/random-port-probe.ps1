# Does Windows refuse loopback connects whose local port it picks at random? Chromium sets SO_RANDOMIZE_PORT on each
# TCP socket before connect() on Windows 11 22H2 and later, build 22621 and up, which Windows Server 2025 (build 26100)
# is (net/socket/tcp_socket_win.cc, feature TcpPortRandomizationWin, on by default). The e2e pages that failed with
# ERR_NO_BUFFER_SPACE (WSAENOBUFS) failed to load a stylesheet, a request made on a new connection at page load.
#
# This makes loopback connects the way the tower's connections end (the server first, so the TIME_WAIT is the
# server's), with the option and without it, one at a time and in bursts of five as a page load opens them, and counts
# what Windows refused. The connects without the option are the control: if those fail too, the ports ran out.
# CI evidence only (.github/workflows/ci.yml): it decides nothing, and it runs last because it leaves thousands of
# TIME_WAIT entries behind.
param([int]$Count = 2000)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;

public static class RandomPortProbe
{
    // ws2def.h: #define SO_RANDOMIZE_PORT 0x3005
    private const SocketOptionName RandomizePort = (SocketOptionName)0x3005;

    public static Socket Listen()
    {
        Socket l = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        l.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        l.Listen(512);
        return l;
    }

    private static Socket Client(bool randomize)
    {
        Socket c = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        c.ReceiveTimeout = 5000;
        if (randomize) c.SetSocketOption(SocketOptionLevel.Socket, RandomizePort, true);
        return c;
    }

    private static string Key(Exception e)
    {
        SocketException s = e as SocketException;
        return s != null ? s.SocketErrorCode.ToString() + " (" + s.NativeErrorCode + ")" : e.GetType().Name + ": " + e.Message;
    }

    // Accepts what is waiting and ends each from the server's side first, as the tower does when it stops.
    private static int EndAccepted(Socket listener, int expected)
    {
        int accepted = 0;
        while (accepted < expected && listener.Poll(2000000, SelectMode.SelectRead))
        {
            Socket s = listener.Accept();
            s.Shutdown(SocketShutdown.Both);
            s.Close();
            accepted++;
        }
        return accepted;
    }

    // `bursts` rounds of `width` connects made at once (width 1: one after another).
    public static string Run(string name, Socket listener, int bursts, int width, bool randomize)
    {
        IPEndPoint to = (IPEndPoint)listener.LocalEndPoint;
        SortedDictionary<string, int> failed = new SortedDictionary<string, int>();
        int ok = 0;
        int first = 0;
        int n = 0;
        Stopwatch watch = Stopwatch.StartNew();
        for (int b = 0; b < bursts; b++)
        {
            Socket[] clients = new Socket[width];
            string[] errors = new string[width];
            Task[] tasks = new Task[width];
            for (int k = 0; k < width; k++)
            {
                int i = k;
                tasks[i] = Task.Run(() =>
                {
                    try { clients[i] = Client(randomize); clients[i].Connect(to); }
                    catch (Exception e) { errors[i] = Key(e); }
                });
            }
            if (!Task.WaitAll(tasks, 10000)) for (int k = 0; k < width; k++) if (!tasks[k].IsCompleted) errors[k] = "connect took over 10 s";
            int connected = 0;
            for (int k = 0; k < width; k++) if (errors[k] == null) connected++;
            EndAccepted(listener, connected);
            byte[] one = new byte[1];
            for (int k = 0; k < width; k++)
            {
                n++;
                if (errors[k] == null)
                {
                    try { clients[k].Receive(one); ok++; }          // the server's end arrives; then the client closes
                    catch (Exception e) { errors[k] = Key(e); }
                }
                if (clients[k] != null) clients[k].Close();
                if (errors[k] != null)
                {
                    int seen;
                    failed.TryGetValue(errors[k], out seen);
                    failed[errors[k]] = seen + 1;
                    if (first == 0) first = n;
                }
            }
        }
        StringBuilder text = new StringBuilder();
        text.AppendFormat("{0}: {1} of {2} connected in {3} ms", name, ok, n, watch.ElapsedMilliseconds);
        foreach (KeyValuePair<string, int> kv in failed) text.AppendFormat("; {0} x{1}", kv.Key, kv.Value);
        if (first > 0) text.AppendFormat("; the first failure at connect {0}", first);
        return text.ToString();
    }
}
'@

function TimeWaits {
  @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpConnections() |
    Where-Object { $_.State -eq [System.Net.NetworkInformation.TcpState]::TimeWait }).Count
}

$bursts = [int][Math]::Ceiling($Count / 5)
"Windows $([Environment]::OSVersion.Version); TIME_WAIT before: $(TimeWaits)"
$a = [RandomPortProbe]::Listen(); $b = [RandomPortProbe]::Listen(); $c = [RandomPortProbe]::Listen(); $d = [RandomPortProbe]::Listen()
try {
  [RandomPortProbe]::Run('without the option, to a new port A        ', $a, $Count, 1, $false)
  [RandomPortProbe]::Run('random port,        to a new port B        ', $b, $Count, 1, $true)
  [RandomPortProbe]::Run('random port,        to port A again        ', $a, $Count, 1, $true)
  [RandomPortProbe]::Run('without the option, to port A again        ', $a, $Count, 1, $false)
  [RandomPortProbe]::Run('random port,        bursts of 5, new port C', $c, $bursts, 5, $true)
  [RandomPortProbe]::Run('without the option, bursts of 5, new port D', $d, $bursts, 5, $false)
} finally {
  $a.Close(); $b.Close(); $c.Close(); $d.Close()
}
"TIME_WAIT after: $(TimeWaits)"
