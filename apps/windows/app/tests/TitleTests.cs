using VisomiStack.Core;
using Xunit;

namespace VisomiStack.Tests;

public class TitleTests
{
    [Fact]
    public void ShowsProductTitle()
    {
        Assert.Equal("Visomi Stack", Home.Title);
    }
}
