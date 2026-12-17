namespace CoSkin;

internal static class MediaLimits
{
    internal const long ImageBytes = ProtocolLimits.ImageBytes;
    internal const long VideoBytes = ProtocolLimits.VideoBytes;
    internal static long Bytes(string mime) => mime is "video/mp4" or "video/webm" ? VideoBytes : ImageBytes;

    /// <summary>How many requests may hold a whole media file in memory, decode it in a renderer,
    /// or keep an extracted package on disk at once. Each slot can hold up to
    /// <see cref="VideoBytes"/> in memory and <see cref="ProtocolLimits.ExpandedBytes"/> on disk.</summary>
    internal const int HeavyWorkSlots = 2;
    private static readonly SemaphoreSlim heavyWork = new(HeavyWorkSlots, HeavyWorkSlots);

    /// <summary>Waits for a heavy-work slot; dispose the result to return it. Code that holds the
    /// library lock must never wait here: a slot holder may itself be waiting for that lock.</summary>
    internal static async Task<IDisposable> EnterHeavyWork(CancellationToken cancellationToken = default)
    {
        await heavyWork.WaitAsync(cancellationToken);
        return new Slot();
    }
    /// <inheritdoc cref="EnterHeavyWork"/>
    internal static IDisposable EnterHeavyWorkSync()
    {
        heavyWork.Wait();
        return new Slot();
    }
    internal static int HeavyWorkAvailable => heavyWork.CurrentCount;
    private sealed class Slot : IDisposable
    {
        private int released;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) == 0) heavyWork.Release();
        }
    }
}
