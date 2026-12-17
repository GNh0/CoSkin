using System.Collections.Concurrent;
using System.Text.Json;

namespace CoSkin;

/// <summary>
/// Renderer requests run on the thread pool with bounded concurrency. Requests
/// that change state (library writes, drafts, settings, window changes) keep
/// their arrival order per window: a later save cannot overtake an earlier one.
/// Reads, transfers and media requests do not wait for them, so a long apply
/// never stalls the chunk reads its own preparation needs. Arrival order is
/// fixed on the connection's receive loop; parsing happens on the pool.
/// </summary>
internal sealed class RendererRequestQueue
{
    /// <summary>Most requests accepted and not finished; beyond it a request is dropped and its renderer times out.</summary>
    internal const int MaxPending = 256;
    private static readonly HashSet<string> OrderedKinds = new(StringComparer.Ordinal) { "write", "draft", "settings", "window" };
    private readonly SemaphoreSlim reads;
    private readonly SemaphoreSlim mutations;
    private readonly object sync = new();
    private readonly Dictionary<string, Task> lanes = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<long, Task> running = new();
    private long next;
    private int pending;

    internal RendererRequestQueue(int readConcurrency = 16, int mutationConcurrency = 4)
    {
        reads = new SemaphoreSlim(readConcurrency, readConcurrency);
        mutations = new SemaphoreSlim(mutationConcurrency, mutationConcurrency);
    }

    /// <summary>Requests accepted and not yet finished.</summary>
    internal int Pending => Volatile.Read(ref pending);
    /// <summary>Every accepted request still running or waiting; shutdown waits for these briefly.</summary>
    internal Task[] Running => running.Values.ToArray();

    /// <summary>Whether a request kind changes state and therefore keeps its window's order.</summary>
    internal static bool IsOrdered(string? operation) =>
        operation is not null && RendererRequests.Operations.TryGetValue(operation, out var kind) && OrderedKinds.Contains(kind);

    /// <summary>The request's <c>op</c>, read without building the whole document; null when it has none.</summary>
    internal static string? Operation(string payload)
    {
        try
        {
            var reader = new Utf8JsonReader(System.Text.Encoding.UTF8.GetBytes(payload));
            if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject) return null;
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                var isOperation = reader.ValueTextEquals("op");
                if (!reader.Read()) return null;
                if (isOperation) return reader.TokenType == JsonTokenType.String ? reader.GetString() : null;
                reader.Skip();
            }
        }
        catch (JsonException) { }
        return null;
    }

    /// <summary>
    /// Accepts a request in arrival order. Call it from the receive loop, in the
    /// order requests arrive. False: the queue is full and the request is dropped.
    /// </summary>
    internal bool Enqueue(string lane, string payload, Func<Task> execute)
    {
        if (Interlocked.Increment(ref pending) > MaxPending)
        {
            Interlocked.Decrement(ref pending);
            DiagnosticLog.Record("renderer-request-overflow", reason: "pending=" + MaxPending);
            return false;
        }
        var classified = Task.Run(() => IsOrdered(Operation(payload)));
        Task tail;
        lock (sync)
        {
            var previous = lanes.GetValueOrDefault(lane) ?? Task.CompletedTask;
            tail = Ordered(previous, classified, execute);
            lanes[lane] = tail;
        }
        Track(tail, finishesRequest: false);
        _ = tail.ContinueWith(_ =>
        {
            lock (sync)
                if (lanes.TryGetValue(lane, out var current) && ReferenceEquals(current, tail)) lanes.Remove(lane);
        }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        return true;
    }

    // The lane's tail completes once every earlier ordered request of the window
    // has finished. A read starts as soon as it is classified and never holds the
    // tail; an ordered request waits for the tail and holds it until it finishes.
    private async Task Ordered(Task previous, Task<bool> classified, Func<Task> execute)
    {
        bool ordered;
        try { ordered = await classified; }
        catch (Exception) { ordered = false; } // An unreadable request is rejected by its handler; it changes nothing.
        if (!ordered)
        {
            Track(Run(reads, execute), finishesRequest: true);
            await previous;
            return;
        }
        await previous;
        var mutation = Run(mutations, execute);
        Track(mutation, finishesRequest: true);
        await mutation;
    }

    private void Track(Task task, bool finishesRequest)
    {
        var number = Interlocked.Increment(ref next);
        running[number] = task;
        _ = task.ContinueWith(_ =>
        {
            running.TryRemove(number, out var _);
            if (finishesRequest) Interlocked.Decrement(ref pending);
        }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
    }

    private static async Task Run(SemaphoreSlim gate, Func<Task> execute)
    {
        await gate.WaitAsync();
        try { await execute(); }
        catch (Exception error) { DiagnosticLog.Record("renderer-request-unhandled", error); }
        finally { gate.Release(); }
    }
}
