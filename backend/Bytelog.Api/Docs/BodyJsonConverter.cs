using System.Text.Json;
using System.Text.Json.Serialization;

namespace Bytelog.Api.Docs;

/// <summary>
/// Reads an entry's body as a string: a JSON string as it is, or a JSON object or array (a document
/// sent as itself rather than as its JSON text) as its raw JSON text. Writes a string.
/// </summary>
public sealed class BodyJsonConverter : JsonConverter<string?>
{
    public override bool HandleNull => true;

    public override string? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.Null:
                return null;
            case JsonTokenType.String:
                return reader.GetString();
            case JsonTokenType.StartObject:
            case JsonTokenType.StartArray:
                using (var doc = JsonDocument.ParseValue(ref reader))
                    return doc.RootElement.GetRawText();
            default:
                throw new JsonException("The body must be a string or a document.");
        }
    }

    public override void Write(Utf8JsonWriter writer, string? value, JsonSerializerOptions options)
    {
        if (value is null) writer.WriteNullValue();
        else writer.WriteStringValue(value);
    }
}
