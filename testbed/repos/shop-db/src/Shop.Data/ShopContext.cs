using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Shop.Data;

public class Product
{
    public int Id { get; set; }
    public required string Name { get; set; }
    public decimal Price { get; set; }
    public int Stock { get; set; }
}

public class ShopContext(DbContextOptions<ShopContext> options) : DbContext(options)
{
    public DbSet<Product> Products => Set<Product>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<Product>().Property(p => p.Name).HasMaxLength(200);
        model.Entity<Product>().Property(p => p.Price).HasPrecision(10, 2);
        model.Entity<Product>().HasData(
            new Product { Id = 1, Name = "Mug", Price = 8.50m, Stock = 40 },
            new Product { Id = 2, Name = "Poster", Price = 15m, Stock = 12 });
    }
}

/// <summary>For dotnet ef: the connection string comes from SHOP_DB, or --connection.</summary>
public class ShopContextFactory : IDesignTimeDbContextFactory<ShopContext>
{
    public ShopContext CreateDbContext(string[] args) =>
        new(new DbContextOptionsBuilder<ShopContext>()
            .UseSqlServer(Environment.GetEnvironmentVariable("SHOP_DB") ?? "Server=localhost;Database=Shop;Trusted_Connection=True;TrustServerCertificate=True")
            .Options);
}
