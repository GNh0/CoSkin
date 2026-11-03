using System.Text.RegularExpressions;
namespace CoSkin;

internal readonly record struct StableVersion(int Major, int Minor, int Patch) : IComparable<StableVersion>
{
    internal static StableVersion Parse(string text)
    {
        if (!Regex.IsMatch(text, @"^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$"))
            throw new InvalidDataException("안정 버전 형식이 올바르지 않습니다.");
        var parts = text.Split('.').Select(int.Parse).ToArray();
        return new(parts[0], parts[1], parts[2]);
    }
    public int CompareTo(StableVersion other)
    {
        var major = Major.CompareTo(other.Major);
        if (major != 0)
            return major;
        var minor = Minor.CompareTo(other.Minor);
        return minor != 0 ? minor : Patch.CompareTo(other.Patch);
    }
    public override string ToString() => $"{Major}.{Minor}.{Patch}";
}

