using System.Text.Json;
using System.Text.Json.Nodes;

namespace CoSkin;

internal sealed partial class RendererMethod
{
    /// <summary>Binds JSON arguments; their count and kinds are checked when the call is encoded.</summary>
    internal RendererInvocation With(params JsonNode?[] arguments) => new(this, arguments);
}

/// <summary>
/// One call of a renderer method. By default a missing controller skips the call
/// (optional chaining, result undefined); <see cref="Required"/> makes it throw in the page.
/// </summary>
internal readonly record struct RendererInvocation(RendererMethod Method, IReadOnlyList<JsonNode?> Arguments,
    bool RequireController = false, bool HasFallback = false, JsonNode? Fallback = null)
{
    internal RendererInvocation Required() => this with { RequireController = true };
    /// <summary>Uses <paramref name="fallback"/> when the call yields null or undefined (JavaScript <c>??</c>).</summary>
    internal RendererInvocation OrElse(JsonNode? fallback) => this with { HasFallback = true, Fallback = fallback };
    public static implicit operator RendererInvocation(RendererMethod method) => new(method, []);
    public override string ToString() => RendererScript.Expression(this);
}

/// <summary>
/// The only producer of host-to-renderer expressions. Every host value is JSON-encoded;
/// method names, globals and queries come from protocol/protocol.json.
/// </summary>
internal sealed class RendererScript
{
    private const string Controller = "window.__coskin";
    private readonly List<string> statements = [];
    internal bool IsEmpty => statements.Count == 0;

    internal RendererScript Set(RendererGlobal global, JsonNode? value)
    {
        statements.Add("window." + global.Name + "=" + Literal(value));
        return this;
    }
    /// <summary>Overwrites a field of a live controller; nothing happens when there is none.</summary>
    internal RendererScript SetField(RendererField field, JsonNode? value)
    {
        statements.Add("if(" + Controller + ")" + Controller + "." + field.Name + "=" + Literal(value));
        return this;
    }
    internal RendererScript Call(RendererInvocation call)
    {
        statements.Add(Expression(call));
        return this;
    }
    internal RendererScript Query(RendererQuery query)
    {
        statements.Add(query.Expression);
        return this;
    }
    /// <summary>The marker a failed <see cref="Guard"/> throws; the host restarts the window's setup.</summary>
    internal const string DocumentChanged = "coskin-document-changed";
    /// <summary>
    /// Stops the script before any later statement runs unless the page is still
    /// the document <paramref name="document"/> identifies. A setup step evaluated
    /// after a navigation therefore has no effect on the new document.
    /// </summary>
    internal RendererScript Guard(string document)
    {
        statements.Add("if(window." + RendererGlobal.Document.Name + "!==" + Literal(JsonValue.Create(document)) + ")throw new Error(\"" + DocumentChanged + "\")");
        return this;
    }
    /// <summary>Sets <paramref name="global"/> only when the page has no value yet and returns the value it keeps.</summary>
    internal RendererScript Claim(RendererGlobal global, JsonNode? value)
    {
        statements.Add("(window." + global.Name + "??=" + Literal(value) + ")");
        return this;
    }
    /// <summary>Statements joined in order; the page returns the last statement's value.</summary>
    internal string Build()
    {
        if (statements.Count == 0) throw new InvalidOperationException("빈 렌더러 스크립트입니다.");
        return string.Join(";", statements);
    }
    public override string ToString() => statements.Count == 0 ? "" : Build();

    /// <summary>A JavaScript expression equal to <c>JSON.parse</c> of a JSON value. The default
    /// encoder escapes HTML-significant and non-ASCII characters. JSON text is a valid object
    /// literal with one exception: a literal <c>"__proto__"</c> key sets the prototype instead
    /// of a property. Values with such a key are passed through <c>JSON.parse</c>, which keeps
    /// it as an own property; every other value stays a plain literal.</summary>
    internal static string Literal(JsonNode? value)
    {
        var json = value?.ToJsonString() ?? "null";
        return HasProtoKey(value) ? "JSON.parse(" + JsonValue.Create(json).ToJsonString() + ")" : json;
    }
    private static bool HasProtoKey(JsonNode? node) => node switch
    {
        JsonObject value => value.Any(property => property.Key == "__proto__" || HasProtoKey(property.Value)),
        JsonArray items => items.Any(HasProtoKey),
        _ => false,
    };

    internal static string Expression(RendererInvocation call)
    {
        var method = call.Method ?? throw new ArgumentNullException(nameof(call));
        var arguments = call.Arguments ?? [];
        CheckArguments(method, arguments);
        var list = "(" + string.Join(",", arguments.Select(Literal)) + ")";
        string expression;
        if (method.Target == RendererMethodTarget.Page)
        {
            var function = "window." + method.Path[0];
            expression = method.Guarded ? "(typeof " + function + "===\"function\"?" + function + list + ":undefined)" : function + list;
        }
        else
        {
            var separator = call.RequireController ? "." : "?.";
            expression = Controller + separator + string.Join(separator, method.Path) + (method.OptionalMember ? "?." : "") + list;
        }
        return call.HasFallback ? "(" + expression + " ?? " + Literal(call.Fallback) + ")" : expression;
    }

    private static void CheckArguments(RendererMethod method, IReadOnlyList<JsonNode?> arguments)
    {
        if (arguments.Count != method.Arguments.Count)
            throw new ArgumentException($"{method.Name}: 인수 {method.Arguments.Count}개가 필요합니다.");
        for (var index = 0; index < arguments.Count; index++)
        {
            var value = arguments[index];
            var valid = method.Arguments[index] switch
            {
                RendererArgKind.Object => value is JsonObject,
                RendererArgKind.NullableObject => value is null or JsonObject,
                RendererArgKind.Boolean => value is JsonValue && value.GetValueKind() is JsonValueKind.True or JsonValueKind.False,
                RendererArgKind.String => value is JsonValue && value.GetValueKind() == JsonValueKind.String,
                _ => true,
            };
            if (!valid) throw new ArgumentException($"{method.Name}: {index + 1}번째 인수는 {method.Arguments[index]} 형식이어야 합니다.");
        }
    }
}

internal static class RendererCalls
{
    internal static Task<JsonNode?> Call(this Cdp window, RendererInvocation call, TimeSpan? timeout = null) =>
        window.Evaluate(RendererScript.Expression(call), timeout);
    internal static Task<JsonNode?> Run(this Cdp window, RendererScript script, TimeSpan? timeout = null) =>
        window.Evaluate(script.Build(), timeout);
    internal static Task<JsonNode?> Query(this Cdp window, RendererQuery query, TimeSpan? timeout = null) =>
        window.Evaluate(query.Expression, timeout);
    /// <summary>Evaluates the renderer bundle itself. It installs the page functions and starts the controller.</summary>
    internal static Task<JsonNode?> InjectBundle(this Cdp window, string bundle, TimeSpan timeout) =>
        window.Evaluate(bundle, timeout);
    /// <summary>The bundle, evaluated only while the page is still <paramref name="document"/>.</summary>
    internal static Task<JsonNode?> InjectBundle(this Cdp window, string bundle, string document, TimeSpan timeout) =>
        window.Evaluate(new RendererScript().Guard(document).Build() + ";\n" + bundle, timeout);
    /// <summary>True only for a JSON <c>true</c>; null, undefined and other values are false.</summary>
    internal static bool IsTrue(JsonNode? value) => value is JsonValue json && json.TryGetValue<bool>(out var flag) && flag;
    /// <summary>False only for a JSON <c>false</c>.</summary>
    internal static bool IsFalse(JsonNode? value) => value is JsonValue json && json.TryGetValue<bool>(out var flag) && !flag;
}
