-- B2a: user = employee (login by employeeCode) + departments.
-- Generated with `prisma migrate diff`, then HAND-EDITED:
--   * employeeCode added nullable → back-filled from auth_credentials.username → NOT NULL,
--     so existing users (seed admin) keep their login id ("admin").
--   * departments.code is a FILTERED unique index (GUIDE §6.1), not a plain constraint.
--   * removed the diff's lines that turned roles.name / examples.code back into plain UNIQUE
--     constraints (Prisma cannot see the WHERE filter of the init migration's indexes).
-- Statements touching the just-added column go through EXEC() so SQL Server compiles them
-- after the column exists (same-batch "Invalid column name" otherwise).
BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[departments] (
    [id] INT NOT NULL IDENTITY(1,1),
    [code] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [departments_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [departments_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [departments_pkey] PRIMARY KEY CLUSTERED ([id])
);
CREATE UNIQUE NONCLUSTERED INDEX [departments_code_key] ON [dbo].[departments]([code]) WHERE [status] = 'use';

-- AlterTable users: new columns (employeeCode nullable until back-filled)
ALTER TABLE [dbo].[users] ADD [departmentId] INT, [employeeCode] NVARCHAR(1000) NULL;

-- Back-fill employeeCode from the old login username; any user without a credential gets a
-- placeholder so NOT NULL can be applied (none exist today — defensive only).
EXEC('UPDATE u SET u.[employeeCode] = c.[username]
      FROM [dbo].[users] u JOIN [dbo].[auth_credentials] c ON c.[userId] = u.[id]');
EXEC('UPDATE [dbo].[users] SET [employeeCode] = CONCAT(''USER'', [id]) WHERE [employeeCode] IS NULL');
EXEC('ALTER TABLE [dbo].[users] ALTER COLUMN [employeeCode] NVARCHAR(1000) NOT NULL');
EXEC('ALTER TABLE [dbo].[users] ADD CONSTRAINT [users_employeeCode_key] UNIQUE NONCLUSTERED ([employeeCode])');
CREATE NONCLUSTERED INDEX [users_departmentId_idx] ON [dbo].[users]([departmentId]);
ALTER TABLE [dbo].[users] ADD CONSTRAINT [users_departmentId_fkey] FOREIGN KEY ([departmentId]) REFERENCES [dbo].[departments]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- auth_credentials.username is replaced by users.employeeCode
ALTER TABLE [dbo].[auth_credentials] DROP CONSTRAINT [auth_credentials_username_key];
ALTER TABLE [dbo].[auth_credentials] DROP COLUMN [username];

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
