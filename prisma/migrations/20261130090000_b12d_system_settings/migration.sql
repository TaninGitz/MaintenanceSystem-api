BEGIN TRY

BEGIN TRAN;

-- CreateTable (B12d) — a missing row means "use the default in utils/settingDefs"
CREATE TABLE [dbo].[system_settings] (
    [key] NVARCHAR(64) NOT NULL,
    [value] INT NOT NULL,
    [updatedAt] DATETIME2 NOT NULL,
    [updatedById] INT,
    CONSTRAINT [system_settings_pkey] PRIMARY KEY CLUSTERED ([key])
);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
