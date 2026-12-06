using System.Net.Http;
using System.Text;
using System.Text.Json;
using SoftScani.PrintAgent.Models;

namespace SoftScani.PrintAgent.Services;

public sealed class AgentApiClient : IDisposable
{
    private readonly HttpClient _http;

    public AgentApiClient()
    {
        _http = new HttpClient
        {
            Timeout = TimeSpan.FromSeconds(30)
        };
    }

    public async Task<AgentLoginResponseDto> LoginVendorAsync(
        string apiBaseUrl,
        string payloadEncKey,
        string email,
        string password,
        CancellationToken ct)
    {
        return await PostEncryptedDirectAsync<AgentLoginResponseDto>(
            apiBaseUrl,
            payloadEncKey,
            "/api/agent/login",
            new { email, password },
            bearerToken: null,
            shopId: null,
            agentSecret: null,
            ct
        );
    }

    public async Task<AgentPairShopResponseDto> PairShopAsync(
        string apiBaseUrl,
        string payloadEncKey,
        string sessionToken,
        string shopId,
        CancellationToken ct)
    {
        return await PostEncryptedDirectAsync<AgentPairShopResponseDto>(
            apiBaseUrl,
            payloadEncKey,
            "/api/agent/pair-shop",
            new { shop_id = shopId },
            bearerToken: sessionToken,
            shopId: null,
            agentSecret: null,
            ct
        );
    }

    public async Task<HeartbeatResponseDto> SendHeartbeatAsync(
        AgentConfig config,
        string agentVersion,
        string machineName,
        List<PrinterReportDto>? printers,
        CancellationToken ct)
    {
        object body = printers is null
            ? new { agent_version = agentVersion, machine_name = machineName }
            : new { agent_version = agentVersion, machine_name = machineName, printers };
        return await PostEncryptedAgentAsync<HeartbeatResponseDto>(config, "/api/agent/heartbeat", body, ct);
    }

    public async Task<HeartbeatResponseDto> ConfigurePrintersAsync(
        AgentConfig config,
        List<ConfiguredPrinterPayload> printers,
        CancellationToken ct)
    {
        return await PostEncryptedAgentAsync<HeartbeatResponseDto>(
            config,
            "/api/agent/printers/configure",
            new { printers },
            ct
        );
    }

    public async Task<PollJobsResponseDto> PollApprovedJobsAsync(AgentConfig config, CancellationToken ct)
    {
        return await PostEncryptedAgentAsync<PollJobsResponseDto>(config, "/api/agent/jobs/poll", new { }, ct);
    }

    public async Task<bool> ClaimJobAsync(AgentConfig config, string jobId, string printerName, CancellationToken ct)
    {
        var res = await PostEncryptedAgentAsync<ClaimJobResponseDto>(
            config,
            $"/api/agent/jobs/{Uri.EscapeDataString(jobId)}/claim",
            new { printer_name = printerName },
            ct
        );
        return res.Claimed;
    }

    public async Task CompleteJobAsync(AgentConfig config, string jobId, string printerName, CancellationToken ct)
    {
        await PostEncryptedAgentAsync<JsonElement>(
            config,
            $"/api/agent/jobs/{Uri.EscapeDataString(jobId)}/complete",
            new { printer_name = printerName },
            ct
        );
    }

    public async Task FailJobAsync(AgentConfig config, string jobId, string reason, CancellationToken ct)
    {
        await PostEncryptedAgentAsync<JsonElement>(
            config,
            $"/api/agent/jobs/{Uri.EscapeDataString(jobId)}/fail",
            new { reason },
            ct
        );
    }

    public async Task<byte[]> DownloadEphemeralBytesAsync(string signedUrl, CancellationToken ct)
    {
        using var response = await _http.GetAsync(signedUrl, ct);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    private Task<TResponse> PostEncryptedAgentAsync<TResponse>(
        AgentConfig config,
        string relativePath,
        object payload,
        CancellationToken ct)
    {
        if (!config.IsConfigured)
        {
            throw new InvalidOperationException("Print Agent is not signed in / paired to a shop.");
        }

        return PostEncryptedDirectAsync<TResponse>(
            config.ApiBaseUrl,
            config.PayloadEncKey,
            relativePath,
            payload,
            bearerToken: null,
            shopId: config.ShopId,
            agentSecret: config.AgentSecret,
            ct
        );
    }

    private async Task<TResponse> PostEncryptedDirectAsync<TResponse>(
        string apiBaseUrl,
        string payloadEncKey,
        string relativePath,
        object payload,
        string? bearerToken,
        string? shopId,
        string? agentSecret,
        CancellationToken ct)
    {
        string cleanBaseUrl = apiBaseUrl.Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(cleanBaseUrl))
        {
            throw new InvalidOperationException("Backend API URL is missing in appsettings.json.");
        }

        EncryptedEnvelope envelope = AesGcmCrypto.EncryptPayload(payload, payloadEncKey);
        string requestJson = JsonSerializer.Serialize(envelope);

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{cleanBaseUrl}{relativePath}")
        {
            Content = new StringContent(requestJson, Encoding.UTF8, "application/json")
        };

        if (!string.IsNullOrWhiteSpace(bearerToken))
        {
            req.Headers.Add("Authorization", $"Bearer {bearerToken}");
        }
        if (!string.IsNullOrWhiteSpace(shopId) && !string.IsNullOrWhiteSpace(agentSecret))
        {
            req.Headers.Add("x-shop-id", shopId);
            req.Headers.Add("x-agent-secret", agentSecret);
        }

        using var res = await _http.SendAsync(req, ct);
        string rawBody = await res.Content.ReadAsStringAsync(ct);

        if (!res.IsSuccessStatusCode)
        {
            ApiErrorDto? err = null;
            try
            {
                err = JsonSerializer.Deserialize<ApiErrorDto>(rawBody);
            }
            catch
            {
                // Ignore non-JSON error payloads
            }
            string message = err?.Message ?? $"HTTP {(int)res.StatusCode}: {res.ReasonPhrase}";
            throw new HttpRequestException(message, null, res.StatusCode);
        }

        EncryptedEnvelope? respEnvelope = JsonSerializer.Deserialize<EncryptedEnvelope>(rawBody);
        if (respEnvelope is null || !respEnvelope.Encrypted)
        {
            throw new InvalidOperationException("Backend response did not return an encrypted envelope.");
        }

        return AesGcmCrypto.DecryptEnvelope<TResponse>(respEnvelope, payloadEncKey);
    }

    public void Dispose()
    {
        _http.Dispose();
    }
}
