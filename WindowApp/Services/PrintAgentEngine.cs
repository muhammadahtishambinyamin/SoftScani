using System.Collections.Concurrent;
using System.Reflection;
using SoftScani.PrintAgent.Models;

namespace SoftScani.PrintAgent.Services;

public sealed class ManualDuplexPromptArgs
{
    public string PrinterName { get; init; } = string.Empty;
    public string PrinterPoolType { get; init; } = "B&W";
    public string CustomerDisplayLabel { get; init; } = string.Empty;
    public int TokenNumber { get; init; }
    public int SheetsToReinsert { get; init; }
    public int EvenPagesCount { get; init; }
    public Func<bool, Task> ResolveCallback { get; init; } = _ => Task.CompletedTask;
}

public sealed class PrintAgentStatusSnapshot
{
    public bool IsRunning { get; init; }
    public bool IsPaused { get; init; }
    public bool IsConfigured { get; init; }
    public bool IsConnected { get; init; }
    public bool SubscriptionAllowed { get; init; }
    public bool PrioritiesConfigured { get; init; }
    public string ShopName { get; init; } = "—";
    public string ShopCode { get; init; } = "—";
    public string UserEmail { get; init; } = string.Empty;
    public string JobIdMode { get; init; } = "—";
    public DateTime? LastHeartbeatAt { get; init; }
    public int JobsPrintedSession { get; init; }
    public List<PrinterReportDto> LocalPrinters { get; init; } = [];
    public List<RemotePrinterConfigDto> ConfiguredPrinters { get; init; } = [];
    public string? LastError { get; init; }
}

public sealed class PrintAgentEngine : IDisposable
{
    private readonly AgentApiClient _api = new();
    private readonly CancellationTokenSource _shutdownCts = new();
    private CancellationTokenSource? _cts;
    private Task? _loopTask;
    private readonly SemaphoreSlim _cycleLock = new(1, 1);
    private readonly SemaphoreSlim _beepQueueLock = new(1, 1);
    private readonly ConcurrentDictionary<string, byte> _pausedPrintersForFlip = new(StringComparer.OrdinalIgnoreCase);

    private AgentConfig _activeConfig = new();
    private volatile bool _isPaused;
    private int _jobsPrintedSession;
    private HeartbeatSyncDto? _lastSync;
    private List<PrinterReportDto> _lastLocalPrinters = [];
    private DateTime? _lastHeartbeatAt;
    private string? _lastError;

    public event Action<AgentLogEntry>? OnLog;
    public event Action<PrintAgentStatusSnapshot>? OnStatusUpdated;
    public event Action<ManualDuplexPromptArgs?>? OnManualDuplexPrompt;

    public AgentConfig CurrentConfig => _activeConfig;
    public bool IsPaused => _isPaused;
    public HeartbeatSyncDto? LastSync => _lastSync;

    public Task<AgentLoginResponseDto> AuthenticateVendorAsync(
        string apiBaseUrl,
        string payloadEncKey,
        string email,
        string password,
        CancellationToken ct = default)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(_shutdownCts.Token, ct);
        return _api.LoginVendorAsync(apiBaseUrl, payloadEncKey, email, password, linked.Token);
    }

    public async Task StartServiceForShopAsync(
        string apiBaseUrl,
        string payloadEncKey,
        string sessionToken,
        string email,
        string shopId,
        int pollIntervalSeconds)
    {
        await StopServiceAsync();

        var pairRes = await _api.PairShopAsync(apiBaseUrl, payloadEncKey, sessionToken, shopId, _shutdownCts.Token);
        if (pairRes.Pairing is null)
        {
            throw new InvalidOperationException("Server did not return shop pairing credentials.");
        }

        var pairing = pairRes.Pairing;
        _activeConfig = new AgentConfig
        {
            ApiBaseUrl = apiBaseUrl.Trim().TrimEnd('/'),
            PayloadEncKey = payloadEncKey.Trim(),
            ShopId = pairing.ShopId,
            ShopCode = pairing.ShopCode,
            ShopName = pairing.ShopName,
            UserEmail = email.Trim(),
            AgentSecret = pairing.AgentSecret,
            PollIntervalSeconds = Math.Clamp(pollIntervalSeconds, 2, 60),
            PrioritiesConfigured = pairing.HasConfiguredPrinters
        };
        _isPaused = false;
        _jobsPrintedSession = 0;
        _lastSync = null;
        _lastHeartbeatAt = null;
        _lastError = null;

        EmitLog("SUCCESS", $"Print Service started for {pairing.ShopCode} — {pairing.ShopName}.");
        _cts = CancellationTokenSource.CreateLinkedTokenSource(_shutdownCts.Token);
        _loopTask = Task.Run(() => RunLoopAsync(_cts.Token), _cts.Token);
        await RunCycleAsync(_cts.Token);
    }

    public async Task StopServiceAsync()
    {
        if (_cts is not null)
        {
            _cts.Cancel();
            if (_loopTask is not null)
            {
                try
                {
                    await _loopTask.WaitAsync(TimeSpan.FromMilliseconds(500));
                }
                catch
                {
                    // Do not stall UI shutdown on lingering network I/O
                }
            }
            _cts.Dispose();
            _cts = null;
            _loopTask = null;
        }
        _activeConfig = new AgentConfig();
        _lastSync = null;
        _lastError = null;
        EmitSnapshot();
    }

    public void ShutdownImmediately()
    {
        try
        {
            _shutdownCts.Cancel();
            _cts?.Cancel();
            _api.Dispose();
        }
        catch
        {
            // Ignore shutdown races cleanly
        }
    }

    public void SetPaused(bool paused)
    {
        _isPaused = paused;
        EmitLog(paused ? "WARN" : "INFO", paused ? "Auto-printing paused by user." : "Auto-printing resumed.");
        EmitSnapshot();
    }

    public async Task TriggerImmediateSyncAsync()
    {
        if (_cts is null || _cts.IsCancellationRequested) return;
        await RunCycleAsync(_cts.Token);
    }

    public async Task SavePrinterPrioritiesAsync(
        IReadOnlyList<ConfiguredPrinterRule> bwRules,
        IReadOnlyList<ConfiguredPrinterRule> colorRules)
    {
        await _cycleLock.WaitAsync();
        try
        {
            if (!_activeConfig.IsConfigured)
            {
                throw new InvalidOperationException("Select a shop first before saving printer priorities.");
            }

            _lastLocalPrinters = WindowsPrinterDiscovery.DiscoverLocalPrinters();
            var localByName = _lastLocalPrinters.ToDictionary(p => p.OsPrinterName, StringComparer.OrdinalIgnoreCase);

            var payload = new List<ConfiguredPrinterPayload>(bwRules.Count + colorRules.Count);
            void AppendPool(IReadOnlyList<ConfiguredPrinterRule> list, string poolType)
            {
                for (int i = 0; i < list.Count; i++)
                {
                    var r = list[i];
                    localByName.TryGetValue(r.OsPrinterName, out var local);
                    payload.Add(new ConfiguredPrinterPayload
                    {
                        OsPrinterName = r.OsPrinterName,
                        DisplayName = string.IsNullOrWhiteSpace(r.DisplayName) ? r.OsPrinterName : r.DisplayName.Trim(),
                        PrinterType = poolType,
                        Priority = i + 1,
                        SupportsDuplex = r.SupportsDuplex,
                        SupportedPaperSizes = r.SupportedPaperSizes.Count > 0 ? r.SupportedPaperSizes : ["A4", "Letter"],
                        MaxQueueThreshold = Math.Clamp(r.MaxQueueThreshold, 1, 200),
                        IsEnabled = r.IsEnabled,
                        IsDefaultFallback = r.IsDefaultFallback,
                        SpoolerStatus = local?.SpoolerStatus ?? r.SpoolerStatus,
                        WorkOffline = local?.WorkOffline ?? r.WorkOffline,
                        JobsInQueue = local?.JobsInQueue ?? r.JobsInQueue
                    });
                }
            }

            AppendPool(bwRules, "BW");
            AppendPool(colorRules, "COLOR");

            var res = await _api.ConfigurePrintersAsync(_activeConfig, payload, CancellationToken.None);
            _lastSync = res.Sync;
            _lastHeartbeatAt = DateTime.Now;
            _lastError = null;
            _activeConfig.PrioritiesConfigured = payload.Any(p => p.IsEnabled);

            EmitLog(
                _activeConfig.PrioritiesConfigured ? "SUCCESS" : "WARN",
                _activeConfig.PrioritiesConfigured
                    ? $"Saved B&W ({bwRules.Count}) & Color ({colorRules.Count}) priority queues. Routing strictly by print color type."
                    : "No enabled printers saved. Auto-printing waiting for printer setup."
            );
            EmitSnapshot();
        }
        finally
        {
            _cycleLock.Release();
        }
    }

    private async Task RunLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            int delaySec = Math.Clamp(_activeConfig.PollIntervalSeconds, 2, 60);
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(delaySec), ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            if (ct.IsCancellationRequested) break;
            await RunCycleAsync(ct);
        }
    }

    private async Task RunCycleAsync(CancellationToken ct)
    {
        if (!_activeConfig.IsConfigured) return;
        if (!await _cycleLock.WaitAsync(0, ct)) return;
        try
        {
            _lastLocalPrinters = WindowsPrinterDiscovery.DiscoverLocalPrinters();

            List<PrinterReportDto>? healthReport = null;
            if (_activeConfig.PrioritiesConfigured && _lastSync?.Printers is { Count: > 0 })
            {
                var configuredSet = _lastSync.Printers
                    .Select(p => p.OsPrinterName)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
                healthReport = _lastLocalPrinters
                    .Where(p => configuredSet.Contains(p.OsPrinterName))
                    .ToList();
            }

            string version = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "1.0.0";
            var hb = await _api.SendHeartbeatAsync(_activeConfig, version, Environment.MachineName, healthReport, ct);

            _lastSync = hb.Sync;
            _lastHeartbeatAt = DateTime.Now;
            _lastError = null;
            _activeConfig.PrioritiesConfigured = (_lastSync?.Printers ?? []).Any(p => p.IsEnabled);
            EmitSnapshot();

            if (_lastSync is null || !_lastSync.SubscriptionAllowed || !_activeConfig.PrioritiesConfigured || _isPaused)
            {
                return;
            }

            var pollRes = await _api.PollApprovedJobsAsync(_activeConfig, ct);
            foreach (var job in pollRes.Jobs)
            {
                if (ct.IsCancellationRequested || _isPaused) break;
                await ProcessSingleApprovedJobAsync(job, _lastSync.Printers, _lastLocalPrinters, ct);
            }
        }
        catch (OperationCanceledException)
        {
            // Clean exit on close or shop switch
        }
        catch (Exception ex)
        {
            _lastError = ex.Message;
            EmitLog("ERROR", $"Sync failed: {ex.Message}");
            EmitSnapshot();
        }
        finally
        {
            _cycleLock.Release();
        }
    }

    private async Task ProcessSingleApprovedJobAsync(
        ApprovedJobDto job,
        List<RemotePrinterConfigDto> portalPrinters,
        List<PrinterReportDto> localPrinters,
        CancellationToken ct)
    {
        var (selectedPrinter, selectionFailure) = WindowsPrinterDiscovery.SelectTargetPrinter(job, portalPrinters, localPrinters);
        if (selectedPrinter is null)
        {
            string reason = selectionFailure ?? "No eligible healthy printer in matching Color/B&W pool.";
            EmitLog("ERROR", $"Job {job.CustomerDisplayLabel} failed routing: {reason}");
            try { await _api.FailJobAsync(_activeConfig, job.JobId, reason, ct); } catch { /* ignore */ }
            return;
        }

        // If THIS printer is paused waiting for a manual duplex flip, hold jobs ONLY for this printer while others keep working!
        if (_pausedPrintersForFlip.ContainsKey(selectedPrinter.OsPrinterName))
        {
            return;
        }

        try
        {
            bool claimed = await _api.ClaimJobAsync(_activeConfig, job.JobId, selectedPrinter.OsPrinterName, ct);
            if (!claimed) return;

            string poolTag = selectedPrinter.EffectivePrinterType;
            EmitLog("INFO", $"Printing {job.CustomerDisplayLabel} [{poolTag} #{selectedPrinter.Priority}] ({job.TotalPages}p x {job.Copies}) -> {selectedPrinter.DisplayName}");

            var filesInMemory = new List<(JobFileDto Meta, byte[] Bytes)>(job.Files.Count);
            foreach (var f in job.Files)
            {
                byte[] fileBytes = await _api.DownloadEphemeralBytesAsync(f.SignedUrl, ct);
                filesInMemory.Add((f, fileBytes));
            }

            int totalRendered = PdfSilentPrinter.GetRenderedPageCount(filesInMemory);
            bool needsManualDuplex = job.IsDuplex && !selectedPrinter.SupportsDuplex && totalRendered > 1;

            if (!needsManualDuplex)
            {
                PdfSilentPrinter.PrintJobInMemory(job, filesInMemory, selectedPrinter.OsPrinterName);
                ClearFileMemory(filesInMemory);
                await _api.CompleteJobAsync(_activeConfig, job.JobId, selectedPrinter.OsPrinterName, ct);
                Interlocked.Increment(ref _jobsPrintedSession);
                EmitLog("SUCCESS", $"Completed & purged cloud storage for {job.CustomerDisplayLabel}.");
                EmitSnapshot();
                return;
            }

            // Lock ONLY this printer and execute Pass 1 + serialized beep prompt on a background task so other printers never stall!
            _pausedPrintersForFlip[selectedPrinter.OsPrinterName] = 1;
            _ = Task.Run(() => RunManualDuplexWorkflowAsync(job, selectedPrinter, filesInMemory, totalRendered, ct), ct);
        }
        catch (Exception ex)
        {
            EmitLog("ERROR", $"Print error on {job.CustomerDisplayLabel}: {ex.Message}");
            try { await _api.FailJobAsync(_activeConfig, job.JobId, ex.Message, ct); } catch { /* ignore */ }
        }
    }

    private async Task RunManualDuplexWorkflowAsync(
        ApprovedJobDto job,
        RemotePrinterConfigDto selectedPrinter,
        List<(JobFileDto Meta, byte[] Bytes)> filesInMemory,
        int totalRendered,
        CancellationToken ct)
    {
        try
        {
            int evenCount = totalRendered / 2;
            int totalFlipSheets = evenCount * Math.Max(1, job.Copies);
            EmitLog("WARN", $"[MANUAL DUPLEX PASS 1] Printing odd pages to {selectedPrinter.DisplayName} ({selectedPrinter.EffectivePrinterType})...");
            PdfSilentPrinter.PrintManualDuplexPass(job, filesInMemory, selectedPrinter.OsPrinterName, oddPassOnly: true);

            bool shouldContinue = await WaitInSerializedBeepQueueAsync(
                selectedPrinter,
                job,
                sheetsToReinsert: totalFlipSheets,
                evenCount * Math.Max(1, job.Copies),
                ct
            );

            if (!shouldContinue)
            {
                throw new InvalidOperationException("Manual duplex cancelled by operator.");
            }

            EmitLog("INFO", $"[MANUAL DUPLEX PASS 2] Printing {evenCount} back side(s) on {selectedPrinter.DisplayName}...");
            PdfSilentPrinter.PrintManualDuplexPass(job, filesInMemory, selectedPrinter.OsPrinterName, oddPassOnly: false);

            await _api.CompleteJobAsync(_activeConfig, job.JobId, selectedPrinter.OsPrinterName, ct);
            Interlocked.Increment(ref _jobsPrintedSession);
            EmitLog("SUCCESS", $"Completed manual duplex print for {job.CustomerDisplayLabel} on {selectedPrinter.DisplayName}.");
            EmitSnapshot();
        }
        catch (Exception ex)
        {
            EmitLog("ERROR", $"Manual duplex failed on {selectedPrinter.DisplayName}: {ex.Message}");
            try { await _api.FailJobAsync(_activeConfig, job.JobId, ex.Message, CancellationToken.None); } catch { /* ignore */ }
        }
        finally
        {
            ClearFileMemory(filesInMemory);
            _pausedPrintersForFlip.TryRemove(selectedPrinter.OsPrinterName, out _);
        }
    }

    private async Task<bool> WaitInSerializedBeepQueueAsync(
        RemotePrinterConfigDto printer,
        ApprovedJobDto job,
        int sheetsToReinsert,
        int evenCount,
        CancellationToken ct)
    {
        await _beepQueueLock.WaitAsync(ct);
        try
        {
            var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            OnManualDuplexPrompt?.Invoke(new ManualDuplexPromptArgs
            {
                PrinterName = printer.DisplayName,
                PrinterPoolType = printer.EffectivePrinterType,
                CustomerDisplayLabel = job.CustomerDisplayLabel,
                TokenNumber = job.TokenNumber,
                SheetsToReinsert = sheetsToReinsert,
                EvenPagesCount = evenCount,
                ResolveCallback = (proceed) =>
                {
                    tcs.TrySetResult(proceed);
                    return Task.CompletedTask;
                }
            });

            PlayAlertBeepTriple();
            using var reg = ct.Register(() => tcs.TrySetCanceled());
            return await tcs.Task;
        }
        finally
        {
            OnManualDuplexPrompt?.Invoke(null);
            _beepQueueLock.Release();
        }
    }

    public static void PlayAlertBeepTriple()
    {
        Task.Run(() =>
        {
            try
            {
                for (int i = 0; i < 3; i++)
                {
                    Console.Beep(1180, 190);
                    Thread.Sleep(110);
                }
            }
            catch
            {
                System.Media.SystemSounds.Exclamation.Play();
            }
        });
    }

    private static void ClearFileMemory(List<(JobFileDto Meta, byte[] Bytes)> filesInMemory)
    {
        for (int i = 0; i < filesInMemory.Count; i++)
        {
            Array.Clear(filesInMemory[i].Bytes, 0, filesInMemory[i].Bytes.Length);
        }
        filesInMemory.Clear();
    }

    private void EmitLog(string level, string message)
    {
        OnLog?.Invoke(new AgentLogEntry
        {
            Timestamp = DateTime.Now.ToString("HH:mm:ss"),
            Level = level,
            Message = message
        });
    }

    private void EmitSnapshot()
    {
        OnStatusUpdated?.Invoke(new PrintAgentStatusSnapshot
        {
            IsRunning = _cts is not null && !_cts.IsCancellationRequested,
            IsPaused = _isPaused,
            IsConfigured = _activeConfig.IsConfigured,
            IsConnected = _activeConfig.IsConfigured && _lastSync is not null && string.IsNullOrEmpty(_lastError),
            SubscriptionAllowed = _lastSync?.SubscriptionAllowed ?? false,
            PrioritiesConfigured = _activeConfig.PrioritiesConfigured,
            ShopName = _lastSync?.ShopName ?? (!string.IsNullOrWhiteSpace(_activeConfig.ShopName) ? _activeConfig.ShopName : "—"),
            ShopCode = _lastSync?.ShopCode ?? (!string.IsNullOrWhiteSpace(_activeConfig.ShopCode) ? _activeConfig.ShopCode : "—"),
            UserEmail = _activeConfig.UserEmail,
            JobIdMode = _lastSync?.JobIdMode ?? "—",
            LastHeartbeatAt = _lastHeartbeatAt,
            JobsPrintedSession = _jobsPrintedSession,
            LocalPrinters = [.. _lastLocalPrinters],
            ConfiguredPrinters = [.. (_lastSync?.Printers ?? [])],
            LastError = _lastError
        });
    }

    public void Dispose()
    {
        _shutdownCts.Cancel();
        _cts?.Cancel();
        _cts?.Dispose();
        _shutdownCts.Dispose();
        _api.Dispose();
        _cycleLock.Dispose();
    }
}
