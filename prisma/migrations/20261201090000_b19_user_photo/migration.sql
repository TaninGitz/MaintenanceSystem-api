BEGIN TRY

BEGIN TRAN;

-- B19 รูปพนักงาน — nullable, no backfill. (The diff's "CreateIndex … UNIQUE" lines were dropped on
-- purpose: those are filtered unique indexes Prisma can't see — ARCHITECTURE §8.)
ALTER TABLE [dbo].[users] ADD [photoPath] NVARCHAR(500);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
