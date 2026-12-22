using System.Runtime.CompilerServices;

namespace Bytelog.Api.Extensions;

/// <summary>
/// Every regular expression without a timeout of its own (plugins' JSON Schema "pattern"s above
/// all) gives up after <see cref="Limit"/> instead of hanging a request (ReDoS). Set when the
/// assembly loads, before any Regex reads the default (it is read once per process).
/// </summary>
internal static class RegexTimeout
{
    public static readonly TimeSpan Limit = TimeSpan.FromMilliseconds(250);

    [ModuleInitializer]
    internal static void Init() => AppContext.SetData("REGEX_DEFAULT_MATCH_TIMEOUT", Limit);
}
