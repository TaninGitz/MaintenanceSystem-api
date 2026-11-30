BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[repair_parts] (
    [id] INT NOT NULL IDENTITY(1,1),
    [requestId] INT NOT NULL,
    [kind] NVARCHAR(10) NOT NULL,
    [statusLogId] INT,
    [sparePartId] INT,
    [partOther] NVARCHAR(100),
    [unitOther] NVARCHAR(20),
    [qty] DECIMAL(10,2) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [repair_parts_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [repair_parts_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_parts_requestId_kind_idx] ON [dbo].[repair_parts]([requestId], [kind]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_parts_sparePartId_idx] ON [dbo].[repair_parts]([sparePartId]);

-- AddForeignKey
ALTER TABLE [dbo].[repair_parts] ADD CONSTRAINT [repair_parts_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_parts] ADD CONSTRAINT [repair_parts_statusLogId_fkey] FOREIGN KEY ([statusLogId]) REFERENCES [dbo].[repair_status_logs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_parts] ADD CONSTRAINT [repair_parts_sparePartId_fkey] FOREIGN KEY ([sparePartId]) REFERENCES [dbo].[spare_parts]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

