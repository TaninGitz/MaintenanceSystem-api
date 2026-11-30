BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[component_templates] (
    [id] INT NOT NULL IDENTITY(1,1),
    [modelId] INT NOT NULL,
    [parentId] INT,
    [name] NVARCHAR(100) NOT NULL,
    [componentTypeId] INT,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [component_templates_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [component_templates_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [component_templates_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [component_templates_modelId_idx] ON [dbo].[component_templates]([modelId]);

-- AddForeignKey
ALTER TABLE [dbo].[component_templates] ADD CONSTRAINT [component_templates_modelId_fkey] FOREIGN KEY ([modelId]) REFERENCES [dbo].[machine_models]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[component_templates] ADD CONSTRAINT [component_templates_parentId_fkey] FOREIGN KEY ([parentId]) REFERENCES [dbo].[component_templates]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[component_templates] ADD CONSTRAINT [component_templates_componentTypeId_fkey] FOREIGN KEY ([componentTypeId]) REFERENCES [dbo].[component_types]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

