using System.Text.Json.Nodes;
namespace CoSkin;

internal sealed class NativeRendererSession : IAsyncDisposable
{
    internal string BackendId { get; } = Guid.NewGuid().ToString("N");
    internal Cdp Main { get; } = new();
    private bool connected;
    internal async Task Initialize(NativeConnection connection)
    {
        await Main.ConnectPipe(connection);
        connected = true;
    }
    internal async Task<JsonArray> List() => (await Main.Send("CoSkin.list"))["targets"]!.AsArray();
    /// <summary>
    /// The window whose request is being handled on this async flow. Media it
    /// registers belongs to that window: only its media proxy may serve the token,
    /// and the registration ends when its debugger session does.
    /// </summary>
    internal static readonly AsyncLocal<int?> Requester = new();
    internal Task<JsonObject> OpenMedia(string path, string mime, long length, string hash)
    {
        var parameters = new JsonObject { ["path"] = path, ["mime"] = mime, ["length"] = length, ["hash"] = hash };
        // An older native bridge rejects unknown fields; it gets the previous request.
        if (Requester.Value is int renderer && Main.Features.Contains("media-owner")) parameters["rendererId"] = renderer;
        return Main.Send("CoSkin.media.register", parameters);
    }
    internal async Task ReleaseMedia(string token) => _ = await Main.Send("CoSkin.media.release", new JsonObject { ["token"] = token });
    public async ValueTask DisposeAsync()
    {
        try
        {
            if (connected) await Main.Send("CoSkin.dispose", timeout: TimeSpan.FromSeconds(2));
        }
        catch (Exception error) { Console.Error.WriteLine("Codex 연결 모듈 정리: " + error.Message); }
        await Main.DisposeAsync();
    }
}
