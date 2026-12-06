using System.Windows;

namespace SoftScani.Installer;

public partial class SetupApp : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        bool isUninstall = e.Args.Any(a => string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase));
        var win = new SetupWindow(isUninstall);
        MainWindow = win;
        win.Show();
    }
}
