namespace Orders.Core;

public record OrderLine(string Sku, int Quantity, decimal Price);

public record Order(string Id, IReadOnlyList<OrderLine> Lines)
{
    public decimal Total => Lines.Sum(l => l.Quantity * l.Price);

    /// <summary>10% off from 100 up.</summary>
    public decimal TotalWithDiscount => Total >= 100m ? Math.Round(Total * 0.9m, 2) : Total;
}
