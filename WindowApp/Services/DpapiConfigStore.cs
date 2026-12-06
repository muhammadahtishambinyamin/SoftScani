using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;
using SoftScani.PrintAgent.Models;

namespace SoftScani.PrintAgent.Services;

public static class DpapiConfigStore
{
    private const string RegistryRunPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    private const string AppRunValueName = "SoftScaniPrintAgent";

    private static string ConfigDir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SoftScani");

    private static string CredentialsFilePath => Path.Combine(ConfigDir, "agent-credentials.dat");

    public static AppDefaultsConfig LoadBundledDefaults()
    {
        string appSettingsPath = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
        if (File.Exists(appSettingsPath))
        {
            try
            {
                string json = File.ReadAllText(appSettingsPath);
                var parsed = JsonSerializer.Deserialize<AppDefaultsConfig>(json);
                if (parsed is not null) return parsed;
            }
            catch
            {
                // Ignore malformed optional appsettings.json
            }
        }
        return new AppDefaultsConfig();
    }

    public static PersistedCredentialsConfig LoadCredentials()
    {
        RemoveLegacyStartupEntry();
        var defaults = LoadBundledDefaults();
        PersistedCredentialsConfig creds;

        if (!File.Exists(CredentialsFilePath))
        {
            creds = new PersistedCredentialsConfig();
        }
        else
        {
            try
            {
                byte[] protectedBytes = File.ReadAllBytes(CredentialsFilePath);
                byte[] rawBytes = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
                string json = Encoding.UTF8.GetString(rawBytes);
                creds = JsonSerializer.Deserialize<PersistedCredentialsConfig>(json) ?? new PersistedCredentialsConfig();
            }
            catch
            {
                creds = new PersistedCredentialsConfig();
            }
        }

        bool cachedIsLocal =
            string.IsNullOrWhiteSpace(creds.ApiBaseUrl) ||
            creds.ApiBaseUrl.Contains("localhost", StringComparison.OrdinalIgnoreCase) ||
            creds.ApiBaseUrl.Contains("127.0.0.1", StringComparison.OrdinalIgnoreCase);

        if (cachedIsLocal &&
            !string.IsNullOrWhiteSpace(defaults.ApiBaseUrl) &&
            !defaults.ApiBaseUrl.Contains("localhost", StringComparison.OrdinalIgnoreCase))
        {
            creds.ApiBaseUrl = defaults.ApiBaseUrl.Trim().TrimEnd('/');
        }
        if (string.IsNullOrWhiteSpace(creds.PayloadEncKey) && !string.IsNullOrWhiteSpace(defaults.PayloadEncKey))
        {
            creds.PayloadEncKey = defaults.PayloadEncKey.Trim();
        }
        if (creds.PollIntervalSeconds < 2)
        {
            creds.PollIntervalSeconds = Math.Clamp(defaults.PollIntervalSeconds, 2, 60);
        }

        return creds;
    }

    public static void SaveCredentials(PersistedCredentialsConfig creds)
    {
        var defaults = LoadBundledDefaults();
        Directory.CreateDirectory(ConfigDir);

        var clean = new PersistedCredentialsConfig
        {
            ApiBaseUrl = !string.IsNullOrWhiteSpace(creds.ApiBaseUrl)
                ? creds.ApiBaseUrl.Trim().TrimEnd('/')
                : defaults.ApiBaseUrl.Trim().TrimEnd('/'),
            PayloadEncKey = !string.IsNullOrWhiteSpace(creds.PayloadEncKey)
                ? creds.PayloadEncKey.Trim()
                : defaults.PayloadEncKey.Trim(),
            PollIntervalSeconds = Math.Clamp(creds.PollIntervalSeconds, 2, 60),
            SavedEmail = (creds.SavedEmail ?? string.Empty).Trim(),
            SavedPassword = creds.SavedPassword ?? string.Empty,
            LastSelectedShopId = (creds.LastSelectedShopId ?? string.Empty).Trim()
        };

        string json = JsonSerializer.Serialize(clean);
        byte[] rawBytes = Encoding.UTF8.GetBytes(json);
        byte[] protectedBytes = ProtectedData.Protect(rawBytes, null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(CredentialsFilePath, protectedBytes);
    }

    public static PersistedCredentialsConfig ClearLoginCredentials(PersistedCredentialsConfig current)
    {
        var cleared = new PersistedCredentialsConfig
        {
            ApiBaseUrl = current.ApiBaseUrl,
            PayloadEncKey = current.PayloadEncKey,
            PollIntervalSeconds = current.PollIntervalSeconds,
            SavedEmail = string.Empty,
            SavedPassword = string.Empty,
            LastSelectedShopId = string.Empty
        };
        SaveCredentials(cleared);
        return cleared;
    }

    private static void RemoveLegacyStartupEntry()
    {
        try
        {
            using RegistryKey? key = Registry.CurrentUser.OpenSubKey(RegistryRunPath, writable: true);
            key?.DeleteValue(AppRunValueName, throwOnMissingValue: false);
        }
        catch
        {
            // Ignore registry cleanup errors
        }
    }
}
