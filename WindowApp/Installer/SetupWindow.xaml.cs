using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows;
using Microsoft.Win32;

namespace SoftScani.Installer;

public partial class SetupWindow : Window
{
    private const string AppName = "SoftScani";
    private const string Publisher = "SoftScani";
    private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\SoftScani";
    private readonly bool _isUninstallMode;
    private bool _installFinished;

    public SetupWindow(bool isUninstallMode)
    {
        InitializeComponent();
        _isUninstallMode = isUninstallMode;

        string defaultDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            AppName
        );
        TxtInstallDir.Text = defaultDir;

        if (_isUninstallMode)
        {
            Loaded += (_, _) => RunUninstallPrompt();
        }
    }

    private void RunUninstallPrompt()
    {
        var confirm = MessageBox.Show(
            this,
            "Are you sure you want to uninstall SoftScani and remove its Desktop and Start Menu shortcuts?",
            "Uninstall SoftScani",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question
        );

        if (confirm != MessageBoxResult.Yes)
        {
            Close();
            return;
        }

        PanelOptions.Visibility = Visibility.Collapsed;
        PanelProgress.Visibility = Visibility.Visible;
        BtnCancel.IsEnabled = false;
        BtnAction.IsEnabled = false;
        TxtProgressTitle.Text = "Uninstalling SoftScani...";
        TxtProgressDetail.Text = "Removing files and shortcuts...";
        BarProgress.IsIndeterminate = true;

        try
        {
            TerminateRunningSoftScani();

            using RegistryKey? reg = Registry.CurrentUser.OpenSubKey(UninstallRegPath);
            string? installLocation = reg?.GetValue("InstallLocation")?.ToString();

            string desktopLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), $"{AppName}.lnk");
            if (File.Exists(desktopLink)) File.Delete(desktopLink);

            string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName);
            if (Directory.Exists(startMenuDir)) Directory.Delete(startMenuDir, recursive: true);

            Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, throwOnMissingSubKey: false);

            if (!string.IsNullOrWhiteSpace(installLocation) && Directory.Exists(installLocation))
            {
                // Schedule deferred cleanup of installLocation so running uninstaller.exe deletes cleanly
                Process.Start(new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    Arguments = $"/c ping 127.0.0.1 -n 3 > nul & rd /s /q \"{installLocation}\"",
                    CreateNoWindow = true,
                    UseShellExecute = false
                });
            }

            MessageBox.Show(this, "SoftScani has been uninstalled.", "Uninstall Complete", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"Uninstall encountered an error: {ex.Message}", "Uninstall Error", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally
        {
            Close();
        }
    }

    private void BtnBrowse_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new OpenFolderDialog
        {
            Title = "Choose SoftScani Installation Folder",
            InitialDirectory = Directory.Exists(TxtInstallDir.Text) ? TxtInstallDir.Text : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        if (dlg.ShowDialog(this) == true && !string.IsNullOrWhiteSpace(dlg.FolderName))
        {
            TxtInstallDir.Text = dlg.FolderName.TrimEnd('\\').EndsWith(AppName, StringComparison.OrdinalIgnoreCase)
                ? dlg.FolderName
                : Path.Combine(dlg.FolderName, AppName);
        }
    }

    private async void BtnAction_Click(object sender, RoutedEventArgs e)
    {
        if (_installFinished)
        {
            if (ChkLaunchFinish.IsChecked == true)
            {
                string exePath = Path.Combine(TxtInstallDir.Text.Trim(), $"{AppName}.exe");
                if (File.Exists(exePath))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exePath,
                        WorkingDirectory = Path.GetDirectoryName(exePath)!,
                        UseShellExecute = true
                    });
                }
            }
            Close();
            return;
        }

        string installDir = TxtInstallDir.Text.Trim();
        if (string.IsNullOrWhiteSpace(installDir))
        {
            MessageBox.Show(this, "Enter a valid installation directory.", "Invalid Folder", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        bool wantDesktop = ChkDesktop.IsChecked == true;
        bool wantStartMenu = ChkStartMenu.IsChecked == true;
        bool wantRunAfter = ChkRunAfter.IsChecked == true;

        PanelOptions.Visibility = Visibility.Collapsed;
        PanelProgress.Visibility = Visibility.Visible;
        BtnCancel.IsEnabled = false;
        BtnAction.IsEnabled = false;

        try
        {
            await Task.Run(() => PerformInstall(installDir, wantDesktop, wantStartMenu));

            _installFinished = true;
            ChkLaunchFinish.IsChecked = wantRunAfter;
            PanelProgress.Visibility = Visibility.Collapsed;
            PanelComplete.Visibility = Visibility.Visible;
            TxtDoneMessage.Text = $"Installed cleanly to:\n{installDir}\n\nNo external runtime dependencies required.";
            BtnAction.Content = "Finish";
            BtnAction.IsEnabled = true;
        }
        catch (Exception ex)
        {
            PanelProgress.Visibility = Visibility.Collapsed;
            PanelOptions.Visibility = Visibility.Visible;
            BtnCancel.IsEnabled = true;
            BtnAction.IsEnabled = true;
            MessageBox.Show(this, $"Installation failed:\n{ex.Message}", "Setup Error", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private void PerformInstall(string installDir, bool wantDesktop, bool wantStartMenu)
    {
        Dispatcher.Invoke(() =>
        {
            BarProgress.IsIndeterminate = true;
            TxtProgressTitle.Text = "Preparing installation...";
            TxtProgressDetail.Text = "Stopping running SoftScani tasks and cleaning old files...";
        });

        TerminateRunningSoftScani();
        CleanOldInstallFiles(installDir);
        Directory.CreateDirectory(installDir);

        Dispatcher.Invoke(() =>
        {
            BarProgress.IsIndeterminate = false;
            BarProgress.Value = 0;
            TxtProgressTitle.Text = "Installing SoftScani...";
        });

        using Stream payloadStream =
            Assembly.GetExecutingAssembly().GetManifestResourceStream("SoftScani.Installer.payload.zip")
            ?? throw new InvalidOperationException("Embedded SoftScani payload archive is missing.");

        using var archive = new ZipArchive(payloadStream, ZipArchiveMode.Read);
        int total = Math.Max(archive.Entries.Count, 1);
        int processed = 0;

        foreach (ZipArchiveEntry entry in archive.Entries)
        {
            string fullDest = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
            if (!fullDest.StartsWith(Path.GetFullPath(installDir), StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("Blocked unsafe archive entry path.");
            }

            if (string.IsNullOrEmpty(entry.Name))
            {
                Directory.CreateDirectory(fullDest);
            }
            else
            {
                Directory.CreateDirectory(Path.GetDirectoryName(fullDest)!);
                entry.ExtractToFile(fullDest, overwrite: true);
            }

            processed++;
            if (processed % 8 == 0 || processed == total)
            {
                int pct = Math.Clamp((int)Math.Round(processed * 100.0 / total), 0, 100);
                Dispatcher.Invoke(() =>
                {
                    BarProgress.Value = pct;
                    TxtProgressDetail.Text = $"Installing files... {pct}% ({processed}/{total})";
                });
            }
        }

        string installedExe = Path.Combine(installDir, $"{AppName}.exe");
        string uninstallerExe = Path.Combine(installDir, "uninstaller.exe");
        string? selfExe = Environment.ProcessPath;
        if (!string.IsNullOrWhiteSpace(selfExe) && File.Exists(selfExe))
        {
            File.Copy(selfExe, uninstallerExe, overwrite: true);
        }

        if (wantDesktop)
        {
            string desktopLnk = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                $"{AppName}.lnk"
            );
            CreateWindowsShortcut(desktopLnk, installedExe, installDir, installedExe, "SoftScani Print Agent");
        }

        if (wantStartMenu)
        {
            string startDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName);
            Directory.CreateDirectory(startDir);
            CreateWindowsShortcut(
                Path.Combine(startDir, $"{AppName}.lnk"),
                installedExe,
                installDir,
                installedExe,
                "SoftScani Print Agent"
            );
            CreateWindowsShortcut(
                Path.Combine(startDir, $"Uninstall {AppName}.lnk"),
                uninstallerExe,
                installDir,
                installedExe,
                "Uninstall SoftScani",
                "--uninstall"
            );
        }

        var asmVer = Assembly.GetExecutingAssembly().GetName().Version;
        string displayVersion = asmVer is null ? "1.0.0" : $"{asmVer.Major}.{asmVer.Minor}.{Math.Max(0, asmVer.Build)}";

        using RegistryKey reg = Registry.CurrentUser.CreateSubKey(UninstallRegPath);
        reg.SetValue("DisplayName", AppName);
        reg.SetValue("Publisher", Publisher);
        reg.SetValue("DisplayVersion", displayVersion);
        reg.SetValue("DisplayIcon", installedExe);
        reg.SetValue("InstallLocation", installDir);
        reg.SetValue("UninstallString", $"\"{uninstallerExe}\" --uninstall");
        reg.SetValue("NoModify", 1, RegistryValueKind.DWord);
        reg.SetValue("NoRepair", 1, RegistryValueKind.DWord);
    }

    private static void CleanOldInstallFiles(string installDir)
    {
        if (!Directory.Exists(installDir)) return;

        string? selfExe = Environment.ProcessPath;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                foreach (string file in Directory.GetFiles(installDir, "*", SearchOption.AllDirectories))
                {
                    if (!string.IsNullOrWhiteSpace(selfExe) &&
                        string.Equals(Path.GetFullPath(file), Path.GetFullPath(selfExe), StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    File.SetAttributes(file, FileAttributes.Normal);
                    File.Delete(file);
                }

                foreach (string dir in Directory.GetDirectories(installDir))
                {
                    Directory.Delete(dir, recursive: true);
                }
                return;
            }
            catch (IOException) when (attempt < 2)
            {
                Thread.Sleep(500);
            }
            catch (UnauthorizedAccessException) when (attempt < 2)
            {
                Thread.Sleep(500);
            }
        }
    }

    private static void TerminateRunningSoftScani()
    {
        foreach (string procName in new[] { "SoftScani", "SoftScani.PrintAgent" })
        {
            foreach (Process p in Process.GetProcessesByName(procName))
            {
                try
                {
                    p.Kill(entireProcessTree: true);
                    p.WaitForExit(5000);
                }
                catch
                {
                    // Ignore already-exited processes
                }
                finally
                {
                    p.Dispose();
                }
            }
        }
        Thread.Sleep(400);
    }

    private static void CreateWindowsShortcut(
        string shortcutPath,
        string targetPath,
        string workingDirectory,
        string iconLocation,
        string description,
        string arguments = "")
    {
        Type? shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType is null) return;

        object? shell = Activator.CreateInstance(shellType);
        if (shell is null) return;

        object? shortcut = shellType.InvokeMember(
            "CreateShortcut",
            BindingFlags.InvokeMethod,
            null,
            shell,
            [shortcutPath]
        );
        if (shortcut is null) return;

        Type scType = shortcut.GetType();
        scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, [targetPath]);
        scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, [workingDirectory]);
        scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, [$"{iconLocation},0"]);
        scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, [description]);
        if (!string.IsNullOrEmpty(arguments))
        {
            scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, [arguments]);
        }
        scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
    }

    private void BtnCancel_Click(object sender, RoutedEventArgs e) => Close();
}
