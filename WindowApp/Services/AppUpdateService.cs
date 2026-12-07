using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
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
        bool silentOnErrorOrUpToDate = true,
        Func<Task>? onBeforeDownloadStart = null,
        Action<string, string, int?>? onProgress = null)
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
                if (onBeforeDownloadStart is not null)
                {
                    await onBeforeDownloadStart();
                }

                string downloadTarget = !string.IsNullOrWhiteSpace(info.DownloadUrl)
                    ? info.DownloadUrl
                    : info.FolderUrl;
                if (!string.IsNullOrWhiteSpace(downloadTarget))
                {
                    await DownloadAndLaunchInstallerAsync(downloadTarget, info.FolderUrl, info.LatestVersion, onProgress);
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

    private static async Task DownloadAndLaunchInstallerAsync(
        string downloadUrl,
        string folderUrl,
        string version,
        Action<string, string, int?>? onProgress)
    {
        try
        {
            onProgress?.Invoke($"Connecting to SoftScani v{version} update...", "Preparing download...", null);

            var handler = new HttpClientHandler
            {
                AllowAutoRedirect = true,
                CookieContainer = new CookieContainer()
            };
            using var http = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(6) };

            string activeUrl = downloadUrl;
            string tempExe = Path.Combine(Path.GetTempPath(), $"SoftScani-Setup-v{version}.exe");
            if (File.Exists(tempExe)) File.Delete(tempExe);

            for (int hop = 0; hop < 2; hop++)
            {
                using var resp = await http.GetAsync(activeUrl, HttpCompletionOption.ResponseHeadersRead);
                resp.EnsureSuccessStatusCode();

                string mediaType = resp.Content.Headers.ContentType?.MediaType ?? string.Empty;
                if (mediaType.Contains("html", StringComparison.OrdinalIgnoreCase) && hop == 0)
                {
                    string html = await resp.Content.ReadAsStringAsync();
                    string? confirmUrl = ExtractDriveConfirmUrl(html);
                    if (!string.IsNullOrWhiteSpace(confirmUrl))
                    {
                        activeUrl = confirmUrl;
                        continue;
                    }
                    break;
                }

                long? totalBytes = resp.Content.Headers.ContentLength;
                await using Stream netStream = await resp.Content.ReadAsStreamAsync();

                byte[] headerProbe = new byte[2];
                int headerRead = await ReadExactAtMostAsync(netStream, headerProbe);
                if (headerRead < 2 || headerProbe[0] != 0x4D || headerProbe[1] != 0x5A)
                {
                    if (hop == 0)
                    {
                        using var ms = new MemoryStream();
                        ms.Write(headerProbe, 0, headerRead);
                        await netStream.CopyToAsync(ms);
                        string html = Encoding.UTF8.GetString(ms.ToArray());
                        string? confirmUrl = ExtractDriveConfirmUrl(html);
                        if (!string.IsNullOrWhiteSpace(confirmUrl))
                        {
                            activeUrl = confirmUrl;
                            continue;
                        }
                    }
                    break;
                }

                await using (var fs = new FileStream(tempExe, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true))
                {
                    await fs.WriteAsync(headerProbe.AsMemory(0, headerRead));
                    long downloaded = headerRead;
                    byte[] buffer = new byte[65536];
                    int read;
                    DateTime lastUiTick = DateTime.MinValue;

                    while ((read = await netStream.ReadAsync(buffer)) > 0)
                    {
                        await fs.WriteAsync(buffer.AsMemory(0, read));
                        downloaded += read;

                        if ((DateTime.UtcNow - lastUiTick).TotalMilliseconds >= 120)
                        {
                            lastUiTick = DateTime.UtcNow;
                            ReportProgress(onProgress, version, downloaded, totalBytes);
                        }
                    }
                    ReportProgress(onProgress, version, downloaded, totalBytes);
                }

                onProgress?.Invoke(
                    $"Launching SoftScani v{version} installer...",
                    "Closing old processes and starting clean setup...",
                    100
                );
                await Task.Delay(350);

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

        onProgress?.Invoke(
            $"Opening browser to finish SoftScani v{version} download...",
            "Run the downloaded installer once saved.",
            null
        );
        string browserUrl = !string.IsNullOrWhiteSpace(downloadUrl) ? downloadUrl : folderUrl;
        Process.Start(new ProcessStartInfo(browserUrl) { UseShellExecute = true });
    }

    private static void ReportProgress(Action<string, string, int?>? onProgress, string version, long downloaded, long? totalBytes)
    {
        if (onProgress is null) return;
        double dlMb = downloaded / (1024.0 * 1024.0);
        if (totalBytes is > 0)
        {
            double totMb = totalBytes.Value / (1024.0 * 1024.0);
            int pct = Math.Clamp((int)Math.Round(downloaded * 100.0 / totalBytes.Value), 0, 100);
            onProgress($"Downloading SoftScani v{version}...", $"{dlMb:F1} MB / {totMb:F1} MB ({pct}%)", pct);
        }
        else
        {
            onProgress($"Downloading SoftScani v{version}...", $"{dlMb:F1} MB downloaded...", null);
        }
    }

    private static async Task<int> ReadExactAtMostAsync(Stream stream, byte[] buffer)
    {
        int total = 0;
        while (total < buffer.Length)
        {
            int n = await stream.ReadAsync(buffer.AsMemory(total, buffer.Length - total));
            if (n == 0) break;
            total += n;
        }
        return total;
    }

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
