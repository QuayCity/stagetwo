USE ShopReporting;
GO
CREATE OR ALTER VIEW dbo.WeeklySales AS
SELECT DATEPART(year, Day) AS Year, DATEPART(week, Day) AS Week, SUM(Orders) AS Orders, SUM(Revenue) AS Revenue
FROM dbo.DailySales
GROUP BY DATEPART(year, Day), DATEPART(week, Day);
GO
