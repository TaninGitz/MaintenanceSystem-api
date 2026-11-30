BEGIN TRY

BEGIN TRAN;

-- CreateTable (B13a) — code plain unique: never reused, like failure_codes
CREATE TABLE [dbo].[spare_parts] (
    [id] INT NOT NULL IDENTITY(1,1),
    [code] NVARCHAR(30) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [unit] NVARCHAR(20) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [spare_parts_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [spare_parts_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [spare_parts_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [spare_parts_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[component_type_spare_parts] (
    [sparePartId] INT NOT NULL,
    [componentTypeId] INT NOT NULL,
    CONSTRAINT [component_type_spare_parts_pkey] PRIMARY KEY CLUSTERED ([sparePartId],[componentTypeId])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [component_type_spare_parts_componentTypeId_idx] ON [dbo].[component_type_spare_parts]([componentTypeId]);

-- AddForeignKey
ALTER TABLE [dbo].[component_type_spare_parts] ADD CONSTRAINT [component_type_spare_parts_sparePartId_fkey] FOREIGN KEY ([sparePartId]) REFERENCES [dbo].[spare_parts]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[component_type_spare_parts] ADD CONSTRAINT [component_type_spare_parts_componentTypeId_fkey] FOREIGN KEY ([componentTypeId]) REFERENCES [dbo].[component_types]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

