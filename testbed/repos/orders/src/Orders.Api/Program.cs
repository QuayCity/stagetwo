using Orders.Core;

var app = WebApplication.CreateBuilder(args).Build();
app.MapPost("/orders/total", (Order order) => new { order.Total, order.TotalWithDiscount });
app.Run();
