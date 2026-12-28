using Orders.Core;
using Xunit;

public class OrderTests
{
    [Fact]
    public void Adds_up_the_lines()
    {
        var order = new Order("1", [new("A", 2, 10m), new("B", 1, 5m)]);
        Assert.Equal(25m, order.Total);
        Assert.Equal(25m, order.TotalWithDiscount);
    }

    [Fact]
    public void Discount_from_100()
    {
        var order = new Order("2", [new("A", 10, 12.5m)]);
        Assert.Equal(112.5m, order.TotalWithDiscount);
    }
}
