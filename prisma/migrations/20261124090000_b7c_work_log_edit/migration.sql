-- B7c: forgotten "stop work" — the job cuts an open WorkLog at startedAt + X hours (autoCut) and a
-- Leader / Supervisor / Admin may shorten its end time (last edit kept here, full history in AuditLog).
-- Hand-edited (see PROGRESS "วิธีสร้าง migration"): removed the plain UNIQUE constraints Prisma
-- re-proposes every diff (filtered indexes it can't see).
BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[work_logs] ADD [autoCut] BIT NOT NULL CONSTRAINT [work_logs_autoCut_df] DEFAULT 0,
[editNote] NVARCHAR(200),
[editedAt] DATETIME2,
[editedById] INT;

-- AddForeignKey
ALTER TABLE [dbo].[work_logs] ADD CONSTRAINT [work_logs_editedById_fkey] FOREIGN KEY ([editedById]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
