-- B7: WorkLog (hands-on time, one job at a time per person) + DB-level guards for the team.
-- Hand-edited (see PROGRESS "วิธีสร้าง migration"):
--   * removed the plain UNIQUE constraints Prisma re-proposes every diff (filtered indexes it can't see)
--   * FILTERED unique indexes below are the race-condition safety net behind the row locks in
--     RepairController — two concurrent "start work" / "join" calls can never both commit.
BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[work_logs] (
    [id] INT NOT NULL IDENTITY(1,1),
    [requestId] INT NOT NULL,
    [userId] INT NOT NULL,
    [startedAt] DATETIME2 NOT NULL,
    [endedAt] DATETIME2,
    CONSTRAINT [work_logs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [work_logs_requestId_idx] ON [dbo].[work_logs]([requestId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [work_logs_userId_idx] ON [dbo].[work_logs]([userId]);

-- One open WorkLog per person (spec §7 "ทำได้ทีละงาน")
CREATE UNIQUE NONCLUSTERED INDEX [work_logs_userId_open_key] ON [dbo].[work_logs]([userId]) WHERE [endedAt] IS NULL;

-- One open assignment per person per request, one open primary per request
CREATE UNIQUE NONCLUSTERED INDEX [assignments_requestId_userId_open_key] ON [dbo].[assignments]([requestId], [userId]) WHERE [leftAt] IS NULL;
CREATE UNIQUE NONCLUSTERED INDEX [assignments_requestId_primary_open_key] ON [dbo].[assignments]([requestId]) WHERE [role] = 'PRIMARY' AND [leftAt] IS NULL;

-- AddForeignKey
ALTER TABLE [dbo].[work_logs] ADD CONSTRAINT [work_logs_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[work_logs] ADD CONSTRAINT [work_logs_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
