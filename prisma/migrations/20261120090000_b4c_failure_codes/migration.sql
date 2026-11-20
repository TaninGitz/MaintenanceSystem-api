BEGIN TRY

BEGIN TRAN;

-- B4c: failure codes (SYMPTOM/CAUSE/ACTION) + links to component types.
-- Hand edits vs. `prisma migrate diff`:
--   * dropped the re-proposed plain UNIQUE on roles/departments/lines/employee_cards/
--     component_types (hand-written filtered indexes Prisma can't see).
-- failure_codes.code is a plain UNIQUE on purpose: codes are never deleted, only deactivated.

-- CreateTable
CREATE TABLE [dbo].[failure_codes] (
    [id] INT NOT NULL IDENTITY(1,1),
    [group] NVARCHAR(10) NOT NULL,
    [code] NVARCHAR(20) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [failure_codes_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [failure_codes_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [failure_codes_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [failure_codes_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[component_type_failure_codes] (
    [failureCodeId] INT NOT NULL,
    [componentTypeId] INT NOT NULL,
    CONSTRAINT [component_type_failure_codes_pkey] PRIMARY KEY CLUSTERED ([failureCodeId],[componentTypeId])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [failure_codes_group_idx] ON [dbo].[failure_codes]([group]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [component_type_failure_codes_componentTypeId_idx] ON [dbo].[component_type_failure_codes]([componentTypeId]);

-- AddForeignKey
ALTER TABLE [dbo].[component_type_failure_codes] ADD CONSTRAINT [component_type_failure_codes_failureCodeId_fkey] FOREIGN KEY ([failureCodeId]) REFERENCES [dbo].[failure_codes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[component_type_failure_codes] ADD CONSTRAINT [component_type_failure_codes_componentTypeId_fkey] FOREIGN KEY ([componentTypeId]) REFERENCES [dbo].[component_types]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

