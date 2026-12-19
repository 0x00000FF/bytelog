using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Auth;

/// <summary>
/// What a browser reports about itself at sign-in (screen, time zone, languages, hardware, WebGL,
/// canvas and audio hashes, client hints…). Stored as sent, within limits; the hash is over the
/// canonical JSON (keys sorted), so the same browser gives the same hash.
/// </summary>
public static class Fingerprint
{
    public const int MaxBytes = 16 * 1024;
    private const int MaxDepth = 6;

    /// <summary>The signals as a JSON object, or null when absent, not an object, too big or too deep.</summary>
    public static JsonObject? Sanitize(JsonElement? input)
    {
        if (input is not { ValueKind: JsonValueKind.Object } e) return null;
        var raw = e.GetRawText();
        if (Encoding.UTF8.GetByteCount(raw) > MaxBytes) return null;
        try
        {
            var node = JsonNode.Parse(raw, documentOptions: new JsonDocumentOptions { MaxDepth = MaxDepth });
            return node as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static string Hash(JsonObject signals) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Canonical(signals)))).ToLowerInvariant();

    public static string Canonical(JsonNode? node) => node switch
    {
        JsonObject o => "{" + string.Join(",", o.OrderBy(p => p.Key, StringComparer.Ordinal)
            .Select(p => JsonSerializer.Serialize(p.Key) + ":" + Canonical(p.Value))) + "}",
        JsonArray a => "[" + string.Join(",", a.Select(Canonical)) + "]",
        null => "null",
        _ => node.ToJsonString(),
    };
}
