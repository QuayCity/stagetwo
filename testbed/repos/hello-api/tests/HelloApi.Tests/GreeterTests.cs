using HelloApi;
using Xunit;

public class GreeterTests
{
    [Fact]
    public void Greets_by_name() => Assert.Equal("Hello, Ada", Greeter.Greet(" Ada "));

    [Fact]
    public void Greets_a_stranger() => Assert.Equal("Hello, stranger", Greeter.Greet(""));
}
