BEGIN TRY

BEGIN TRAN;

-- B14a รุ่นเครื่อง: free-text machines.model → machine_models + machines.modelId (user 2026-11-30:
-- create the models from the existing text, link the machines, then drop the text column).

-- CreateTable
CREATE TABLE [dbo].[machine_models] (
    [id] INT NOT NULL IDENTITY(1,1),
    [name] NVARCHAR(100) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [machine_models_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [machine_models_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [machine_models_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [machine_models_name_key] UNIQUE NONCLUSTERED ([name])
);

ALTER TABLE [dbo].[machines] ADD [modelId] INT;

-- Data: one model per distinct trimmed text (the DB collation is case-insensitive, so "press 200t"
-- and "Press 200T" become one model), then link every machine that had a text. New columns are
-- referenced through EXEC (same batch).
EXEC('INSERT INTO [dbo].[machine_models] ([name], [status], [updatedAt])
      SELECT MIN(LTRIM(RTRIM([model]))), ''use'', CURRENT_TIMESTAMP
      FROM [dbo].[machines]
      WHERE [model] IS NOT NULL AND LTRIM(RTRIM([model])) <> ''''
      GROUP BY LTRIM(RTRIM([model]))');
EXEC('UPDATE m SET m.[modelId] = mm.[id]
      FROM [dbo].[machines] m
      JOIN [dbo].[machine_models] mm ON mm.[name] = LTRIM(RTRIM(m.[model]))');
-- Guard: never drop the text while a machine that had one is left without a model.
EXEC('IF EXISTS (SELECT 1 FROM [dbo].[machines] WHERE [model] IS NOT NULL AND LTRIM(RTRIM([model])) <> '''' AND [modelId] IS NULL)
          THROW 50001, ''B14a: a machine with a model text was not linked — aborting'', 1;');

ALTER TABLE [dbo].[machines] DROP COLUMN [model];

-- CreateIndex
CREATE NONCLUSTERED INDEX [machines_modelId_idx] ON [dbo].[machines]([modelId]);

-- AddForeignKey
ALTER TABLE [dbo].[machines] ADD CONSTRAINT [machines_modelId_fkey] FOREIGN KEY ([modelId]) REFERENCES [dbo].[machine_models]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
