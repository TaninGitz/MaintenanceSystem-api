BEGIN TRY

BEGIN TRAN;

-- B2b: RFID cards + login log.
-- Hand edits vs. `prisma migrate diff`:
--   * employee_cards.cardNo: FILTERED unique index (WHERE status='active') instead of a plain
--     UNIQUE constraint — a revoked card's number may later be re-issued, history kept.
--   * dropped the diff's re-proposed plain UNIQUE on roles/examples/departments (those are
--     hand-written filtered indexes Prisma can't see).

-- CreateTable
CREATE TABLE [dbo].[employee_cards] (
    [id] INT NOT NULL IDENTITY(1,1),
    [userId] INT NOT NULL,
    [cardNo] NVARCHAR(20) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [employee_cards_status_df] DEFAULT 'active',
    [issuedAt] DATETIME2 NOT NULL CONSTRAINT [employee_cards_issuedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [revokedAt] DATETIME2,
    CONSTRAINT [employee_cards_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[login_logs] (
    [id] INT NOT NULL IDENTITY(1,1),
    [userId] INT,
    [method] NVARCHAR(10) NOT NULL,
    [identifier] NVARCHAR(50) NOT NULL,
    [success] BIT NOT NULL,
    [failReason] NVARCHAR(30),
    [ip] NVARCHAR(64),
    [userAgent] NVARCHAR(400),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [login_logs_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [login_logs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex (filtered — see header)
CREATE UNIQUE NONCLUSTERED INDEX [employee_cards_cardNo_key] ON [dbo].[employee_cards]([cardNo]) WHERE [status] = 'active';

-- CreateIndex
CREATE NONCLUSTERED INDEX [employee_cards_userId_idx] ON [dbo].[employee_cards]([userId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [login_logs_userId_idx] ON [dbo].[login_logs]([userId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [login_logs_createdAt_idx] ON [dbo].[login_logs]([createdAt]);

-- AddForeignKey
ALTER TABLE [dbo].[employee_cards] ADD CONSTRAINT [employee_cards_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[login_logs] ADD CONSTRAINT [login_logs_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[users]([id]) ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
