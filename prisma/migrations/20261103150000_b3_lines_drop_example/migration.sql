BEGIN TRY

BEGIN TRAN;

-- B3: production lines + remove the template's Example resource.
-- Hand edits vs. `prisma migrate diff`:
--   * lines.code: FILTERED unique index (WHERE status='use') instead of a plain UNIQUE
--     constraint — a deleted line's code can be reused.
--   * dropped the diff's re-proposed plain UNIQUE on roles/departments/employee_cards
--     (hand-written filtered indexes Prisma can't see).
--   * added: remove the `example.manage` permission (grants first — FK). Checked before
--     writing: examples had 0 rows, 1 grant (ADMIN), 0 audit rows of entityType 'Example'.

-- DropTable (its filtered index goes with it)
DROP TABLE [dbo].[examples];

-- Remove the template permission
DELETE rp FROM [dbo].[role_permissions] rp
    JOIN [dbo].[permissions] p ON p.[id] = rp.[permissionId]
    WHERE p.[code] = 'example.manage';
DELETE FROM [dbo].[permissions] WHERE [code] = 'example.manage';

-- CreateTable
CREATE TABLE [dbo].[lines] (
    [id] INT NOT NULL IDENTITY(1,1),
    [code] NVARCHAR(20) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [departmentId] INT NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [lines_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [lines_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [lines_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex (filtered — see header)
CREATE UNIQUE NONCLUSTERED INDEX [lines_code_key] ON [dbo].[lines]([code]) WHERE [status] = 'use';

-- CreateIndex
CREATE NONCLUSTERED INDEX [lines_departmentId_idx] ON [dbo].[lines]([departmentId]);

-- AddForeignKey
ALTER TABLE [dbo].[lines] ADD CONSTRAINT [lines_departmentId_fkey] FOREIGN KEY ([departmentId]) REFERENCES [dbo].[departments]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
