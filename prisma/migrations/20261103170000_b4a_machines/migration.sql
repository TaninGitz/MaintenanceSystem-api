BEGIN TRY

BEGIN TRAN;

-- B4a: machines. Machines are never deleted (only status 'inactive'), so `code` is a plain
-- UNIQUE — unlike the soft-deleted masters it is never reused.
-- Hand edit vs. `prisma migrate diff`: dropped the re-proposed plain UNIQUE on
-- roles/departments/lines/employee_cards (hand-written filtered indexes Prisma can't see).

-- CreateTable
CREATE TABLE [dbo].[machines] (
    [id] INT NOT NULL IDENTITY(1,1),
    [code] NVARCHAR(20) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [model] NVARCHAR(100),
    [lineId] INT NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [machines_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [machines_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [machines_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [machines_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [machines_lineId_idx] ON [dbo].[machines]([lineId]);

-- AddForeignKey
ALTER TABLE [dbo].[machines] ADD CONSTRAINT [machines_lineId_fkey] FOREIGN KEY ([lineId]) REFERENCES [dbo].[lines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
