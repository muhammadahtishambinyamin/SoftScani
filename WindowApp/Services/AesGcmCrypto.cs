using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SoftScani.PrintAgent.Services;

public sealed class EncryptedEnvelope
{
    [JsonPropertyName("encrypted")]
    public bool Encrypted { get; set; } = true;

    [JsonPropertyName("iv")]
    public string Iv { get; set; } = string.Empty;

    [JsonPropertyName("ciphertext")]
    public string Ciphertext { get; set; } = string.Empty;

    [JsonPropertyName("ts")]
    public long Ts { get; set; }
}

public static class AesGcmCrypto
{
    private const int IvLengthBytes = 12;
    private const int TagLengthBytes = 16;

    private static byte[] DeriveKey(string payloadEncKey)
    {
        if (string.IsNullOrWhiteSpace(payloadEncKey) || payloadEncKey.Length < 16)
        {
            throw new InvalidOperationException("Payload Encryption Key must be at least 16 characters.");
        }
        return SHA256.HashData(Encoding.UTF8.GetBytes(payloadEncKey));
    }

    public static EncryptedEnvelope EncryptPayload<T>(T payload, string payloadEncKey)
    {
        byte[] key = DeriveKey(payloadEncKey);
        byte[] iv = RandomNumberGenerator.GetBytes(IvLengthBytes);
        byte[] plaintext = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
        byte[] ciphertext = new byte[plaintext.Length];
        byte[] tag = new byte[TagLengthBytes];

        using var aes = new AesGcm(key, TagLengthBytes);
        aes.Encrypt(iv, plaintext, ciphertext, tag);

        byte[] combined = new byte[ciphertext.Length + tag.Length];
        Buffer.BlockCopy(ciphertext, 0, combined, 0, ciphertext.Length);
        Buffer.BlockCopy(tag, 0, combined, ciphertext.Length, tag.Length);

        return new EncryptedEnvelope
        {
            Encrypted = true,
            Iv = Convert.ToBase64String(iv),
            Ciphertext = Convert.ToBase64String(combined),
            Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        };
    }

    public static T DecryptEnvelope<T>(EncryptedEnvelope envelope, string payloadEncKey)
    {
        byte[] key = DeriveKey(payloadEncKey);
        byte[] iv = Convert.FromBase64String(envelope.Iv);
        byte[] combined = Convert.FromBase64String(envelope.Ciphertext);

        if (combined.Length <= TagLengthBytes)
        {
            throw new CryptographicException("Invalid encrypted envelope payload length.");
        }

        int cipherLen = combined.Length - TagLengthBytes;
        byte[] ciphertext = new byte[cipherLen];
        byte[] tag = new byte[TagLengthBytes];
        Buffer.BlockCopy(combined, 0, ciphertext, 0, cipherLen);
        Buffer.BlockCopy(combined, cipherLen, tag, 0, TagLengthBytes);

        byte[] plaintext = new byte[cipherLen];
        using var aes = new AesGcm(key, TagLengthBytes);
        aes.Decrypt(iv, ciphertext, tag, plaintext);

        string json = Encoding.UTF8.GetString(plaintext);
        T? deserialized = JsonSerializer.Deserialize<T>(json);
        if (deserialized is null)
        {
            throw new JsonException("Decrypted payload deserialized to null.");
        }
        return deserialized;
    }
}
