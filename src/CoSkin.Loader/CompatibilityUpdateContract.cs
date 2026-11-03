using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace CoSkin;

internal sealed record TrustedCompatibilityUpdate(long Revision, StableVersion MinimumEngine, JsonObject[] Patches, byte[] Envelope)
{
    internal JsonObject? Select(string appVersion)
    {
        var applicable = Patches.Where(patch => AppCompatibilityStore.Supports(patch, appVersion)).ToArray();
        if (applicable.Length > 1) throw new InvalidDataException("앱 호환 수정의 버전 범위가 겹칩니다.");
        return applicable.SingleOrDefault()?.DeepClone().AsObject();
    }
}

/// <summary>Only bounded, signed data is accepted. Core releases use a different signing domain.</summary>
internal static class CompatibilityUpdateContract
{
    internal const int MaximumEnvelopeBytes = 96 * 1024;
    internal static string Canonical(long revision, string minimumEngine, int bytes, string hash) =>
        $"coskin-app-compatibility-v1\n{revision}\n{minimumEngine}\n{bytes}\n{hash}\n";
    internal static TrustedCompatibilityUpdate Verify(byte[] bytes, byte[] publisherKey)
    {
        try { return VerifyCore(bytes, publisherKey); }
        catch (Exception error) when (error is FormatException or InvalidOperationException or CryptographicException or ArgumentException)
        { throw new InvalidDataException("화면 호환 수정의 서명 또는 데이터 형식 오류", error); }
    }
    private static TrustedCompatibilityUpdate VerifyCore(byte[] bytes, byte[] publisherKey)
    {
        var envelope = JsonContract.Read(bytes, MaximumEnvelopeBytes);
        JsonContract.Fields(envelope, "formatVersion", "revision", "minimumEngineVersion", "bytes", "sha256", "payload", "signature");
        var revision = envelope["revision"]?.GetValue<long>() ?? 0;
        if (envelope["formatVersion"]?.GetValue<int>() != 1 || revision is < 1 or > 9007199254740991)
            throw new InvalidDataException("화면 호환 수정 버전 오류");
        var minimum = JsonContract.String(envelope, "minimumEngineVersion");
        var minimumEngine = StableVersion.Parse(minimum);
        var size = envelope["bytes"]?.GetValue<int>() ?? 0;
        if (size is < 2 or > AppCompatibilityStore.MaximumBytes) throw new InvalidDataException("화면 호환 수정 크기 제한");
        var hash = JsonContract.String(envelope, "sha256");
        if (!Regex.IsMatch(hash, "^[a-f0-9]{64}$", RegexOptions.CultureInvariant | RegexOptions.NonBacktracking))
            throw new InvalidDataException("화면 호환 수정 해시 형식 오류");
        var payload = Convert.FromBase64String(JsonContract.String(envelope, "payload"));
        if (payload.Length != size || Convert.ToHexString(SHA256.HashData(payload)).ToLowerInvariant() != hash)
            throw new InvalidDataException("화면 호환 수정의 데이터 무결성 오류");
        var signature = Convert.FromBase64String(JsonContract.String(envelope, "signature"));
        using var publisher = ECDsa.Create();
        publisher.ImportSubjectPublicKeyInfo(publisherKey, out var consumed);
        if (consumed != publisherKey.Length || publisher.KeySize != 256 || signature.Length != 64 ||
            !publisher.VerifyData(Encoding.UTF8.GetBytes(Canonical(revision, minimum, size, hash)), signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
            throw new InvalidDataException("화면 호환 수정의 게시자 서명을 확인하지 못했습니다.");
        var catalog = JsonContract.Read(payload, AppCompatibilityStore.MaximumBytes);
        JsonContract.Fields(catalog, "formatVersion", "patches");
        if (catalog["formatVersion"]?.GetValue<int>() != 1 || catalog["patches"] is not JsonArray patches || patches.Count > 16)
            throw new InvalidDataException("화면 호환 수정 목록 형식 오류");
        var policies = patches.Select(node => AppCompatibilityStore.Validate(node as JsonObject ?? throw new InvalidDataException("화면 호환 수정 규칙 오류"))).ToArray();
        if (policies.Select(policy => policy["id"]!.GetValue<string>()).Distinct(StringComparer.Ordinal).Count() != policies.Length)
            throw new InvalidDataException("중복된 화면 호환 수정 ID");
        return new(revision, minimumEngine, policies, bytes.ToArray());
    }
}
