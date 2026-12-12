namespace CoSkin;

internal static class MediaLimits
{
    internal const long ImageBytes = ProtocolLimits.ImageBytes;
    internal const long VideoBytes = ProtocolLimits.VideoBytes;
    internal static long Bytes(string mime) => mime is "video/mp4" or "video/webm" ? VideoBytes : ImageBytes;
}
