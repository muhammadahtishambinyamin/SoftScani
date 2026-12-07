using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;

namespace SoftScani.PrintAgent.Services;

public sealed class AgentVersionInfoDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("latestVersion")]
    public string LatestVersion { get; set; } = string.Empty;

    [JsonPropertyName("downloadUrl")]
    public string DownloadUrl { get; set; } = string.Empty;

    [JsonPropertyName("folderUrl")]
    public string FolderUrl { get; set; } = string.Empty;
}

public static class AppUpdateService
{
    public static string GetCurrentVersionString()
    {
        var ver = Assembly.GetExecutingAssembly().GetName().Version;
        return ver is null ? "1.0.0" : $"{ver.Major}.{ver.Minor}.{Math.Max(0, ver.Build)}";
    }

    public static async Task CheckAndPromptUpdateAsync(string apiBaseUrl)
    {
        if (string.IsNullOrWhiteSpace(apiBaseUrl)) return;

        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
            string url = $"{apiBaseUrl.TrimEnd('/')}/api/agent/version";
            string json = await http.GetStringAsync(url);
            var info = JsonSerializer.Deserialize<AgentVersionInfoDto>(json);
            if (info is null || !info.Ok || string.IsNullOrWhiteSpace(info.LatestVersion)) return;

            if (!Version.TryParse(NormalizeVer(info.LatestVersion), out var latestVer)) return;
            if (!Version.TryParse(NormalizeVer(GetCurrentVersionString()), out var currentVer)) return;
            if (latestVer <= currentVer) return;

            var choice = MessageBox.Show(
                $"A new version of SoftScani Print Agent (v{info.LatestVersion}) is available.\n" +
                $"Current version: v{GetCurrentVersionString()}\n\n" +
                "Would you like to download and install the update now?",
                "SoftScani Update Available",
                MessageBoxButton.YesNo,
                MessageBoxImage.Information
            );

            if (choice != MessageBoxResult.Yes) return;

            string downloadTarget = !string.IsNullOrWhiteSpace(info.DownloadUrl)
                ? info.DownloadUrl
                : info.FolderUrl;
            if (string.IsNullOrWhiteSpace(downloadTarget)) return;

            await DownloadAndLaunchInstallerAsync(downloadTarget, info.FolderUrl, info.LatestVersion);
        }
        catch
        {
            // Non-fatal: do not block app startup if update check fails or backend is waking up
        }
    }

    private static async Task DownloadAndLaunchInstallerAsync(string downloadUrl, string folderUrl, string version)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
            using var resp = await http.GetAsync(downloadUrl, HttpCompletionOption.ResponseHeadersRead);
            resp.EnsureSuccessStatusCode();

            byte[] bytes = await resp.Content.ReadAsByteArrayAsync();
            // Verify PE executable header ('MZ') so we don't launch an HTML Google Drive interstitial page
            if (bytes.Length > 1024 && bytes[0] == 0x4D && bytes[1] == 0x5A)
            {
                string tempExe = Path.Combine(Path.GetTempPath(), $"SoftScani-Setup-v{version}.exe");
                await File.WriteAllBytesAsync(tempExe, bytes);
                Process.Start(new ProcessStartInfo(tempExe) { UseShellExecute = true });
                Application.Current?.Shutdown();
                Environment.Exit(0);
                return;
            }
        }
        catch
        {
            // Fall through to browser download
        }

        string browserUrl = !string.IsNullOrWhiteSpace(downloadUrl) ? downloadUrl : folderUrl;
        Process.Start(new ProcessStartInfo(browserUrl) { UseShellExecute = true });
    }

    private static string NormalizeVer(string v)
    {
        string cleaned = v.Trim().TrimStart('v', 'V');
        return cleaned.Split('-')[0];
    }
}
