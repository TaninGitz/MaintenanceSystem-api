BEGIN TRY

BEGIN TRAN;

-- B4b: component types + per-machine component tree.
-- Hand edits vs. `prisma migrate diff`:
--   * component_types.name: FILTERED unique index (WHERE status='use') instead of a plain
--     UNIQUE constraint — a deleted type's name can be reused.
--   * dropped the re-proposed plain UNIQUE on roles/departments/lines/employee_cards
--     (hand-written filtered indexes Prisma can't see).
-- components has no unique key on purpose (same name may repeat under different parents).

-- CreateTable
CREATE TABLE [dbo].[component_types] (
    [id] INT NOT NULL IDENTITY(1,1),
    [name] NVARCHAR(50) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [component_types_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [component_types_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [component_types_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[components] (
    [id] INT NOT NULL IDENTITY(1,1),
    [machineId] INT NOT NULL,
    [parentId] INT,
    [name] NVARCHAR(100) NOT NULL,
    [componentTypeId] INT,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [components_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [components_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [components_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex (filtered — see header)
CREATE UNIQUE NONCLUSTERED INDEX [component_types_name_key] ON [dbo].[component_types]([name]) WHERE [status] = 'use';

-- CreateIndex
CREATE NONCLUSTERED INDEX [components_machineId_idx] ON [dbo].[components]([machineId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [components_parentId_idx] ON [dbo].[components]([parentId]);

-- AddForeignKey
ALTER TABLE [dbo].[components] ADD CONSTRAINT [components_machineId_fkey] FOREIGN KEY ([machineId]) REFERENCES [dbo].[machines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[components] ADD CONSTRAINT [components_parentId_fkey] FOREIGN KEY ([parentId]) REFERENCES [dbo].[components]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[components] ADD CONSTRAINT [components_componentTypeId_fkey] FOREIGN KEY ([componentTypeId]) REFERENCES [dbo].[component_types]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
