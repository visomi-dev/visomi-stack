using System.Diagnostics;
using FlaUI.Core;
using FlaUI.Core.Tools;
using FlaUI.UIA3;
using Xunit;

namespace VisomiStack.E2E;

public class TitleTests
{
    [Fact]
    public void ShowsAccessibleTitle()
    {
        var executable = Environment.GetEnvironmentVariable("APP_EXECUTABLE");
        Assert.NotNull(executable);

        using var app = Application.Launch(new ProcessStartInfo(executable)
        {
            WorkingDirectory = Path.GetDirectoryName(executable) ?? string.Empty
        });
        try
        {
            using var automation = new UIA3Automation();
            var timeout = TimeSpan.FromSeconds(20);
            var window = app.GetMainWindow(automation, timeout);
            Assert.NotNull(window);
            Assert.Equal("Visomi Stack", window.Title);

            var title = Retry.WhileNull(
                () => window.FindFirstDescendant(condition => condition.ByAutomationId("home-title")),
                timeout).Result;
            Assert.NotNull(title);
            Assert.Equal("Visomi Stack", title.Name);
        }
        finally
        {
            app.Kill();
        }
    }
}
