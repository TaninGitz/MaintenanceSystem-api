BEGIN TRY

BEGIN TRAN;

-- AlterTable — B2c: sliding refresh expiry per login method. Existing rows = password logins.
-- (Prisma's diff also re-proposes plain UNIQUE on roles/examples/departments — dropped on
-- purpose: those are hand-written filtered indexes WHERE status='use'.)
ALTER TABLE [dbo].[refresh_tokens] ADD [loginMethod] NVARCHAR(10) NOT NULL CONSTRAINT [refresh_tokens_loginMethod_df] DEFAULT 'password';

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
