-- The reporting database, kept by hand before the shop moved to Entity Framework.
IF DB_ID('ShopReporting') IS NULL CREATE DATABASE ShopReporting;
GO
USE ShopReporting;
GO
IF OBJECT_ID('dbo.DailySales') IS NULL
CREATE TABLE dbo.DailySales (
    Day date NOT NULL PRIMARY KEY,
    Orders int NOT NULL,
    Revenue decimal(12, 2) NOT NULL
);
GO
