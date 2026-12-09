using System.Collections.ObjectModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SoftScani.PrintAgent.Models;
using SoftScani.PrintAgent.Services;
using MediaBrush = System.Windows.Media.Brush;

namespace SoftScani.PrintAgent;

public partial class MainWindow : Window
{
    private readonly PrintAgentEngine _engine;
    private PersistedCredentialsConfig _persistedCreds;

    private readonly ObservableCollection<AgentLogEntry> _logs = [];
    private readonly ObservableCollection<ConfiguredPrinterRule> _bwList = [];
    private readonly ObservableCollection<ConfiguredPrinterRule> _colorList = [];
    private bool _listsInitializedFromSync;
    private bool _listsDirty;

    private string _sessionToken = string.Empty;
    private string _activeEmail = string.Empty;
    private ManualDuplexPromptArgs? _activeDuplexPrompt;

    public MainWindow(PrintAgentEngine engine, PersistedCredentialsConfig persistedCreds)
    {
        InitializeComponent();
        _engine = engine;
        _persistedCreds = persistedCreds;

        GridLogs.ItemsSource = _logs;
        GridBwPrinters.ItemsSource = _bwList;
        GridColorPrinters.ItemsSource = _colorList;

        if (!string.IsNullOrWhiteSpace(_persistedCreds.SavedEmail))
        {
            TxtLoginEmail.Text = _persistedCreds.SavedEmail;
        }

        _engine.OnLog += entry => Dispatcher.BeginInvoke(() =>
        {
            _logs.Insert(0, entry);
            while (_logs.Count > 250)
            {
                _logs.RemoveAt(_logs.Count - 1);
            }
        });

        _engine.OnStatusUpdated += snap => Dispatcher.BeginInvoke(() => ApplyStatusSnapshot(snap));
        _engine.OnManualDuplexPrompt += args => Dispatcher.BeginInvoke(() => ShowManualDuplexOverlay(args));

        Loaded += MainWindow_Loaded;
        Closing += (_, _) => _engine.ShutdownImmediately();
        Closed += (_, _) =>
        {
            _engine.ShutdownImmediately();
            _engine.Dispose();
            Application.Current?.Shutdown();
            Environment.Exit(0);
        };
    }

    private void ShowScreen(string screen)
    {
        ViewSplash.Visibility = screen == "SPLASH" ? Visibility.Visible : Visibility.Collapsed;
        ViewLogin.Visibility = screen == "LOGIN" ? Visibility.Visible : Visibility.Collapsed;
        ViewShopSelect.Visibility = screen == "SHOP" ? Visibility.Visible : Visibility.Collapsed;
        ViewService.Visibility = screen == "SERVICE" ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        TxtAppVersion.Text = $"v{AppUpdateService.GetCurrentVersionString()}";
        ShowScreen("SPLASH");
        TxtSplashStatus.Text = "Checking saved vendor session...";
        _ = RunStartupUpdateCheckAsync();
        await Task.Delay(750);

        if (!_persistedCreds.HasSavedLogin)
        {
            ShowScreen("LOGIN");
            TxtLoginEmail.Focus();
            return;
        }

        TxtSplashStatus.Text = $"Signing in as {_persistedCreds.SavedEmail}...";
        try
        {
            var loginRes = await _engine.AuthenticateVendorAsync(
                _persistedCreds.ApiBaseUrl,
                _persistedCreds.PayloadEncKey,
                _persistedCreds.SavedEmail,
                _persistedCreds.SavedPassword
            );

            ShowShopSelector(loginRes);
        }
        catch (Exception ex)
        {
            TxtLoginError.Text = $"Saved sign-in could not connect: {ex.Message}";
            LoginErrorBox.Visibility = Visibility.Visible;
            ShowScreen("LOGIN");
        }
    }

    private void ShowShopSelector(AgentLoginResponseDto loginRes)
    {
        _sessionToken = loginRes.SessionToken;
        _activeEmail = loginRes.User?.Email ?? _persistedCreds.SavedEmail;

        TxtShopWelcome.Text = $"Welcome, {loginRes.User?.FullName ?? "Vendor"}";
        TxtShopUserEmail.Text = _activeEmail;
        ShopErrorBox.Visibility = Visibility.Collapsed;

        ListShops.ItemsSource = loginRes.Shops;
        var lastIdx = loginRes.Shops.FindIndex(s => s.ShopId == _persistedCreds.LastSelectedShopId);
        ListShops.SelectedIndex = lastIdx >= 0 ? lastIdx : (loginRes.Shops.Count > 0 ? 0 : -1);

        // Strictly ask for which shop to start the service on every login / app start
        ShowScreen("SHOP");
    }

    private void LoginField_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            BtnSignIn_Click(sender, e);
        }
    }

    private async void BtnSignIn_Click(object sender, RoutedEventArgs e)
    {
        string email = TxtLoginEmail.Text.Trim();
        string password = PwdLoginPassword.Password;

        LoginErrorBox.Visibility = Visibility.Collapsed;

        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrEmpty(password))
        {
            TxtLoginError.Text = "Please enter your Vendor Portal email and password.";
            LoginErrorBox.Visibility = Visibility.Visible;
            return;
        }

        BtnSignIn.IsEnabled = false;
        BtnSignIn.Content = "Signing in...";
        try
        {
            var loginRes = await _engine.AuthenticateVendorAsync(
                _persistedCreds.ApiBaseUrl,
                _persistedCreds.PayloadEncKey,
                email,
                password
            );

            // Persist verified email + password DPAPI-encrypted so next launch goes straight to Shop selection
            _persistedCreds.SavedEmail = email;
            _persistedCreds.SavedPassword = password;
            DpapiConfigStore.SaveCredentials(_persistedCreds);
            PwdLoginPassword.Password = string.Empty;

            ShowShopSelector(loginRes);
        }
        catch (Exception ex)
        {
            TxtLoginError.Text = ex.Message;
            LoginErrorBox.Visibility = Visibility.Visible;
        }
        finally
        {
            BtnSignIn.IsEnabled = true;
            BtnSignIn.Content = "Sign In";
        }
    }

    private void ListShops_DoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (ListShops.SelectedItem is VendorShopOptionDto)
        {
            BtnStartShopService_Click(sender, e);
        }
    }

    private async void BtnStartShopService_Click(object sender, RoutedEventArgs e)
    {
        if (ListShops.SelectedItem is not VendorShopOptionDto chosenShop)
        {
            TxtShopError.Text = "Select a shop branch first.";
            ShopErrorBox.Visibility = Visibility.Visible;
            return;
        }

        ShopErrorBox.Visibility = Visibility.Collapsed;
        BtnStartShopService.IsEnabled = false;
        BtnStartShopService.Content = "Starting print service...";

        try
        {
            _persistedCreds.LastSelectedShopId = chosenShop.ShopId;
            DpapiConfigStore.SaveCredentials(_persistedCreds);

            _bwList.Clear();
            _colorList.Clear();
            _listsInitializedFromSync = false;
            _listsDirty = false;

            await _engine.StartServiceForShopAsync(
                _persistedCreds.ApiBaseUrl,
                _persistedCreds.PayloadEncKey,
                _sessionToken,
                _activeEmail,
                chosenShop.ShopId,
                _persistedCreds.PollIntervalSeconds
            );

            TxtServiceShopTitle.Text = $"{chosenShop.ShopCode} — {chosenShop.ShopName}";
            ShowScreen("SERVICE");

            if (_engine.CurrentConfig.PrioritiesConfigured)
            {
                SwitchServiceSection(showPrinters: false);
            }
            else
            {
                SwitchServiceSection(showPrinters: true);
            }
        }
        catch (Exception ex)
        {
            TxtShopError.Text = ex.Message;
            ShopErrorBox.Visibility = Visibility.Visible;
        }
        finally
        {
            BtnStartShopService.IsEnabled = true;
            BtnStartShopService.Content = "Start Print Service for Selected Shop";
        }
    }

    private async void BtnSwitchShop_Click(object sender, RoutedEventArgs e)
    {
        await _engine.StopServiceAsync();
        ShowScreen("SPLASH");
        TxtSplashStatus.Text = "Loading shop branches...";

        try
        {
            var loginRes = await _engine.AuthenticateVendorAsync(
                _persistedCreds.ApiBaseUrl,
                _persistedCreds.PayloadEncKey,
                _persistedCreds.SavedEmail,
                _persistedCreds.SavedPassword
            );
            ShowShopSelector(loginRes);
        }
        catch (Exception ex)
        {
            TxtLoginError.Text = ex.Message;
            LoginErrorBox.Visibility = Visibility.Visible;
            ShowScreen("LOGIN");
        }
    }

    private async void BtnSignOut_Click(object sender, RoutedEventArgs e)
    {
        await _engine.StopServiceAsync();
        _persistedCreds = DpapiConfigStore.ClearLoginCredentials(_persistedCreds);
        _sessionToken = string.Empty;
        _activeEmail = string.Empty;
        TxtLoginEmail.Text = string.Empty;
        PwdLoginPassword.Password = string.Empty;
        LoginErrorBox.Visibility = Visibility.Collapsed;
        _bwList.Clear();
        _colorList.Clear();
        _logs.Clear();
        ShowScreen("LOGIN");
        TxtLoginEmail.Focus();
    }

    private void SwitchServiceSection(bool showPrinters)
    {
        SectionActivity.Visibility = showPrinters ? Visibility.Collapsed : Visibility.Visible;
        SectionPrinters.Visibility = showPrinters ? Visibility.Visible : Visibility.Collapsed;

        BtnNavActivity.Style = (Style)FindResource(showPrinters ? "SecondaryBtn" : "PrimaryBtn");
        BtnNavPrinters.Style = (Style)FindResource(showPrinters ? "PrimaryBtn" : "SecondaryBtn");
    }

    private void BtnShowActivitySection_Click(object sender, RoutedEventArgs e) => SwitchServiceSection(false);
    private void BtnShowPrintersSection_Click(object sender, RoutedEventArgs e) => SwitchServiceSection(true);

    private void ApplyStatusSnapshot(PrintAgentStatusSnapshot snap)
    {
        int bwCount = snap.ConfiguredPrinters.Count(p => p.IsEnabled && p.EffectivePrinterType == "BW");
        int colorCount = snap.ConfiguredPrinters.Count(p => p.IsEnabled && p.EffectivePrinterType == "COLOR");
        TxtKpiPools.Text = $"{bwCount} B&W · {colorCount} Color";
        TxtKpiAvailableCount.Text = $"{snap.LocalPrinters.Count} Windows printers found";
        TxtKpiPrinted.Text = snap.JobsPrintedSession.ToString();
        TxtKpiHeartbeat.Text = snap.LastHeartbeatAt is DateTime dt ? $"Synced at {dt:HH:mm:ss}" : "Waiting for sync...";
        TxtKpiStampMode.Text = $"Mode: {snap.JobIdMode}";
        BtnPauseResume.Content = snap.IsPaused ? "Resume" : "Pause";

        GridAvailablePrinters.ItemsSource = snap.LocalPrinters;

        if (!_listsInitializedFromSync && snap.IsConnected && snap.ConfiguredPrinters.Count > 0 && !_listsDirty)
        {
            LoadPoolsFromRemote(snap.ConfiguredPrinters, snap.LocalPrinters);
            _listsInitializedFromSync = true;
        }

        if (!snap.IsConnected)
        {
            BadgeConnStatus.Background = (MediaBrush)FindResource("DynamicsWarningBg");
            TxtConnBadge.Foreground = (MediaBrush)FindResource("DynamicsWarning");
            TxtConnBadge.Text = "CONNECTING";
            TxtKpiSubscription.Text = "Connecting...";
        }
        else if (!snap.SubscriptionAllowed)
        {
            BadgeConnStatus.Background = (MediaBrush)FindResource("DynamicsDangerBg");
            TxtConnBadge.Foreground = (MediaBrush)FindResource("DynamicsDanger");
            TxtConnBadge.Text = "SUBSCRIPTION LOCKED";
            TxtKpiSubscription.Text = "Locked / Expired";
        }
        else if (!snap.PrioritiesConfigured)
        {
            BadgeConnStatus.Background = (MediaBrush)FindResource("DynamicsWarningBg");
            TxtConnBadge.Foreground = (MediaBrush)FindResource("DynamicsWarning");
            TxtConnBadge.Text = "SETUP NEEDED";
            TxtKpiSubscription.Text = "Add Printers";
        }
        else if (snap.IsPaused)
        {
            BadgeConnStatus.Background = (MediaBrush)FindResource("DynamicsWarningBg");
            TxtConnBadge.Foreground = (MediaBrush)FindResource("DynamicsWarning");
            TxtConnBadge.Text = "PAUSED";
            TxtKpiSubscription.Text = "Active (Paused)";
        }
        else
        {
            BadgeConnStatus.Background = (MediaBrush)FindResource("DynamicsSuccessBg");
            TxtConnBadge.Foreground = (MediaBrush)FindResource("DynamicsSuccess");
            TxtConnBadge.Text = "AUTO-PRINTING ON";
            TxtKpiSubscription.Text = "Active";
        }

        if (!string.IsNullOrWhiteSpace(snap.LastError))
        {
            AlertBanner.Visibility = Visibility.Visible;
            BtnBannerAction.Visibility = Visibility.Collapsed;
            TxtAlertMessage.Text = snap.LastError;
        }
        else if (snap.IsConnected && !snap.SubscriptionAllowed)
        {
            AlertBanner.Visibility = Visibility.Visible;
            BtnBannerAction.Visibility = Visibility.Collapsed;
            TxtAlertMessage.Text = "Your shop subscription is inactive or expired. Printing is paused until renewed by platform admin.";
        }
        else if (snap.IsConnected && !snap.PrioritiesConfigured)
        {
            AlertBanner.Visibility = Visibility.Visible;
            BtnBannerAction.Visibility = Visibility.Visible;
            TxtAlertMessage.Text = "Add at least one printer into the B&W Pool and/or Color Pool below and click 'Save & Apply Priorities' to begin auto-printing.";
        }
        else
        {
            AlertBanner.Visibility = Visibility.Collapsed;
            BtnBannerAction.Visibility = Visibility.Collapsed;
        }
    }

    private void LoadPoolsFromRemote(
        List<RemotePrinterConfigDto> remotePrinters,
        List<PrinterReportDto> localPrinters)
    {
        var localByName = localPrinters.ToDictionary(p => p.OsPrinterName, StringComparer.OrdinalIgnoreCase);
        _bwList.Clear();
        _colorList.Clear();

        foreach (var r in remotePrinters.OrderBy(p => p.Priority))
        {
            localByName.TryGetValue(r.OsPrinterName, out var local);
            var rule = new ConfiguredPrinterRule
            {
                Priority = r.Priority,
                PrinterType = r.EffectivePrinterType,
                OsPrinterName = r.OsPrinterName,
                DisplayName = r.DisplayName,
                SupportsDuplex = r.SupportsDuplex,
                SupportedPaperSizes = r.SupportedPaperSizes.Count > 0 ? [.. r.SupportedPaperSizes] : ["A4", "Letter"],
                MaxQueueThreshold = r.MaxQueueThreshold,
                IsEnabled = r.IsEnabled,
                IsDefaultFallback = r.IsDefaultFallback,
                SpoolerStatus = local?.SpoolerStatus ?? "UNKNOWN",
                WorkOffline = local?.WorkOffline ?? false,
                JobsInQueue = local?.JobsInQueue ?? 0
            };

            if (rule.PrinterType == "COLOR") _colorList.Add(rule);
            else _bwList.Add(rule);
        }

        RenumberPool(_bwList, GridBwPrinters);
        RenumberPool(_colorList, GridColorPrinters);
    }

    private static void RenumberPool(ObservableCollection<ConfiguredPrinterRule> pool, DataGrid grid)
    {
        for (int i = 0; i < pool.Count; i++)
        {
            pool[i].Priority = i + 1;
        }
        grid.Items.Refresh();
    }

    private void AddSelectedToPool(ObservableCollection<ConfiguredPrinterRule> targetPool, DataGrid targetGrid, string poolType)
    {
        if (GridAvailablePrinters.SelectedItem is not PrinterReportDto selected)
        {
            MessageBox.Show(this, "Select a printer from Available Windows Printers first.", "Select Printer", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        if (targetPool.Any(p => string.Equals(p.OsPrinterName, selected.OsPrinterName, StringComparison.OrdinalIgnoreCase)))
        {
            MessageBox.Show(this, $"\"{selected.OsPrinterName}\" is already in the {poolType} Priority Pool.", "Already Added", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        _listsDirty = true;
        targetPool.Add(new ConfiguredPrinterRule
        {
            Priority = targetPool.Count + 1,
            PrinterType = poolType,
            OsPrinterName = selected.OsPrinterName,
            DisplayName = selected.DisplayName,
            SupportsDuplex = selected.SupportsDuplex,
            SupportedPaperSizes = [.. selected.SupportedPaperSizes],
            MaxQueueThreshold = 5,
            IsEnabled = true,
            IsDefaultFallback = targetPool.Count == 0,
            SpoolerStatus = selected.SpoolerStatus,
            WorkOffline = selected.WorkOffline,
            JobsInQueue = selected.JobsInQueue
        });
        RenumberPool(targetPool, targetGrid);
    }

    private void MoveInPool(ObservableCollection<ConfiguredPrinterRule> pool, DataGrid grid, int delta)
    {
        int idx = grid.SelectedIndex;
        int next = idx + delta;
        if (idx < 0 || next < 0 || next >= pool.Count) return;
        _listsDirty = true;
        pool.Move(idx, next);
        RenumberPool(pool, grid);
        grid.SelectedIndex = next;
    }

    private void RemoveFromPool(ObservableCollection<ConfiguredPrinterRule> pool, DataGrid grid)
    {
        int idx = grid.SelectedIndex;
        if (idx < 0 || idx >= pool.Count) return;
        _listsDirty = true;
        pool.RemoveAt(idx);
        RenumberPool(pool, grid);
    }

    private void BtnAddToBw_Click(object sender, RoutedEventArgs e) => AddSelectedToPool(_bwList, GridBwPrinters, "BW");
    private void BtnAddToColor_Click(object sender, RoutedEventArgs e) => AddSelectedToPool(_colorList, GridColorPrinters, "COLOR");
    private void BtnBwUp_Click(object sender, RoutedEventArgs e) => MoveInPool(_bwList, GridBwPrinters, -1);
    private void BtnBwDown_Click(object sender, RoutedEventArgs e) => MoveInPool(_bwList, GridBwPrinters, 1);
    private void BtnBwRemove_Click(object sender, RoutedEventArgs e) => RemoveFromPool(_bwList, GridBwPrinters);
    private void BtnColorUp_Click(object sender, RoutedEventArgs e) => MoveInPool(_colorList, GridColorPrinters, -1);
    private void BtnColorDown_Click(object sender, RoutedEventArgs e) => MoveInPool(_colorList, GridColorPrinters, 1);
    private void BtnColorRemove_Click(object sender, RoutedEventArgs e) => RemoveFromPool(_colorList, GridColorPrinters);

    private async void BtnSavePriorities_Click(object sender, RoutedEventArgs e)
    {
        BtnSavePriorities.IsEnabled = false;
        try
        {
            GridBwPrinters.CommitEdit();
            GridColorPrinters.CommitEdit();
            await _engine.SavePrinterPrioritiesAsync([.. _bwList], [.. _colorList]);
            _listsDirty = false;
            _listsInitializedFromSync = true;
            SwitchServiceSection(showPrinters: false);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"Failed to save priorities: {ex.Message}", "Save Error", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally
        {
            BtnSavePriorities.IsEnabled = true;
        }
    }

    private void ShowUpdateSplash(string status, string detail, int? percent)
    {
        Dispatcher.Invoke(() =>
        {
            ShowScreen("SPLASH");
            TxtSplashStatus.Text = status;
            if (string.IsNullOrWhiteSpace(detail))
            {
                TxtSplashSubDetail.Visibility = Visibility.Collapsed;
                TxtSplashSubDetail.Text = string.Empty;
            }
            else
            {
                TxtSplashSubDetail.Visibility = Visibility.Visible;
                TxtSplashSubDetail.Text = detail;
            }

            if (percent.HasValue)
            {
                BarSplash.IsIndeterminate = false;
                BarSplash.Value = percent.Value;
            }
            else
            {
                BarSplash.IsIndeterminate = true;
            }
        });
    }

    private async Task PrepareForUpdateDownloadAsync()
    {
        await _engine.StopServiceAsync();
        ShowUpdateSplash("Preparing update...", "Stopping print service cleanly...", null);
    }

    private async Task RunStartupUpdateCheckAsync()
    {
        var info = await AppUpdateService.CheckAndPromptUpdateAsync(
            _persistedCreds.ApiBaseUrl,
            silentOnErrorOrUpToDate: true,
            onBeforeDownloadStart: PrepareForUpdateDownloadAsync,
            onProgress: ShowUpdateSplash
        );
        if (info is not null &&
            Version.TryParse(info.LatestVersion.TrimStart('v', 'V'), out var latest) &&
            Version.TryParse(AppUpdateService.GetCurrentVersionString(), out var current) &&
            latest > current)
        {
            BtnCheckUpdate.Content = $"Update v{info.LatestVersion}";
        }
    }

    private async void BtnCheckUpdate_Click(object sender, RoutedEventArgs e)
    {
        BtnCheckUpdate.IsEnabled = false;
        BtnCheckUpdate.Content = "Checking...";
        try
        {
            var info = await AppUpdateService.CheckAndPromptUpdateAsync(
                _persistedCreds.ApiBaseUrl,
                silentOnErrorOrUpToDate: false,
                onBeforeDownloadStart: PrepareForUpdateDownloadAsync,
                onProgress: ShowUpdateSplash
            );
            if (info is not null &&
                Version.TryParse(info.LatestVersion.TrimStart('v', 'V'), out var latest) &&
                Version.TryParse(AppUpdateService.GetCurrentVersionString(), out var current) &&
                latest > current)
            {
                BtnCheckUpdate.Content = $"Update v{info.LatestVersion}";
            }
            else
            {
                BtnCheckUpdate.Content = "Check Update";
            }
        }
        finally
        {
            BtnCheckUpdate.IsEnabled = true;
        }
    }

    private void ShowManualDuplexOverlay(ManualDuplexPromptArgs? args)
    {
        _activeDuplexPrompt = args;
        if (args is null)
        {
            OverlayManualDuplex.Visibility = Visibility.Collapsed;
            return;
        }
        TxtDuplexPool.Text = $"{args.PrinterPoolType} POOL";
        TxtDuplexPrinterName.Text = $"Printer: {args.PrinterName}";
        TxtDuplexJobLabel.Text = $"Job: {args.CustomerDisplayLabel}";
        TxtDuplexInstruction.Text =
            $"Pass 1 (odd side) finished on \"{args.PrinterName}\".\n" +
            $"Take {args.SheetsToReinsert} printed sheet(s) from output, flip opposite side into the input tray, then click Continue to print {args.EvenPagesCount} back page(s).";
        OverlayManualDuplex.Visibility = Visibility.Visible;
        Activate();
    }

    private void BtnReplayBeep_Click(object sender, RoutedEventArgs e) => PrintAgentEngine.PlayAlertBeepTriple();

    private async void BtnDuplexContinue_Click(object sender, RoutedEventArgs e)
    {
        var prompt = _activeDuplexPrompt;
        OverlayManualDuplex.Visibility = Visibility.Collapsed;
        if (prompt is not null) await prompt.ResolveCallback(true);
    }

    private async void BtnDuplexCancel_Click(object sender, RoutedEventArgs e)
    {
        var prompt = _activeDuplexPrompt;
        OverlayManualDuplex.Visibility = Visibility.Collapsed;
        if (prompt is not null) await prompt.ResolveCallback(false);
    }

    private void BtnPauseResume_Click(object sender, RoutedEventArgs e) => _engine.SetPaused(!_engine.IsPaused);
    private void BtnClearLog_Click(object sender, RoutedEventArgs e) => _logs.Clear();

    private void BtnTestPrint_Click(object sender, RoutedEventArgs e)
    {
        if (GridAvailablePrinters.SelectedItem is not PrinterReportDto row)
        {
            MessageBox.Show(this, "Select a printer from Available Windows Printers first.", "Test Print", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        try
        {
            string shopName = _engine.LastSync?.ShopName ?? "SoftScani Shop";
            PdfSilentPrinter.PrintTestPage(row.OsPrinterName, shopName);
            MessageBox.Show(this, $"Test page queued silently to \"{row.OsPrinterName}\".", "Test Print Sent", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"Test print failed: {ex.Message}", "Printer Error", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }
}
