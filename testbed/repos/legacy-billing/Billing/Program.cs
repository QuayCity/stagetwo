using System;
using Newtonsoft.Json;

namespace Billing
{
    internal static class Program
    {
        private static void Main(string[] args)
        {
            var invoice = new { Number = args.Length > 0 ? args[0] : "INV-0001", Amount = 125.00m };
            Console.WriteLine(JsonConvert.SerializeObject(invoice));
        }
    }
}
