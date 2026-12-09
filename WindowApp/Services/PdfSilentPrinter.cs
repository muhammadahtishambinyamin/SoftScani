using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Printing;
using System.IO;
using System.Runtime.InteropServices;
using Docnet.Core;
using Docnet.Core.Models;
using SoftScani.PrintAgent.Models;

namespace SoftScani.PrintAgent.Services;

public static class PdfSilentPrinter
{
    private sealed class PrintablePage : IDisposable
    {
        public Bitmap? Bitmap { get; init; }
        public string? BannerText { get; init; }
        public bool IsFirstDocumentPage { get; init; }
        public bool IsLastDocumentPage { get; init; }

        public void Dispose() => Bitmap?.Dispose();
    }

    public static void PrintJobInMemory(
        ApprovedJobDto job,
        IReadOnlyList<(JobFileDto Meta, byte[] Bytes)> downloadedFiles,
        string targetPrinterName)
    {
        List<PrintablePage> finalized = RenderAllPages(job, downloadedFiles);
        try
        {
            SendToWindowsSpooler(job, finalized, targetPrinterName);
        }
        finally
        {
            foreach (var p in finalized) p.Dispose();
            finalized.Clear();
        }
    }

    public static int GetRenderedPageCount(IReadOnlyList<(JobFileDto Meta, byte[] Bytes)> downloadedFiles)
    {
        var pages = new List<PrintablePage>();
        try
        {
            foreach (var (meta, bytes) in downloadedFiles.OrderBy(x => x.Meta.FileOrder))
            {
                if (string.Equals(meta.StoredFormat, "PDF", StringComparison.OrdinalIgnoreCase) ||
                    meta.OriginalFilename.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
                {
                    RenderPdfPagesToMemory(bytes, pages);
                }
                else
                {
                    using var ms = new MemoryStream(bytes, writable: false);
                    using var img = Image.FromStream(ms);
                    pages.Add(new PrintablePage { Bitmap = new Bitmap(img) });
                }
            }
            return pages.Count;
        }
        finally
        {
            foreach (var p in pages) p.Dispose();
        }
    }

    public static void PrintManualDuplexPass(
        ApprovedJobDto job,
        IReadOnlyList<(JobFileDto Meta, byte[] Bytes)> downloadedFiles,
        string targetPrinterName,
        bool oddPassOnly)
    {
        List<PrintablePage> all = RenderAllPages(job, downloadedFiles);
        try
        {
            var subset = new List<PrintablePage>();
            for (int i = oddPassOnly ? 0 : 1; i < all.Count; i += 2)
            {
                subset.Add(all[i]);
            }
            if (subset.Count == 0) return;

            var simplexJob = new ApprovedJobDto
            {
                JobId = job.JobId,
                TokenNumber = job.TokenNumber,
                CustomerDisplayLabel = job.CustomerDisplayLabel,
                TotalPages = job.TotalPages,
                Copies = job.Copies,
                IsColor = job.IsColor,
                IsDuplex = false,
                PaperSize = job.PaperSize,
                PageOrientation = job.PageOrientation,
                QualityPreset = job.QualityPreset,
                JobIdMode = job.JobIdMode,
                Files = job.Files
            };
            SendToWindowsSpooler(simplexJob, subset, targetPrinterName);
        }
        finally
        {
            foreach (var p in all) p.Dispose();
            all.Clear();
        }
    }

    private static List<PrintablePage> RenderAllPages(
        ApprovedJobDto job,
        IReadOnlyList<(JobFileDto Meta, byte[] Bytes)> downloadedFiles)
    {
        var pages = new List<PrintablePage>();
        if (string.Equals(job.JobIdMode, "BANNER_SLIP", StringComparison.OrdinalIgnoreCase))
        {
            pages.Add(new PrintablePage
            {
                BannerText =
                    $"SOFTSCANI PRINT SLIP\n\n" +
                    $"Customer: {job.CustomerDisplayLabel}\n" +
                    $"Token #: {job.TokenNumber}\n" +
                    $"Specs: {job.TotalPages}p x {job.Copies} | {(job.IsColor ? "Color" : "B&W")} | {job.PaperSize}\n" +
                    $"Time: {DateTime.Now:yyyy-MM-dd HH:mm:ss}"
            });
        }

        foreach (var (meta, bytes) in downloadedFiles.OrderBy(x => x.Meta.FileOrder))
        {
            if (string.Equals(meta.StoredFormat, "PDF", StringComparison.OrdinalIgnoreCase) ||
                meta.OriginalFilename.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
            {
                RenderPdfPagesToMemory(bytes, pages);
            }
            else
            {
                using var ms = new MemoryStream(bytes, writable: false);
                using var img = Image.FromStream(ms);
                pages.Add(new PrintablePage { Bitmap = new Bitmap(img) });
            }
        }

        if (pages.Count == 0)
        {
            throw new InvalidOperationException("No printable pages found in downloaded job files.");
        }

        int docStartIdx = pages.FindIndex(p => p.Bitmap is not null);
        int docEndIdx = pages.FindLastIndex(p => p.Bitmap is not null);
        var finalized = new List<PrintablePage>(pages.Count);
        for (int i = 0; i < pages.Count; i++)
        {
            var p = pages[i];
            finalized.Add(new PrintablePage
            {
                Bitmap = p.Bitmap,
                BannerText = p.BannerText,
                IsFirstDocumentPage = i == docStartIdx,
                IsLastDocumentPage = i == docEndIdx
            });
        }
        return finalized;
    }

    public static void PrintTestPage(string printerName, string shopName)
    {
        using var printDoc = new PrintDocument();
        printDoc.PrinterSettings.PrinterName = printerName;
        printDoc.DocumentName = "SoftScani Printer Test Page";
        printDoc.PrintController = new StandardPrintController();

        printDoc.PrintPage += (_, e) =>
        {
            if (e.Graphics is null) return;
            using var titleFont = new Font("Segoe UI", 16, FontStyle.Bold);
            using var bodyFont = new Font("Segoe UI", 10, FontStyle.Regular);
            float y = e.MarginBounds.Top;
            e.Graphics.DrawString("SoftScani Print Agent — Hardware Test", titleFont, Brushes.Black, e.MarginBounds.Left, y);
            y += 42;
            e.Graphics.DrawString($"Shop: {shopName}", bodyFont, Brushes.Black, e.MarginBounds.Left, y);
            y += 22;
            e.Graphics.DrawString($"Target Printer: {printerName}", bodyFont, Brushes.Black, e.MarginBounds.Left, y);
            y += 22;
            e.Graphics.DrawString($"Timestamp: {DateTime.Now:yyyy-MM-dd HH:mm:ss}", bodyFont, Brushes.Black, e.MarginBounds.Left, y);
            e.HasMorePages = false;
        };

        printDoc.Print();
    }

    private static void RenderPdfPagesToMemory(byte[] pdfBytes, List<PrintablePage> output)
    {
        // Render at ~200 DPI A4 dimensions cleanly without saving temporary files on disk
        using var docReader = DocLib.Instance.GetDocReader(pdfBytes, new PageDimensions(1654, 2339));
        int pageCount = docReader.GetPageCount();

        for (int i = 0; i < pageCount; i++)
        {
            using var pageReader = docReader.GetPageReader(i);
            int width = pageReader.GetPageWidth();
            int height = pageReader.GetPageHeight();
            byte[] rawBgra = pageReader.GetImage();

            var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            var rect = new Rectangle(0, 0, width, height);
            BitmapData bmpData = bitmap.LockBits(rect, ImageLockMode.WriteOnly, bitmap.PixelFormat);
            try
            {
                Marshal.Copy(rawBgra, 0, bmpData.Scan0, rawBgra.Length);
            }
            finally
            {
                bitmap.UnlockBits(bmpData);
            }

            output.Add(new PrintablePage { Bitmap = bitmap });
        }
    }

    private static void SendToWindowsSpooler(
        ApprovedJobDto job,
        List<PrintablePage> pages,
        string targetPrinterName)
    {
        using var printDoc = new PrintDocument();
        printDoc.PrinterSettings.PrinterName = targetPrinterName;
        if (!printDoc.PrinterSettings.IsValid)
        {
            throw new InvalidOperationException($"Windows printer \"{targetPrinterName}\" is invalid or unavailable.");
        }

        printDoc.DocumentName = $"SoftScani - {job.CustomerDisplayLabel}";
        printDoc.PrintController = new StandardPrintController();
        printDoc.PrinterSettings.Copies = (short)Math.Clamp(job.Copies, 1, 500);
        printDoc.DefaultPageSettings.Color = job.IsColor;
        printDoc.DefaultPageSettings.Landscape =
            string.Equals(job.PageOrientation, "LANDSCAPE", StringComparison.OrdinalIgnoreCase);

        if (printDoc.PrinterSettings.CanDuplex)
        {
            printDoc.PrinterSettings.Duplex = job.IsDuplex ? Duplex.Vertical : Duplex.Simplex;
        }

        PaperSize? matchingPaper = FindMatchingPaperSize(printDoc.PrinterSettings, job.PaperSize);
        if (matchingPaper is not null)
        {
            printDoc.DefaultPageSettings.PaperSize = matchingPaper;
        }

        int currentIdx = 0;
        printDoc.PrintPage += (_, e) =>
        {
            if (e.Graphics is null || currentIdx >= pages.Count)
            {
                e.HasMorePages = false;
                return;
            }

            PrintablePage page = pages[currentIdx];
            e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            e.Graphics.SmoothingMode = SmoothingMode.HighQuality;

            if (!string.IsNullOrEmpty(page.BannerText))
            {
                using var font = new Font("Segoe UI", 14, FontStyle.Bold);
                e.Graphics.DrawString(page.BannerText, font, Brushes.Black, e.MarginBounds);
            }
            else if (page.Bitmap is not null)
            {
                Rectangle bounds = e.PageBounds;
                float scale = Math.Min((float)bounds.Width / page.Bitmap.Width, (float)bounds.Height / page.Bitmap.Height);
                int drawW = Math.Max(1, (int)(page.Bitmap.Width * scale));
                int drawH = Math.Max(1, (int)(page.Bitmap.Height * scale));
                int drawX = bounds.Left + (bounds.Width - drawW) / 2;
                int drawY = bounds.Top + (bounds.Height - drawH) / 2;
                e.Graphics.DrawImage(page.Bitmap, new Rectangle(drawX, drawY, drawW, drawH));

                if (page.IsFirstDocumentPage && string.Equals(job.JobIdMode, "HEADER_STAMP", StringComparison.OrdinalIgnoreCase))
                {
                    using var stampFont = new Font("Segoe UI", 8.5f, FontStyle.Bold);
                    e.Graphics.DrawString($"SoftScani Job: {job.CustomerDisplayLabel}", stampFont, Brushes.DimGray, 24, 14);
                }

                if (page.IsLastDocumentPage && string.Equals(job.JobIdMode, "FOOTER_TASK_END", StringComparison.OrdinalIgnoreCase))
                {
                    using var footerFont = new Font("Segoe UI", 8.5f, FontStyle.Bold);
                    e.Graphics.DrawString(
                        $"--- END OF TASK: {job.CustomerDisplayLabel} ---",
                        footerFont,
                        Brushes.DimGray,
                        24,
                        Math.Max(bounds.Bottom - 26, 20)
                    );
                }
            }

            currentIdx++;
            e.HasMorePages = currentIdx < pages.Count;
        };

        printDoc.Print();
    }

    private static PaperSize? FindMatchingPaperSize(PrinterSettings settings, string targetPaperSize)
    {
        foreach (PaperSize ps in settings.PaperSizes)
        {
            if (targetPaperSize.Equals("A4", StringComparison.OrdinalIgnoreCase) && ps.Kind == PaperKind.A4) return ps;
            if (targetPaperSize.Equals("Letter", StringComparison.OrdinalIgnoreCase) && ps.Kind == PaperKind.Letter) return ps;
            if (targetPaperSize.Equals("Legal", StringComparison.OrdinalIgnoreCase) && ps.Kind == PaperKind.Legal) return ps;
            if (ps.PaperName.Contains(targetPaperSize, StringComparison.OrdinalIgnoreCase)) return ps;
        }
        return null;
    }
}
