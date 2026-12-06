using System.Text.Json.Serialization;

namespace SoftScani.PrintAgent.Models;

public sealed class AppDefaultsConfig
{
    public string ApiBaseUrl { get; set; } = "http://localhost:4000";
    public string PayloadEncKey { get; set; } = string.Empty;
    public int PollIntervalSeconds { get; set; } = 3;
}

/// <summary>
/// Persisted DPAPI-encrypted user credentials + server settings.
/// Active shop pairing is deliberately kept per-run so the user explicitly chooses
/// which shop branch to run before the print service starts on every app launch.
/// </summary>
public sealed class PersistedCredentialsConfig
{
    public string ApiBaseUrl { get; set; } = "http://localhost:4000";
    public string PayloadEncKey { get; set; } = string.Empty;
    public int PollIntervalSeconds { get; set; } = 3;
    public string SavedEmail { get; set; } = string.Empty;
    public string SavedPassword { get; set; } = string.Empty;
    public string LastSelectedShopId { get; set; } = string.Empty;

    [JsonIgnore]
    public bool HasSavedLogin =>
        !string.IsNullOrWhiteSpace(SavedEmail) &&
        !string.IsNullOrWhiteSpace(SavedPassword) &&
        !string.IsNullOrWhiteSpace(ApiBaseUrl) &&
        !string.IsNullOrWhiteSpace(PayloadEncKey) &&
        PayloadEncKey.Length >= 16;
}

/// <summary>
/// Active runtime session configuration once a shop has been chosen for this launch.
/// </summary>
public sealed class AgentConfig
{
    public string ApiBaseUrl { get; set; } = "http://localhost:4000";
    public string ShopId { get; set; } = string.Empty;
    public string ShopCode { get; set; } = string.Empty;
    public string ShopName { get; set; } = string.Empty;
    public string UserEmail { get; set; } = string.Empty;
    public string AgentSecret { get; set; } = string.Empty;
    public string PayloadEncKey { get; set; } = string.Empty;
    public int PollIntervalSeconds { get; set; } = 3;
    public bool PrioritiesConfigured { get; set; } = false;

    [JsonIgnore]
    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(ApiBaseUrl) &&
        Guid.TryParse(ShopId, out _) &&
        !string.IsNullOrWhiteSpace(AgentSecret) &&
        !string.IsNullOrWhiteSpace(PayloadEncKey) &&
        PayloadEncKey.Length >= 16;
}

public sealed class VendorShopOptionDto
{
    [JsonPropertyName("shop_id")]
    public string ShopId { get; set; } = string.Empty;

    [JsonPropertyName("shop_code")]
    public string ShopCode { get; set; } = string.Empty;

    [JsonPropertyName("shop_name")]
    public string ShopName { get; set; } = string.Empty;

    [JsonIgnore]
    public string DisplayLabel => $"{ShopCode} — {ShopName}";
}

public sealed class PairedShopCredentialsDto
{
    [JsonPropertyName("shop_id")]
    public string ShopId { get; set; } = string.Empty;

    [JsonPropertyName("shop_code")]
    public string ShopCode { get; set; } = string.Empty;

    [JsonPropertyName("shop_name")]
    public string ShopName { get; set; } = string.Empty;

    [JsonPropertyName("agent_secret")]
    public string AgentSecret { get; set; } = string.Empty;

    [JsonPropertyName("has_configured_printers")]
    public bool HasConfiguredPrinters { get; set; }
}

public sealed class VendorLoginUserDto
{
    [JsonPropertyName("full_name")]
    public string FullName { get; set; } = string.Empty;

    [JsonPropertyName("email")]
    public string Email { get; set; } = string.Empty;

    [JsonPropertyName("role_name")]
    public string RoleName { get; set; } = string.Empty;
}

public sealed class AgentLoginResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("user")]
    public VendorLoginUserDto? User { get; set; }

    [JsonPropertyName("sessionToken")]
    public string SessionToken { get; set; } = string.Empty;

    [JsonPropertyName("shops")]
    public List<VendorShopOptionDto> Shops { get; set; } = [];
}

public sealed class AgentPairShopResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("pairing")]
    public PairedShopCredentialsDto? Pairing { get; set; }
}

public sealed class PrinterReportDto
{
    [JsonPropertyName("os_printer_name")]
    public string OsPrinterName { get; set; } = string.Empty;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; set; } = string.Empty;

    [JsonPropertyName("is_color")]
    public bool IsColor { get; set; }

    [JsonPropertyName("supported_paper_sizes")]
    public List<string> SupportedPaperSizes { get; set; } = ["A4", "Letter"];

    [JsonPropertyName("supports_duplex")]
    public bool SupportsDuplex { get; set; }

    [JsonPropertyName("spooler_status")]
    public string SpoolerStatus { get; set; } = "UNKNOWN";

    [JsonPropertyName("work_offline")]
    public bool WorkOffline { get; set; }

    [JsonPropertyName("jobs_in_queue")]
    public int JobsInQueue { get; set; }

    [JsonIgnore]
    public string PortName { get; set; } = string.Empty;

    [JsonIgnore]
    public string CapabilitiesSummary =>
        $"{(IsColor ? "Color Capable" : "B&W")} · {(SupportsDuplex ? "Duplex" : "Simplex")} · {string.Join(", ", SupportedPaperSizes)}";
}

public sealed class RemotePrinterConfigDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("os_printer_name")]
    public string OsPrinterName { get; set; } = string.Empty;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; set; } = string.Empty;

    [JsonPropertyName("printer_type")]
    public string? PrinterType { get; set; }

    [JsonPropertyName("priority")]
    public int Priority { get; set; } = 1;

    [JsonPropertyName("is_color")]
    public bool IsColor { get; set; }

    [JsonPropertyName("supported_paper_sizes")]
    public List<string> SupportedPaperSizes { get; set; } = ["A4", "Letter"];

    [JsonPropertyName("supports_duplex")]
    public bool SupportsDuplex { get; set; }

    [JsonPropertyName("max_queue_threshold")]
    public int MaxQueueThreshold { get; set; } = 5;

    [JsonPropertyName("is_enabled")]
    public bool IsEnabled { get; set; } = true;

    [JsonPropertyName("is_default_fallback")]
    public bool IsDefaultFallback { get; set; }

    [JsonIgnore]
    public string EffectivePrinterType =>
        !string.IsNullOrWhiteSpace(PrinterType) ? PrinterType.ToUpperInvariant() : (IsColor ? "COLOR" : "BW");
}

public sealed class ConfiguredPrinterPayload
{
    [JsonPropertyName("os_printer_name")]
    public string OsPrinterName { get; set; } = string.Empty;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; set; } = string.Empty;

    [JsonPropertyName("printer_type")]
    public string PrinterType { get; set; } = "BW";

    [JsonPropertyName("priority")]
    public int Priority { get; set; } = 1;

    [JsonPropertyName("supports_duplex")]
    public bool SupportsDuplex { get; set; }

    [JsonPropertyName("supported_paper_sizes")]
    public List<string> SupportedPaperSizes { get; set; } = ["A4", "Letter"];

    [JsonPropertyName("max_queue_threshold")]
    public int MaxQueueThreshold { get; set; } = 5;

    [JsonPropertyName("is_enabled")]
    public bool IsEnabled { get; set; } = true;

    [JsonPropertyName("is_default_fallback")]
    public bool IsDefaultFallback { get; set; }

    [JsonPropertyName("spooler_status")]
    public string SpoolerStatus { get; set; } = "UNKNOWN";

    [JsonPropertyName("work_offline")]
    public bool WorkOffline { get; set; }

    [JsonPropertyName("jobs_in_queue")]
    public int JobsInQueue { get; set; }
}

public sealed class ConfiguredPrinterRule
{
    public int Priority { get; set; } = 1;
    public string PrinterType { get; set; } = "BW";
    public string OsPrinterName { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public bool SupportsDuplex { get; set; }
    public List<string> SupportedPaperSizes { get; set; } = ["A4", "Letter"];
    public string PaperSizesLabel => string.Join(", ", SupportedPaperSizes);
    public int MaxQueueThreshold { get; set; } = 5;
    public bool IsEnabled { get; set; } = true;
    public bool IsDefaultFallback { get; set; }
    public string SpoolerStatus { get; set; } = "READY";
    public bool WorkOffline { get; set; }
    public int JobsInQueue { get; set; }
}

public sealed class HeartbeatResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("sync")]
    public HeartbeatSyncDto? Sync { get; set; }
}

public sealed class HeartbeatSyncDto
{
    [JsonPropertyName("shop_id")]
    public string ShopId { get; set; } = string.Empty;

    [JsonPropertyName("shop_code")]
    public string ShopCode { get; set; } = string.Empty;

    [JsonPropertyName("shop_name")]
    public string ShopName { get; set; } = string.Empty;

    [JsonPropertyName("subscription_allowed")]
    public bool SubscriptionAllowed { get; set; }

    [JsonPropertyName("settings_version")]
    public long SettingsVersion { get; set; }

    [JsonPropertyName("job_id_mode")]
    public string JobIdMode { get; set; } = "SCREEN_ONLY";

    [JsonPropertyName("printers")]
    public List<RemotePrinterConfigDto> Printers { get; set; } = [];
}

public sealed class PollJobsResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("jobs")]
    public List<ApprovedJobDto> Jobs { get; set; } = [];
}

public sealed class ApprovedJobDto
{
    [JsonPropertyName("job_id")]
    public string JobId { get; set; } = string.Empty;

    [JsonPropertyName("token_number")]
    public int TokenNumber { get; set; }

    [JsonPropertyName("customer_display_label")]
    public string CustomerDisplayLabel { get; set; } = string.Empty;

    [JsonPropertyName("total_pages")]
    public int TotalPages { get; set; }

    [JsonPropertyName("copies")]
    public int Copies { get; set; } = 1;

    [JsonPropertyName("is_color")]
    public bool IsColor { get; set; }

    [JsonPropertyName("is_duplex")]
    public bool IsDuplex { get; set; }

    [JsonPropertyName("paper_size")]
    public string PaperSize { get; set; } = "A4";

    [JsonPropertyName("page_orientation")]
    public string PageOrientation { get; set; } = "PORTRAIT";

    [JsonPropertyName("quality_preset")]
    public string QualityPreset { get; set; } = "STANDARD";

    [JsonPropertyName("job_id_mode")]
    public string JobIdMode { get; set; } = "SCREEN_ONLY";

    [JsonPropertyName("files")]
    public List<JobFileDto> Files { get; set; } = [];
}

public sealed class JobFileDto
{
    [JsonPropertyName("file_id")]
    public string FileId { get; set; } = string.Empty;

    [JsonPropertyName("file_order")]
    public int FileOrder { get; set; }

    [JsonPropertyName("original_filename")]
    public string OriginalFilename { get; set; } = string.Empty;

    [JsonPropertyName("stored_format")]
    public string StoredFormat { get; set; } = "PDF";

    [JsonPropertyName("signed_url")]
    public string SignedUrl { get; set; } = string.Empty;
}

public sealed class ClaimJobResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("claimed")]
    public bool Claimed { get; set; }
}

public sealed class ApiErrorDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("code")]
    public string? Code { get; set; }

    [JsonPropertyName("message")]
    public string? Message { get; set; }
}

public sealed class AgentLogEntry
{
    public string Timestamp { get; set; } = DateTime.Now.ToString("HH:mm:ss");
    public string Level { get; set; } = "INFO";
    public string Message { get; set; } = string.Empty;
}
