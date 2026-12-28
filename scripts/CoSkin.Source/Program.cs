using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System.Text;
// The exported project compiles directly with the regular .NET SDK.
// Use the same Roslyn parser and binder as the compiler. Never rename
// protocol fields, types, accessors, native entrypoints or serialized names.
if (args.Length != 1 || !Directory.Exists(Path.Combine(args[0], "src")))
    throw new ArgumentException("Pass a newly created source export directory.");
var dir = "src/CoSkin.Loader";
var parse = new CSharpParseOptions(LanguageVersion.CSharp14, preprocessorSymbols: new[] { "COSKIN_INTEGRATION" });
var trees = Directory.GetFiles(dir, "*.cs").Concat(Directory.GetFiles("dist/generated", "*.g.cs")).Order(StringComparer.Ordinal).Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(f), parse, f)).ToList();
var names = "System System.Collections.Generic System.IO System.Linq System.Net.Http System.Threading System.Threading.Tasks".Split(" ");
var global = CSharpSyntaxTree.ParseText(string.Join("", names.Select(x => "global using " + x + ";")), parse);
var refs = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator).Select(p => MetadataReference.CreateFromFile(p));
var c = CSharpCompilation.Create("CoSkin", trees.Append(global), refs, new CSharpCompilationOptions(OutputKind.WindowsApplication, nullableContextOptions: NullableContextOptions.Enable));
static void CheckBinding(CSharpCompilation compilation)
{
    // Regex source generators run only during the real SDK build.
    var errors = compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error && d.Id != "CS8795").ToArray();
    if (errors.Length != 0) throw new Exception(string.Join("\n", errors.Select(e => e.ToString())));
}
CheckBinding(c);
var output = Path.Combine(args[0], dir);
Directory.CreateDirectory(output);
if (Directory.GetFiles(output, "*.cs").Length != 0) throw new IOException("Destination contains C# files.");
var alias = new Dictionary<string, string>();
var files = trees.Where(x => !x.FilePath.EndsWith(".g.cs")).OrderBy(x => x.FilePath, StringComparer.Ordinal);
var rename = new Dictionary<ISymbol, string>(SymbolEqualityComparer.Default);
// A named argument is part of the calling contract, including in linked test assemblies.
var named = trees.SelectMany(tree => tree.GetRoot().DescendantNodes().OfType<NameColonSyntax>()).Select(n => n.Name.Identifier.ValueText).ToHashSet();
foreach (var file in Directory.EnumerateFiles("tests", "*.cs", SearchOption.AllDirectories).Where(p => !p.Contains(Path.DirectorySeparatorChar + "obj" + Path.DirectorySeparatorChar)))
    foreach (var m in System.Text.RegularExpressions.Regex.Matches(File.ReadAllText(file), @"\b([a-zA-Z]\w*)\s*:").Cast<System.Text.RegularExpressions.Match>())
        named.Add(m.Groups[1].Value);
var types = new Dictionary<string, string>
{
    ["JsonObject"] = "Obj",
    ["JsonArray"] = "Arr",
    ["JsonNode"] = "Node",
    ["JsonValue"] = "Val",
    ["StringComparison"] = "Cmp",
    ["StringComparer"] = "Eq",
    ["CancellationToken"] = "CT",
    ["CancellationTokenSource"] = "CTS",
    ["OperationCanceledException"] = "Canceled",
    ["UnauthorizedAccessException"] = "Denied",
    ["ArgumentOutOfRangeException"] = "OutOfRange",
    ["IOException"] = "IOErr",
    ["InvalidOperationException"] = "InvalidOp",
    ["FileNotFoundException"] = "MissingFile",
    ["Exception"] = "Err",
    ["TimeSpan"] = "SpanT",
    ["Directory"] = "Dir",
    ["FileStream"] = "FS",
    ["FileAttributes"] = "Attr",
    ["DateTimeOffset"] = "Stamp",
    ["JsonContract"] = "Json",
    ["RendererMethod"] = "MethodId",
    ["TaskCompletionSource"] = "Completion",
    ["RendererScript"] = "Script",
    ["RendererQuery"] = "QueryId",
    ["RendererGlobal"] = "Globals",
    ["RuntimePreferences"] = "Prefs",
    ["AppCompatibilityStore"] = "CompatStore",
    ["RendererInvocation"] = "InvokeCall",
    ["RuntimePreferenceStore"] = "PrefStore",
    ["RendererEvent"] = "RenderEvent",
    ["MediaLimits"] = "SizeLimit"
};
foreach (var tree in files)
{
    var sm = c.GetSemanticModel(tree);
    var root = tree.GetRoot();
    var tokens = root.DescendantTokens().ToArray();
    // Work per syntax tree to avoid renaming partial classes across projects.
    var symbols = new Dictionary<int, ISymbol>();
    var banned = new HashSet<ISymbol>(SymbolEqualityComparer.Default);
    var owner = new Dictionary<ISymbol, SyntaxNode>(SymbolEqualityComparer.Default);
    var occupied = new Dictionary<SyntaxNode, HashSet<string>>();
    var aliases = new Dictionary<int, string>();
    var frequencies = new Dictionary<ISymbol, int>(SymbolEqualityComparer.Default);
    var namesInFile = tokens.Where(t => t.IsKind(SyntaxKind.IdentifierToken)).Select(t => t.ValueText).ToHashSet();
    foreach (var t in tokens.Where(t => t.IsKind(SyntaxKind.IdentifierToken)))
    {
        var n = t.Parent!;
        ISymbol? s = n is IdentifierNameSyntax or GenericNameSyntax ? sm.GetSymbolInfo(n).Symbol : sm.GetDeclaredSymbol(n);
        if (s == null && n is IdentifierNameSyntax id && sm.GetSymbolInfo(id).CandidateSymbols.Length == 1)
            s = sm.GetSymbolInfo(id).CandidateSymbols[0];
        if (s is INamedTypeSymbol type && n is IdentifierNameSyntax name && type.Arity == 0 && name.Identifier.Text != "var"
          && n.Parent is not QualifiedNameSyntax && n.Parent is not AliasQualifiedNameSyntax
          && !(n.Parent is MemberAccessExpressionSyntax member && member.Name == n)
          && types.TryGetValue(t.Text, out var abbr) && type.Name == t.Text)
        {
            alias[abbr] = type.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat).TrimEnd('?');
            aliases[t.SpanStart] = abbr;
        }
        if (s is IMethodSymbol)
            s = s.OriginalDefinition;
        if (s is not (ILocalSymbol or IParameterSymbol or IRangeVariableSymbol) && s is not { DeclaredAccessibility: Accessibility.Private, Kind: SymbolKind.Field or SymbolKind.Method })
            continue;
        if (s is IMethodSymbol { MethodKind: not MethodKind.Ordinary } || s.IsExtern || s.IsImplicitlyDeclared || s.Name != t.ValueText)
            continue;
        if (s.DeclaringSyntaxReferences.Length != 1 || s.DeclaringSyntaxReferences[0].SyntaxTree != tree || s.Name.Length <= 1)
            continue;
        if (s is IMethodSymbol { IsPartialDefinition: true } || s is IParameterSymbol { ContainingSymbol.IsExtern: true })
            continue;
        var decl = s.DeclaringSyntaxReferences[0].GetSyntax();
        // An indexer declares a property parameter, but the accessor refers to a distinct symbol.
        if (s is IParameterSymbol p && (decl.Parent?.Parent is TypeDeclarationSyntax or DelegateDeclarationSyntax or IndexerDeclarationSyntax || p.ContainingSymbol is IMethodSymbol m && (m.IsOverride || m.MethodKind is MethodKind.DelegateInvoke || m.PartialImplementationPart != null)
          || named.Contains(s.Name) && (p.ContainingSymbol.DeclaredAccessibility != Accessibility.Private || p.ContainingType.DeclaringSyntaxReferences.Length > 1)))
            continue;
        if (s is IFieldSymbol or IMethodSymbol)
        {
            if (s.ContainingType!.DeclaringSyntaxReferences.Length != 1 || s.ContainingType.TypeKind == TypeKind.Struct)
                continue;
        }
        // These constructs infer a string/property name from the expression.
        if (n.Ancestors().OfType<InvocationExpressionSyntax>().Any(inv => inv.Expression.ToString() == "nameof") ||
          n.Parent is NameColonSyntax || n.AncestorsAndSelf().OfType<AnonymousObjectMemberDeclaratorSyntax>().Any(a => a.NameEquals is null)
          || n.Parent is ArgumentSyntax { Parent: TupleExpressionSyntax })
            banned.Add(s);
        SyntaxNode? scope = s is IFieldSymbol or IMethodSymbol ? decl.Ancestors().OfType<TypeDeclarationSyntax>().LastOrDefault() :
          decl.Ancestors().LastOrDefault(x => x is BaseMethodDeclarationSyntax or BasePropertyDeclarationSyntax or FieldDeclarationSyntax);
        if (scope is null)
            continue;
        symbols.Add(t.SpanStart, s);
        owner[s] = scope;
        frequencies[s] = frequencies.GetValueOrDefault(s) + 1;
    }
    foreach (var s in frequencies.Keys.OrderByDescending(s => frequencies[s]))
    {
        if (banned.Contains(s))
            continue;
        var scope = owner[s];
        if (!occupied.TryGetValue(scope, out var used))
        {
            occupied[scope] = used = scope.DescendantTokens().Where(t => t.IsKind(SyntaxKind.IdentifierToken)).Select(t => t.ValueText).ToHashSet();
            used.UnionWith(alias.Keys);
        }
        // Upper case for private members, lower case for locals. A new name must
        // not shadow any existing reference within its enclosing scope.
        var caps = s is IFieldSymbol or IMethodSymbol;
        const string letters = "abcdefghijklmnopqrstuvwxyz";
        for (int i = 0; i < 3400; i++)
        {
            string candidate = caps ? ((char)('A' + i % 26)).ToString() : letters[i % 26].ToString();
            if (i >= 26)
                candidate += ((i / 26 - 1)).ToString();
            if (candidate.Length >= s.Name.Length)
                break;
            if (!used.Add(candidate))
                continue;
            if (caps && namesInFile.Contains(candidate))
                continue;
            rename[s] = candidate;
            break;
        }
    }
    var code = new StringBuilder();
    var len = 0;
    void Line()
    {
        if (len != 0)
        {
            code.Append('\n');
            len = 0;
        }
    }
    void Trivia(SyntaxTriviaList tr)
    {
        foreach (var v in tr.Where(v => v.IsDirective))
        {
            Line();
            code.AppendLine(v.ToString().Trim());
        }
    }
    foreach (var t in tokens)
    {
        Trivia(t.LeadingTrivia);
        var value = t.Text;
        if (t.IsKind(SyntaxKind.EqualsToken) && t.Parent is EqualsValueClauseSyntax && t.Parent.Ancestors().OfType<FieldDeclarationSyntax>().Any(x => x.Modifiers.Any(SyntaxKind.ConstKeyword)))
            value = " = ";
        if (t.IsKind(SyntaxKind.PrivateKeyword) && t.Parent is MemberDeclarationSyntax decl && !decl.Modifiers.Any(SyntaxKind.PartialKeyword) && !decl.Modifiers.Any(SyntaxKind.ProtectedKeyword)
          || t.IsKind(SyntaxKind.InternalKeyword) && t.Parent?.Parent is BaseNamespaceDeclarationSyntax)
            continue;
        if (aliases.TryGetValue(t.SpanStart, out var type))
            value = type;
        else if (symbols.TryGetValue(t.SpanStart, out var symbol) && rename.TryGetValue(symbol, out var shortName))
            value = shortName;
        if (value.Length > 0)
        {
            if (len >= 92 && (code[^1] is ';' or '}' or '{' or ',') && !t.Parent!.AncestorsAndSelf().Any(n => n is InterpolatedStringExpressionSyntax))
                Line();
            if (len > 0 && t.Parent is not InterpolatedStringTextSyntax && t.Parent is not InterpolatedStringExpressionSyntax && NeedsSpace(code[^1], value[0]))
            {
                code.Append(' ');
                len++;
            }
            code.Append(value);
            len += value.Length;
        }
        Trivia(t.TrailingTrivia);
    }
    Line();
    var result = code.ToString().Replace("\r\n", "\n");
    var fileName = Path.GetFileName(tree.FilePath);
    // The reparse must retain the complete syntax including integration-only branches.
    var newRoot = CSharpSyntaxTree.ParseText(result, parse).GetRoot();
    if (newRoot.ContainsDiagnostics && newRoot.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error))
        throw new Exception("Reparse failed in " + fileName);
    var sourceSyntax = root.DescendantNodes().Select(n => n.RawKind);
    var compactSyntax = newRoot.DescendantNodes().Select(n => n.RawKind);
    if (!sourceSyntax.SequenceEqual(compactSyntax))
        throw new Exception("Changed syntax in " + fileName);
    static IEnumerable<string> Literals(SyntaxNode node) => node.DescendantTokens()
      .Where(t => t.Parent is LiteralExpressionSyntax or InterpolatedStringTextSyntax).Select(t => t.Text);
    if (!Literals(root).SequenceEqual(Literals(newRoot)))
        throw new Exception("Changed literal in " + fileName);
    File.WriteAllText(Path.Combine(output, fileName), result);
}
foreach (var site in alias.GroupBy(pair => pair.Value.StartsWith("global::CoSkin.") ? c.GetTypeByMetadataName(pair.Value.Substring(8))!.Locations.First(x => x.IsInSource).SourceTree!.FilePath : "Validation.cs"))
{
    var first = Path.Combine(output, Path.GetFileName(site.Key));
    if (first.EndsWith(".g.cs"))
        first = Path.Combine(output, site.Key.EndsWith("Protocol.g.cs") ? "MediaLimits.cs" : "AppCompatibilityStore.cs");
    string head = string.Join("\n", site.Select(pair => $"global using {pair.Key}={pair.Value};")) + "\n";
    File.WriteAllText(first, head + File.ReadAllText(first));
}
// A renamed reference may still parse but no longer bind. Check the final
// files with all aliases present and the same generated protocol as the input.
var exported = files.Select(tree =>
{
    var path = Path.Combine(output, Path.GetFileName(tree.FilePath));
    return CSharpSyntaxTree.ParseText(File.ReadAllText(path), parse, path);
});
CheckBinding(c.RemoveSyntaxTrees(files).AddSyntaxTrees(exported));
Console.WriteLine($"C# syntax and binding verified for {files.Count()} files, {rename.Count} shortened symbols and {alias.Count} type aliases.");
static bool NeedsSpace(char a, char b)
{
    static bool Letter(char k) => char.IsLetterOrDigit(k) || k == '_';
    return Letter(a) && Letter(b) || a == b && "+-?&|<>*/".Contains(a) || (a == '>' || a == '<') && b == '=' || a == '/' && b == '*';
}
