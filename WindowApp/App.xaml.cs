using System.IO;
using System.Windows;
using SoftScani.PrintAgent.Services;

namespace SoftScani.PrintAgent;

public partial class App : Application
{
    private PrintAgentEngine? _engine;

    private static string LogPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SoftScani", "runtime.log");

    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += (_, args) =>
        {
            LogRuntime($"UI Exception: {args.Exception}");
            args.Handled = true;
            MessageBox.Show($"SoftScani encountered an unexpected error:\n{args.Exception.Message}", "SoftScani Error", MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown(1);
        };

        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            LogRuntime($"Fatal Exception: {args.ExceptionObject}");
        };

        base.OnStartup(e);

        try
        {
            var persistedCreds = DpapiConfigStore.LoadCredentials();
            _engine = new PrintAgentEngine();

            var mainWindow = new MainWindow(_engine, persistedCreds);
            MainWindow = mainWindow;
            mainWindow.Show();
        }
        catch (Exception ex)
        {
            LogRuntime($"Startup Exception: {ex}");
            MessageBox.Show($"Startup failed:\n{ex.Message}", "SoftScani Startup Error", MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown(1);
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        if (_engine is not null)
        {
            _engine.ShutdownImmediately();
            _engine.Dispose();
            _engine = null;
        }
        base.OnExit(e);
        Environment.Exit(0);
    }

    private static void LogRuntime(string msg)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            File.AppendAllText(LogPath, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {msg}{Environment.NewLine}");
        }
        catch
        {
            // Ignore logging failures
        }
    }
}
