global using System.Text.Json.Nodes;
global using System.Runtime.InteropServices;
global using System.Diagnostics;
global using System.Text;
global using System.Text.RegularExpressions;
global using System.Security.Cryptography;
global using System.Collections.Concurrent;
global using System.Text.Json;
global using static CoSkin.Validation;

namespace CoSkin;

internal static class Validation
{
    internal static InvalidDataException Invalid() => new();
    internal static InvalidDataException Invalid(string message, Exception? cause = null) => new(message, cause);
}
