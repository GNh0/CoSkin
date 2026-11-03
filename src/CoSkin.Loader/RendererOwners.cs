namespace CoSkin;

/// <summary>Only host-confirmed controllers may issue requests. A late request cannot activate an old epoch.</summary>
internal sealed class RendererOwners(Func<string, Task> release)
{
    private readonly object sync = new();
    private readonly Dictionary<string, string> owners = new(StringComparer.Ordinal);
    internal async Task Register(string target, string epoch)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(epoch, "^[a-f0-9]{32}$")) throw new InvalidDataException("화면 요청 세대 오류");
        string? previous;
        lock (sync)
        {
            owners.TryGetValue(target, out previous);
            owners[target] = epoch;
        }
        if (previous is not null && previous != epoch) await release(previous);
    }
    internal bool Accepts(string target, string requestId)
    {
        var separator = requestId.IndexOf(':');
        lock (sync) return separator == 32 && owners.TryGetValue(target, out var epoch) && requestId[..separator] == epoch;
    }
    internal async Task Forget(string target)
    {
        string? owner;
        lock (sync) owners.Remove(target, out owner);
        if (owner is not null) await release(owner);
    }
    internal async Task Clear()
    {
        string[] targets;
        lock (sync) targets = owners.Keys.ToArray();
        foreach (var target in targets) await Forget(target);
    }
}
