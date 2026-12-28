using HelloApi;

var app = WebApplication.CreateBuilder(args).Build();
app.MapGet("/hello/{name}", (string name) => Greeter.Greet(name));
app.Run();
