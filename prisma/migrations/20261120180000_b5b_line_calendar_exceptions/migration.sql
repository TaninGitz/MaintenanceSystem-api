BEGIN TRY

BEGIN TRAN;

-- B5b: whole-day per-line calendar exceptions (OFF = line-only day off, WORK = OT).
-- Hand edits vs. `prisma migrate diff`:
--   * (lineId, date): FILTERED unique index (WHERE status='use') instead of a plain UNIQUE
--     constraint — a removed exception (soft delete) can be set again.
--   * dropped the re-proposed plain UNIQUE on company_holidays/component_types/departments/
--     employee_cards/lines/roles (hand-written filtered indexes Prisma can't see).

-- CreateTable
CREATE TABLE [dbo].[line_calendar_exceptions] (
    [id] INT NOT NULL IDENTITY(1,1),
    [lineId] INT NOT NULL,
    [date] DATE NOT NULL,
    [kind] NVARCHAR(10) NOT NULL,
    [reason] NVARCHAR(200) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [line_calendar_exceptions_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [line_calendar_exceptions_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [line_calendar_exceptions_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex (filtered — see header)
CREATE UNIQUE NONCLUSTERED INDEX [line_calendar_exceptions_lineId_date_key] ON [dbo].[line_calendar_exceptions]([lineId],[date]) WHERE [status] = 'use';

-- AddForeignKey
ALTER TABLE [dbo].[line_calendar_exceptions] ADD CONSTRAINT [line_calendar_exceptions_lineId_fkey] FOREIGN KEY ([lineId]) REFERENCES [dbo].[lines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
