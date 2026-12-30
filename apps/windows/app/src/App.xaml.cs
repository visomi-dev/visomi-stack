using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using VisomiStack.Core;

namespace VisomiStack;

public partial class App : Application
{
    private Window? _window;

    public App()
    {
        InitializeComponent();
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        var title = new TextBlock
        {
            Text = Home.Title,
            FontSize = 32,
            Margin = new Thickness(24)
        };
        AutomationProperties.SetHeadingLevel(title, AutomationHeadingLevel.Level1);
        AutomationProperties.SetAutomationId(title, "home-title");

        _window = new Window
        {
            Title = Home.Title,
            Content = title
        };
        _window.Activate();
    }
}
