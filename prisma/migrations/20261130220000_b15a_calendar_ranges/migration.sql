BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[company_holidays] ADD [endMin] INT,
[startMin] INT;

-- AlterTable
ALTER TABLE [dbo].[line_calendar_exceptions] ADD [endMin] INT,
[startMin] INT;

-- AlterTable
ALTER TABLE [dbo].[weekly_off_days] ADD [partial] NVARCHAR(200);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

