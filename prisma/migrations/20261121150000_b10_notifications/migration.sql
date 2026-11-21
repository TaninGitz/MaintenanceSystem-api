-- B10: in-app notifications + escalation / reminder bookkeeping on repair_requests.
-- Hand-edited (see PROGRESS "วิธีสร้าง migration"): removed the plain UNIQUE constraints Prisma
-- re-proposes every diff (the real DB has filtered indexes it can't see).
BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[repair_requests] ADD [confirmRemindedAt] DATETIME2,
[escalationLevel] INT NOT NULL CONSTRAINT [repair_requests_escalationLevel_df] DEFAULT 0;

-- CreateTable
CREATE TABLE [dbo].[notifications] (
    [id] INT NOT NULL IDENTITY(1,1),
    [userId] INT NOT NULL,
    [requestId] INT,
    [type] NVARCHAR(30) NOT NULL,
    [title] NVARCHAR(200) NOT NULL,
    [body] NVARCHAR(1000),
    [sound] BIT NOT NULL CONSTRAINT [notifications_sound_df] DEFAULT 0,
    [readAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [notifications_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [notifications_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [notifications_userId_readAt_idx] ON [dbo].[notifications]([userId], [readAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [notifications_userId_id_idx] ON [dbo].[notifications]([userId], [id]);

-- AddForeignKey
ALTER TABLE [dbo].[notifications] ADD CONSTRAINT [notifications_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[notifications] ADD CONSTRAINT [notifications_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
