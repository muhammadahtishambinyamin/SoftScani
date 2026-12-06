using System.Drawing.Printing;
using System.Management;
using SoftScani.PrintAgent.Models;

namespace SoftScani.PrintAgent.Services;

public static class WindowsPrinterDiscovery
{
    public static List<PrinterReportDto> DiscoverLocalPrinters()
    {
        var results = new List<PrinterReportDto>();
        var queueDepthMap = GetPrintQueueCounts();

        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT Name, PortName, WorkOffline, PrinterStatus, ExtendedPrinterStatus, DetectedErrorState FROM Win32_Printer");
            foreach (ManagementObject printerObj in searcher.Get())
            {
                string osName = printerObj["Name"]?.ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(osName)) continue;
                string portName = printerObj["PortName"]?.ToString() ?? string.Empty;

                bool workOffline = printerObj["WorkOffline"] is bool b && b;
                string spoolerStatus = MapWmiStatus(printerObj, workOffline);
                var settings = new PrinterSettings { PrinterName = osName };

                var paperSizes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                try
                {
                    foreach (PaperSize ps in settings.PaperSizes)
                    {
                        string mapped = NormalizePaperName(ps.PaperName);
                        if (!string.IsNullOrEmpty(mapped)) paperSizes.Add(mapped);
                    }
                }
                catch
                {
                    // Some spooler drivers throw when enumerating PaperSizes while offline
                }

                if (paperSizes.Count == 0)
                {
                    paperSizes.Add("A4");
                    paperSizes.Add("Letter");
                }

                bool supportsColor = false;
                bool supportsDuplex = false;
                try
                {
                    supportsColor = settings.SupportsColor;
                    supportsDuplex = settings.CanDuplex;
                }
                catch
                {
                    // Ignore capability query errors on unavailable drivers
                }

                results.Add(new PrinterReportDto
                {
                    OsPrinterName = osName,
                    DisplayName = osName,
                    IsColor = supportsColor,
                    SupportsDuplex = supportsDuplex,
                    SupportedPaperSizes = [.. paperSizes],
                    WorkOffline = workOffline,
                    SpoolerStatus = spoolerStatus,
                    JobsInQueue = queueDepthMap.TryGetValue(osName, out int qCount) ? qCount : 0,
                    PortName = portName
                });
            }
        }
        catch
        {
            foreach (string osName in PrinterSettings.InstalledPrinters)
            {
                var settings = new PrinterSettings { PrinterName = osName };
                results.Add(new PrinterReportDto
                {
                    OsPrinterName = osName,
                    DisplayName = osName,
                    IsColor = settings.SupportsColor,
                    SupportsDuplex = settings.CanDuplex,
                    SupportedPaperSizes = ["A4", "Letter"],
                    WorkOffline = false,
                    SpoolerStatus = "READY",
                    JobsInQueue = queueDepthMap.TryGetValue(osName, out int qCount) ? qCount : 0
                });
            }
        }

        return results;
    }

    /// <summary>
    /// Strict Type-First Priority Routing:
    /// 1) Check requested job type (COLOR vs BW) FIRST.
    /// 2) Filter printers STRICTLY to the matching pool (COLOR pool for colored jobs, BW pool for B&W jobs).
    /// 3) Select the first healthy printer in Priority order (#1, #2, #3...) within THAT pool ONLY.
    /// Never crosses between Color and B&W pools.
    /// </summary>
    public static (RemotePrinterConfigDto? Selected, string? FailureReason) SelectTargetPrinter(
        ApprovedJobDto job,
        List<RemotePrinterConfigDto> portalPrinters,
        List<PrinterReportDto> localPrinters)
    {
        var localByName = localPrinters.ToDictionary(p => p.OsPrinterName, StringComparer.OrdinalIgnoreCase);
        string requiredPool = job.IsColor ? "COLOR" : "BW";
        string requiredLabel = job.IsColor ? "Color" : "Black & White (B&W)";

        bool IsHealthy(RemotePrinterConfigDto remote)
        {
            if (!remote.IsEnabled) return false;
            if (!localByName.TryGetValue(remote.OsPrinterName, out var local)) return false;
            if (local.WorkOffline) return false;
            if (local.SpoolerStatus is "OFFLINE" or "PAPER_OUT" or "ERROR") return false;
            if (local.JobsInQueue >= Math.Max(remote.MaxQueueThreshold, 1)) return false;
            return true;
        }

        var typePool = portalPrinters
            .Where(p => p.IsEnabled && string.Equals(p.EffectivePrinterType, requiredPool, StringComparison.OrdinalIgnoreCase))
            .OrderBy(p => p.Priority)
            .ToList();

        if (typePool.Count == 0)
        {
            return (null, $"No enabled {requiredLabel} printer is configured in your {requiredPool} Priority Pool.");
        }

        // Priority Order Pass 1: Healthy printer inside matching type pool supporting exact paper size
        var exactMatch = typePool.FirstOrDefault(p =>
            IsHealthy(p) &&
            p.SupportedPaperSizes.Any(sz => string.Equals(sz, job.PaperSize, StringComparison.OrdinalIgnoreCase)));
        if (exactMatch is not null) return (exactMatch, null);

        // Priority Order Pass 2: Healthy priority printer inside matching type pool (driver handles scaling)
        var priorityMatch = typePool.FirstOrDefault(IsHealthy);
        if (priorityMatch is not null) return (priorityMatch, null);

        return (null, $"All configured {requiredLabel} printers ({typePool.Count}) are offline, out of paper, or queue-full.");
    }

    private static Dictionary<string, int> GetPrintQueueCounts()
    {
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT Name FROM Win32_PrintJob");
            foreach (ManagementObject jobObj in searcher.Get())
            {
                string rawName = jobObj["Name"]?.ToString() ?? string.Empty;
                int commaIdx = rawName.LastIndexOf(',');
                if (commaIdx <= 0) continue;
                string printerName = rawName[..commaIdx].Trim();
                counts[printerName] = counts.TryGetValue(printerName, out int c) ? c + 1 : 1;
            }
        }
        catch
        {
            // Ignore queue count read failures cleanly
        }
        return counts;
    }

    private static string MapWmiStatus(ManagementObject obj, bool workOffline)
    {
        if (workOffline) return "OFFLINE";

        int errState = obj["DetectedErrorState"] is ushort d ? d : 0;
        if (errState is 4 or 5) return "PAPER_OUT";
        if (errState is 6 or 7 or 8 or 9 or 10 or 11) return "ERROR";

        int extStatus = obj["ExtendedPrinterStatus"] is ushort e ? e : 0;
        if (extStatus == 7) return "OFFLINE";
        if (extStatus == 4) return "PRINTING";

        int status = obj["PrinterStatus"] is ushort s ? s : 0;
        return status switch
        {
            4 => "PRINTING",
            3 => "READY",
            5 => "PRINTING",
            1 => "ERROR",
            _ => "READY"
        };
    }

    private static string NormalizePaperName(string rawName)
    {
        if (string.IsNullOrWhiteSpace(rawName)) return string.Empty;
        if (rawName.Contains("A4", StringComparison.OrdinalIgnoreCase)) return "A4";
        if (rawName.Contains("Letter", StringComparison.OrdinalIgnoreCase)) return "Letter";
        if (rawName.Contains("Legal", StringComparison.OrdinalIgnoreCase)) return "Legal";
        if (rawName.Contains("4x6", StringComparison.OrdinalIgnoreCase) || rawName.Contains("Photo", StringComparison.OrdinalIgnoreCase))
        {
            return "PHOTO";
        }
        return string.Empty;
    }
}
