using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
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

    public static async Task<AgentVersionInfoDto?> CheckAndPromptUpdateAsync(
        string apiBaseUrl,
        bool silentOnErrorOrUpToDate = true)
    {
        if (string.IsNullOrWhiteSpace(apiBaseUrl))
        {
            if (!silentOnErrorOrUpToDate)
            {
                MessageBox.Show("Server URL is not configured.", "Check Updates", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
            return null;
        }

        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(35) };
            string url = $"{apiBaseUrl.TrimEnd('/')}/api/agent/version";
            string json = await http.GetStringAsync(url);
            var info = JsonSerializer.Deserialize<AgentVersionInfoDto>(json);
            if (info is null || !info.Ok || string.IsNullOrWhiteSpace(info.LatestVersion))
            {
                if (!silentOnErrorOrUpToDate)
                {
                    MessageBox.Show("Unable to read version info from server.", "Check Updates", MessageBoxButton.OK, MessageBoxImage.Warning);
                }
                return null;
            }

            if (!Version.TryParse(NormalizeVer(info.LatestVersion), out var latestVer) ||
                !Version.TryParse(NormalizeVer(GetCurrentVersionString()), out var currentVer) ||
                latestVer <= currentVer)
            {
                if (!silentOnErrorOrUpToDate)
                {
                    MessageBox.Show(
                        $"You are using the latest version (v{GetCurrentVersionString()}).",
                        "SoftScani Up To Date",
                        MessageBoxButton.OK,
                        MessageBoxImage.Information
                    );
                }
                return info;
            }

            var choice = MessageBox.Show(
                $"A new version of SoftScani Print Agent (v{info.LatestVersion}) is available.\n" +
                $"Installed version: v{GetCurrentVersionString()}\n\n" +
                "Would you like to download and install the update now?",
                "SoftScani Update Available",
                MessageBoxButton.YesNo,
                MessageBoxImage.Information
            );

            if (choice == MessageBoxResult.Yes)
            {
                string downloadTarget = !string.IsNullOrWhiteSpace(info.DownloadUrl)
                    ? info.DownloadUrl
                    : info.FolderUrl;
                if (!string.IsNullOrWhiteSpace(downloadTarget))
                {
                    await DownloadAndLaunchInstallerAsync(downloadTarget, info.FolderUrl, info.LatestVersion);
                }
            }

            return info;
        }
        catch (Exception ex)
        {
            if (!silentOnErrorOrUpToDate)
            {
                MessageBox.Show(
                    $"Update check failed: {ex.Message}",
                    "Check Updates",
                    MessageBoxButton.OK,
                    MessageBoxImage.Warning
                );
            }
            return null;
        }
    }

    private static async Task DownloadAndLaunchInstallerAsync(string downloadUrl, string folderUrl, string version)
    {
        try
        {
            var handler = new HttpClientHandler
            {
                AllowAutoRedirect = true,
                CookieContainer = new CookieContainer()
            };
            using var http = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(4) };

            byte[] bytes = await http.GetByteArrayAsync(downloadUrl);

            // Google Drive returns an HTML confirmation page for large .exe files; follow its confirm link automatically
            if (!IsPeExecutable(bytes))
            {
                string html = System.Text.Encoding.UTF8.GetString(bytes);
                string? confirmUrl = ExtractDriveConfirmUrl(html);
                if (!string.IsNullOrWhiteSpace(confirmUrl))
                {
                    bytes = await http.GetByteArrayAsync(confirmUrl);
                }
            }

            if (IsPeExecutable(bytes))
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

    private static bool IsPeExecutable(byte[] bytes) =>
        bytes.Length > 1024 && bytes[0] == 0x4D && bytes[1] == 0x5A;

    private static string? ExtractDriveConfirmUrl(string html)
    {
        var formMatch = Regex.Match(
            html,
            @"action=""(https://drive\.usercontent\.google\.com/download[^""]*)""[^>]*>([\s\S]*?)</form>",
            RegexOptions.IgnoreCase);
        if (formMatch.Success)
        {
            string baseAction = WebUtility.HtmlDecode(formMatch.Groups[1].Value);
            string inner = formMatch.Groups[2].Value;
            var queryParts = new List<string>();
            foreach (Match inp in Regex.Matches(inner, @"name=""([^""]+)""[^>]*value=""([^""]*)""", RegexOptions.IgnoreCase))
            {
                queryParts.Add($"{Uri.EscapeDataString(inp.Groups[1].Value)}={Uri.EscapeDataString(WebUtility.HtmlDecode(inp.Groups[2].Value))}");
            }
            if (queryParts.Count > 0)
            {
                string sep = baseAction.Contains('?') ? "&" : "?";
                return $"{baseAction}{sep}{string.Join("&", queryParts)}";
            }
        }

        var hrefMatch = Regex.Match(
            html,
            @"href=""(https://drive\.usercontent\.google\.com/download[^""]+)""",
            RegexOptions.IgnoreCase);
        return hrefMatch.Success ? WebUtility.HtmlDecode(hrefMatch.Groups[1].Value) : null;
    }

    private static string NormalizeVer(string v)
    {
        string cleaned = v.Trim().TrimStart('v', 'V');
        return cleaned.Split('-')[0];
    }
}
