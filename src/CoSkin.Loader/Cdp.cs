using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Buffers.Binary;
using System.Runtime.InteropServices;
namespace CoSkin;

internal sealed class Cdp : IAsyncDisposable
{
    private readonly Cdp? parent;
    private readonly int rendererId;
    internal int RendererId => rendererId;
    internal bool IsClosed => Volatile.Read(ref disposed) != 0 || cancellation.IsCancellationRequested || parent?.IsClosed == true;
    internal Cdp()
    {
        // This Codex Node inspector rejects unsolicited keep-alive control frames.
        // Application requests already verify liveness every two seconds and time out.
        socket.Options.KeepAliveInterval = Timeout.InfiniteTimeSpan;
        cancellation = stop.Token;
    }
    internal Cdp(Cdp parent, int rendererId) : this()
    {
        this.parent = parent; this.rendererId = rendererId;
        parent.Event += Forward;
    }
    private void Forward(JsonObject message)
    {
        if (message["method"]?.GetValue<string>() != "Runtime.bindingCalled" || message["params"]?["name"]?.GetValue<string>() != "__coskinRendererEvent") return;
        var payload = message["params"]?["payload"]?.GetValue<string>();
        if (payload is null || payload.Length > 4 * 1024 * 1024) return;
        try
        {
            var forwarded = JsonNode.Parse(payload)!.AsObject();
            if (forwarded["id"]?.GetValue<int>() == rendererId && forwarded["method"]?.GetValue<string>() == "Runtime.bindingCalled" && forwarded["params"]?["name"]?.GetValue<string>() == ProtocolContract.RequestBinding) Event?.Invoke(forwarded);
        }
        catch (Exception error) when (error is System.Text.Json.JsonException or InvalidOperationException or FormatException) { System.Diagnostics.Debug.WriteLine(error); }
    }
    private readonly ClientWebSocket socket = new(); private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonObject>> pending = new(); private readonly SemaphoreSlim sendLock = new(1, 1); private int next; private readonly CancellationTokenSource stop = new(); internal event Action<JsonObject>? Event;
    private readonly CancellationToken cancellation;
    private readonly SemaphoreSlim functionLock = new(1, 1);
    private string? windowObject;
    // The CoSkin world the cached window object belongs to. After a reload the
    // current world is a new one, and an object of the old world is refreshed
    // there instead of discarding (and so splitting) the current world.
    private int? windowContext;
    // CoSkin's renderer runs in its own isolated world when the debugger allows
    // it, so page scripts cannot reach window.__coskin or the request binding.
    // The DOM is shared; only JavaScript globals are separate.
    internal const string WorldName = "CoSkin";
    private readonly SemaphoreSlim worldLock = new(1, 1);
    private int? worldContext;
    // Every CoSkin world this connection created, newest last. Only these may
    // call the request binding while the renderer runs isolated.
    private readonly List<int> worlds = [];
    private readonly object worldSync = new();
    internal RendererIsolation Isolation { get; private set; } = RendererIsolation.MainWorld;
    internal bool Isolated => Isolation == RendererIsolation.Isolated;
    /// <summary>The window runs CoSkin in the page's main world because its debugger cannot create an isolated one.</summary>
    internal bool ReducedSecurity { get; private set; }
    /// <summary>
    /// Creates the isolated world. True: isolated. False: the debugger does not
    /// offer isolated worlds (an older native bridge), so the page's main world is
    /// used. A transient failure (timeout, busy renderer, lost reply) throws
    /// <see cref="RendererIsolationException"/>: the attach is retried and the
    /// binding is never exposed in the main world meanwhile.
    /// </summary>
    internal async Task<bool> TryUseIsolatedWorld(TimeSpan timeout)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                Isolation = RendererIsolation.Isolated;
                await WorldContext(timeout - clock.Elapsed is var left && left > TimeSpan.Zero ? left : throw new TimeoutException("CoSkin 실행 공간 준비 시간이 초과되었습니다."));
                ReducedSecurity = false;
                return true;
            }
            catch (IOException error) when (UnsupportedCommand(error))
            {
                Isolation = RendererIsolation.MainWorld;
                ReducedSecurity = true;
                worldContext = null;
                DiagnosticLog.Record("isolated-world-unsupported", error, reason: "id=" + rendererId);
                return false;
            }
            catch (Exception error) when (!IsClosed && error is IOException or InvalidDataException or TimeoutException or KeyNotFoundException or InvalidOperationException or FormatException)
            {
                Isolation = RendererIsolation.Pending;
                worldContext = null;
                DiagnosticLog.Record("isolated-world-retry", error, reason: "id=" + rendererId + ";attempt=" + attempt);
                var delay = TimeSpan.FromMilliseconds(250 * attempt);
                if (attempt >= IsolationAttempts || clock.Elapsed + delay >= timeout)
                    throw new RendererIsolationException("CoSkin 실행 공간을 준비하지 못했습니다. 잠시 후 다시 시도합니다.", error);
                await Task.Delay(delay, cancellation);
            }
        }
    }
    internal const int IsolationAttempts = 3;
    /// <summary>The debugger refused the method itself: an allow-list or a protocol without it. Nothing a retry can change.</summary>
    internal static bool UnsupportedCommand(IOException error) =>
        error.Message.Contains("Unsupported", StringComparison.Ordinal) ||
        error.Message.Contains("wasn't found", StringComparison.Ordinal) ||
        error.Message.Contains("-32601", StringComparison.Ordinal);
    private async Task<int> WorldContext(TimeSpan timeout)
    {
        if (worldContext is int known) return known;
        if (!await worldLock.WaitAsync(timeout, cancellation)) throw new TimeoutException("CoSkin 실행 공간 준비 시간이 초과되었습니다.");
        try
        {
            if (worldContext is int ready) return ready;
            var tree = await Send("Page.getFrameTree", null, timeout);
            var frame = tree["frameTree"]?["frame"]?["id"]?.GetValue<string>() ?? throw new InvalidDataException("Codex 화면 프레임을 찾지 못했습니다.");
            var world = await Send("Page.createIsolatedWorld", new JsonObject { ["frameId"] = frame, ["worldName"] = WorldName, ["grantUniveralAccess"] = false }, timeout);
            var id = world["executionContextId"]?.GetValue<int>() ?? throw new InvalidDataException("CoSkin 실행 공간을 만들지 못했습니다.");
            lock (worldSync)
            {
                worlds.Add(id);
                if (worlds.Count > 8) worlds.RemoveAt(0);
            }
            Interlocked.Increment(ref worldGeneration);
            worldContext = id;
            return id;
        }
        finally { worldLock.Release(); }
    }
    private long worldGeneration;
    /// <summary>Increments whenever a new CoSkin world is created, e.g. after a reload.</summary>
    internal long WorldGeneration => Interlocked.Read(ref worldGeneration);
    /// <summary>
    /// Whether a <c>Runtime.bindingCalled</c> event comes from a context allowed to
    /// call the host. Isolated: only a CoSkin world this connection created.
    /// Main world (no isolation available): every context, as before.
    /// </summary>
    internal bool AcceptsBinding(JsonObject message)
    {
        if (!Isolated) return true;
        if (message["params"]?["executionContextId"] is not JsonValue value || !value.TryGetValue<int>(out var context)) return false;
        lock (worldSync) return worlds.Contains(context);
    }
    // The native bridge reports which debugger attachment served each command.
    // A new attachment lost this connection's Runtime.enable and bindings.
    private readonly object attachSync = new();
    private long? attachGeneration;
    private bool reattached;
    /// <summary>The native debugger attachment last seen, or null (direct CDP, an older bridge, nothing sent yet).</summary>
    internal long? AttachGeneration { get { lock (attachSync) return attachGeneration; } }
    /// <summary>Whether the native bridge could enable the media proxy for this window; null when unknown.</summary>
    internal bool? MediaProxy { get; private set; }
    /// <summary>True once after the native debugger was attached again; the caller sets the connection up again.</summary>
    internal bool TakeReattached()
    {
        lock (attachSync)
        {
            var value = reattached;
            reattached = false;
            return value;
        }
    }
    private void ObserveAttach(JsonNode? attach)
    {
        if (attach?["generation"] is not JsonValue value || !value.TryGetValue<long>(out var generation)) return;
        if (attach["fetch"] is JsonValue fetch && fetch.TryGetValue<bool>(out var proxy)) MediaProxy = proxy;
        lock (attachSync)
        {
            if (attachGeneration is long known && known != generation)
            {
                reattached = true;
                // Remote object IDs belong to the debugger session that made them.
                windowObject = null;
                DiagnosticLog.Record("renderer-debugger-reattached", reason: "id=" + rendererId + ";generation=" + generation);
            }
            attachGeneration = generation;
        }
    }
    /// <summary>Optional abilities the native pipe announced when it authenticated.</summary>
    internal IReadOnlySet<string> Features { get; private set; } = new HashSet<string>(StringComparer.Ordinal);
    private static bool LostContext(IOException error) =>
        error.Message.Contains("Cannot find context with specified id", StringComparison.Ordinal) ||
        error.Message.Contains("Execution context was destroyed", StringComparison.Ordinal) ||
        error.Message.Contains("Could not find object with given id", StringComparison.Ordinal);
    /// <summary>The binding parameters: scoped to the CoSkin world when it is in use.</summary>
    internal JsonObject BindingParameters(string name)
    {
        // Never expose the request binding to the page while isolation is still being set up.
        if (Isolation == RendererIsolation.Pending) throw new RendererIsolationException("CoSkin 실행 공간이 아직 준비되지 않았습니다.");
        var parameters = new JsonObject { ["name"] = name };
        if (Isolated) parameters["executionContextName"] = WorldName;
        return parameters;
    }
    private NamedPipeClientStream? pipe;
    private Task? receiveTask;
    private int disposed;
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle handle, out uint processId);
    internal async Task ConnectPipe(NativeConnection connection)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(connection.PipeName, $"^CoSkin-{connection.ProcessId}-[a-f0-9]{{32}}$"))
            throw new InvalidDataException("Codex 파이프 이름 오류");
        pipe = new NamedPipeClientStream(".", connection.PipeName, PipeDirection.InOut, PipeOptions.Asynchronous, System.Security.Principal.TokenImpersonationLevel.Anonymous);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        await pipe.ConnectAsync(deadline.Token);
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out var owner) || owner != connection.ProcessId)
            throw new InvalidDataException("Codex 파이프 소유자 오류");
        using var target = System.Diagnostics.Process.GetProcessById(connection.ProcessId);
        if (target.HasExited || target.StartTime.ToUniversalTime().Ticks != connection.Started)
            throw new InvalidDataException("Codex 프로세스 정체성 오류");
        receiveTask = ReceivePipe();
        var response = await Send("CoSkin.authenticate", new JsonObject { ["nonce"] = connection.Nonce, ["ownerPid"] = Environment.ProcessId }, TimeSpan.FromSeconds(5));
        if (response["contractVersion"]?.GetValue<int>() != 2 || response["pid"]?.GetValue<int>() != connection.ProcessId || response["ownerPid"]?.GetValue<int>() != Environment.ProcessId)
            throw new InvalidDataException("Codex 파이프 인증 오류");
        // An older native bridge announces nothing; every feature stays off.
        if (response["features"] is JsonArray features)
            Features = features.Select(feature => feature is JsonValue text && text.TryGetValue<string>(out var name) ? name : null)
                .OfType<string>().ToHashSet(StringComparer.Ordinal);
    }
    internal Task Connect(Uri uri) => Connect(uri, CancellationToken.None, TimeSpan.FromSeconds(5));
    /// <summary>Connects within <paramref name="timeout"/>; <paramref name="abort"/> cancels an attach whose generation ended.</summary>
    internal async Task Connect(Uri uri, CancellationToken abort, TimeSpan timeout)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation, abort);
        deadline.CancelAfter(timeout);
        try { await socket.ConnectAsync(uri, deadline.Token); }
        catch (OperationCanceledException) when (!abort.IsCancellationRequested && !cancellation.IsCancellationRequested)
        { throw new TimeoutException("Codex 창 연결 시간이 초과되었습니다."); }
        receiveTask = Receive();
    }
    // One malformed reply or a throwing event handler must fail only its own
    // request: this loop carries every Codex window on the pipe.
    private void Deliver(JsonObject obj)
    {
        if (obj["id"] is JsonValue id && id.TryGetValue<int>(out var requestId) && pending.TryRemove(requestId, out var completion))
        {
            if (obj["error"] is not null) completion.TrySetException(new IOException(obj["error"]!.ToJsonString()));
            else if (obj["result"] is JsonObject) completion.TrySetResult(obj);
            else completion.TrySetException(new InvalidDataException("Codex 응답 형식 오류"));
            return;
        }
        try { Event?.Invoke(obj); }
        catch (Exception error) when (error is not OutOfMemoryException) { DiagnosticLog.Record("cdp-event", error); }
    }
    private async Task ReceivePipe()
    {
        try
        {
            var header = new byte[4];
            while (!cancellation.IsCancellationRequested)
            {
                await pipe!.ReadExactlyAsync(header, cancellation);
                var length = BinaryPrimitives.ReadUInt32LittleEndian(header);
                if (length < 2 || length > 8 * 1024 * 1024) throw new InvalidDataException("파이프 응답 크기 제한");
                var message = new byte[length];
                await pipe.ReadExactlyAsync(message, cancellation);
                if (JsonNode.Parse(message) is JsonObject parsed) Deliver(parsed);
                else DiagnosticLog.Record("pipe-receive", reason: "non-object message");
            }
        }
        catch (Exception error) { if (!cancellation.IsCancellationRequested) DiagnosticLog.Record("pipe-receive", error); FailPending(error); }
        finally { stop.Cancel(); FailPending(new IOException("연결이 종료되었습니다.")); }
    }
    private async Task Receive()
    {
        try
        {
            var buffer = new byte[16384];
            while (!stop.IsCancellationRequested)
            {
                using var message = new MemoryStream();
                WebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(buffer, cancellation);
                    if (result.MessageType == WebSocketMessageType.Close)
                        return;
                    message.Write(buffer, 0, result.Count);
                    if (message.Length > 8 * 1024 * 1024)
                        throw new InvalidDataException("응답 크기 제한");
                } while (!result.EndOfMessage);
                if (JsonNode.Parse(message.ToArray()) is JsonObject parsed) Deliver(parsed);
                else DiagnosticLog.Record("cdp-receive", reason: "non-object message");
            }
        }
        catch (Exception e) { if (!stop.IsCancellationRequested) DiagnosticLog.Record("cdp-receive", e); FailPending(e); }
        finally { stop.Cancel(); FailPending(new IOException("연결이 종료되었습니다.")); }
    }
    private void FailPending(Exception error)
    {
        foreach (var entry in pending.ToArray())
            if (pending.TryRemove(entry.Key, out var completion))
                completion.TrySetException(error);
    }
    internal async Task<JsonObject> Send(string method, JsonObject? parameters = null, TimeSpan? timeout = null)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref disposed) != 0, this);
        if (parent is not null)
        {
            var reply = await parent.SendMessage("CoSkin.command", new JsonObject { ["rendererId"] = rendererId, ["method"] = method, ["parameters"] = parameters ?? new JsonObject() }, timeout);
            ObserveAttach(reply["attach"]);
            return reply["result"]!.AsObject();
        }
        return (await SendMessage(method, parameters, timeout))["result"]!.AsObject();
    }
    /// <summary>The whole reply: its result plus what the native pipe reports beside it.</summary>
    private async Task<JsonObject> SendMessage(string method, JsonObject? parameters, TimeSpan? timeout)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref disposed) != 0, this);
        var started = System.Diagnostics.Stopwatch.StartNew();
        TimeSpan Remaining()
        {
            var remaining = (timeout ?? TimeSpan.FromSeconds(30)) - started.Elapsed;
            if (remaining <= TimeSpan.Zero) throw new TimeoutException("Codex 요청 시간이 초과되었습니다.");
            return remaining;
        }
        var id = Interlocked.Increment(ref next);
        var completion = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = completion;
        var data = Encoding.UTF8.GetBytes(new JsonObject { ["id"] = id, ["method"] = method, ["params"] = parameters ?? new JsonObject() }.ToJsonString());
        if (data.Length > 8 * 1024 * 1024) { pending.TryRemove(id, out _); throw new InvalidDataException("파이프 요청 크기 제한"); }
        try
        {
            if (!await sendLock.WaitAsync(Remaining(), cancellation))
                throw new TimeoutException("Codex 전송 준비 시간이 초과되었습니다.");
            try
            {
                // Once a framed pipe write begins, finish it under the transport lifetime
                // token. Cancelling a partial frame would corrupt all windows sharing it.
                if (pipe is not null)
                {
                    var header = new byte[4];
                    BinaryPrimitives.WriteUInt32LittleEndian(header, (uint)data.Length);
                    await pipe.WriteAsync(header, cancellation);
                    await pipe.WriteAsync(data, cancellation);
                }
                else await socket.SendAsync(data, WebSocketMessageType.Text, true, cancellation);
            }
            finally { sendLock.Release(); }
            return await completion.Task.WaitAsync(Remaining(), cancellation);
        }
        finally { pending.TryRemove(id, out _); }
    }
    internal async Task<JsonNode?> Evaluate(string expression, TimeSpan? timeout = null)
    {
        JsonObject result;
        if (Isolation == RendererIsolation.Pending) throw new RendererIsolationException("CoSkin 실행 공간이 아직 준비되지 않았습니다.");
        if (!Isolated)
            result = await Send("Runtime.evaluate", new JsonObject { ["expression"] = expression, ["awaitPromise"] = true, ["returnByValue"] = true }, timeout);
        else
        {
            var started = System.Diagnostics.Stopwatch.StartNew();
            TimeSpan Left() => (timeout ?? TimeSpan.FromSeconds(30)) - started.Elapsed is var left && left > TimeSpan.Zero ? left : throw new TimeoutException("Codex 요청 시간이 초과되었습니다.");
            for (var attempt = 0; ; attempt++)
            {
                var context = await WorldContext(Left());
                try
                {
                    result = await Send("Runtime.evaluate", new JsonObject { ["expression"] = expression, ["contextId"] = context, ["awaitPromise"] = true, ["returnByValue"] = true }, Left());
                    break;
                }
                // A reload destroys the world with the page. Make a new one; the
                // renderer is then missing there, and the next probe re-injects it.
                catch (IOException error) when (attempt == 0 && !IsClosed && LostContext(error))
                {
                    if (worldContext == context) worldContext = null;
                }
            }
        }
        if (result["exceptionDetails"] is not null)
        {
            var details = result["exceptionDetails"]!.ToJsonString();
            // A document guard failed: the page navigated during a multi-step setup.
            if (details.Contains(RendererScript.DocumentChanged, StringComparison.Ordinal))
                throw new RendererDocumentChangedException();
            throw new InvalidDataException(details);
        }
        return result["result"]?["value"];
    }
    /// <summary>Evaluates in the page's own world, for the small page helper only.</summary>
    internal async Task<JsonNode?> EvaluateMainWorld(string expression, TimeSpan? timeout = null)
    {
        var result = await Send("Runtime.evaluate", new JsonObject { ["expression"] = expression, ["awaitPromise"] = true, ["returnByValue"] = true }, timeout);
        if (result["exceptionDetails"] is not null) throw new InvalidDataException(result["exceptionDetails"]!.ToJsonString());
        return result["result"]?["value"];
    }
    internal async Task<JsonObject> SetBackgroundView(bool active)
    {
        // Direct renderer debugging cannot control the owning native views.
        if (parent is null) return new JsonObject { ["supported"] = false };
        return await Send("CoSkin.backgroundView", new JsonObject { ["active"] = active }, TimeSpan.FromSeconds(5));
    }
    internal async Task<JsonNode?> Invoke(string function, JsonArray arguments, TimeSpan? timeout = null)
    {
        if (Isolation == RendererIsolation.Pending) throw new RendererIsolationException("CoSkin 실행 공간이 아직 준비되지 않았습니다.");
        var started = System.Diagnostics.Stopwatch.StartNew();
        TimeSpan Remaining()
        {
            var remaining = (timeout ?? TimeSpan.FromSeconds(30)) - started.Elapsed;
            if (remaining <= TimeSpan.Zero) throw new TimeoutException("Codex 함수 요청 시간이 초과되었습니다.");
            return remaining;
        }
        async Task AcquireFunctionLock()
        {
            if (!await functionLock.WaitAsync(Remaining(), cancellation))
                throw new TimeoutException("Codex 함수 준비 시간이 초과되었습니다.");
        }
        for (var attempt = 0; attempt < 2; attempt++)
        {
            await AcquireFunctionLock();
            string objectId;
            int? objectContext;
            try
            {
                int? context = Isolated ? await WorldContext(Remaining()) : null;
                if (windowObject is null || windowContext != context)
                {
                    var windowRequest = new JsonObject { ["expression"] = "window", ["returnByValue"] = false };
                    if (context is int world) windowRequest["contextId"] = world;
                    JsonObject window;
                    try { window = await Send("Runtime.evaluate", windowRequest, Remaining()); }
                    catch (IOException error) when (attempt == 0 && context is not null && !IsClosed && LostContext(error))
                    {
                        // The world went with a reload; the next attempt makes a new one.
                        if (worldContext == context) worldContext = null;
                        windowObject = null;
                        continue;
                    }
                    windowObject = window["result"]?["objectId"]?.GetValue<string>() ?? throw new IOException("Codex 함수 연결을 준비하지 못했습니다.");
                    windowContext = context;
                }
                objectId = windowObject;
                objectContext = windowContext;
            }
            finally { functionLock.Release(); }
            var values = new JsonArray();
            foreach (var argument in arguments) values.Add(new JsonObject { ["value"] = argument?.DeepClone() });
            JsonObject result;
            try
            {
                result = await Send("Runtime.callFunctionOn", new JsonObject {
                    ["objectId"] = objectId, ["functionDeclaration"] = function, ["arguments"] = values,
                    ["awaitPromise"] = true, ["returnByValue"] = true,
                }, Remaining());
            }
            catch (IOException error) when (attempt == 0 && !IsClosed && LostContext(error))
            {
                await AcquireFunctionLock();
                try
                {
                    if (windowObject == objectId)
                    {
                        windowObject = null;
                        // Only a lost context ends the world; a stale object ID (for
                        // example after a debugger re-attachment) does not.
                        if (!error.Message.Contains("Could not find object with given id", StringComparison.Ordinal) && worldContext == objectContext) worldContext = null;
                    }
                }
                finally { functionLock.Release(); }
                continue;
            }
            // An executed function's exception is never retried.
            if (result["exceptionDetails"] is not null) throw new InvalidDataException(result["exceptionDetails"]!.ToJsonString());
            return result["result"]?["value"];
        }
        throw new IOException("Codex 함수 연결을 복구하지 못했습니다.");
    }
    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        if (parent is not null)
        {
            parent.Event -= Forward;
            try { await parent.Send("CoSkin.detach", new JsonObject { ["rendererId"] = rendererId }, TimeSpan.FromSeconds(2)); }
            catch (Exception error) { System.Diagnostics.Debug.WriteLine(error); }
        }
        stop.Cancel();
        FailPending(new IOException("연결이 종료되었습니다."));
        pipe?.Dispose();
        socket.Dispose();
        if (receiveTask is not null) await receiveTask;
        // Sends may still be unwinding cancellation callbacks and releasing the gate.
        // These managed primitives own no native wait handle; let their last user
        // release them instead of disposing underneath an in-flight continuation.
    }
}

internal enum RendererIsolation
{
    /// <summary>Isolation was requested but is not established yet: nothing runs and no binding is exposed.</summary>
    Pending,
    /// <summary>CoSkin runs in its own world; page scripts cannot reach it.</summary>
    Isolated,
    /// <summary>The page's main world: direct connections, tests, or a debugger without isolated worlds.</summary>
    MainWorld,
}

/// <summary>Isolation could not be established yet. Window-level and retried; never a main-world fallback.</summary>
internal sealed class RendererIsolationException(string message, Exception? inner = null) : IOException(message, inner);

/// <summary>The page navigated while a setup step was guarded by its document token. The whole setup restarts.</summary>
internal sealed class RendererDocumentChangedException() : IOException("Codex 화면이 초기화 중에 바뀌었습니다.");

/// <summary>The renderer could not finish starting. Window-level: the window is retried, the connection stays.</summary>
internal sealed class RendererInitializationException(string message) : IOException(message);
