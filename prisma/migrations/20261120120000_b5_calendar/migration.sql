BEGIN TRY

BEGIN TRAN;

-- B5: working calendar — weekly off days (per year, factory default + per-line) and
-- whole-day company holidays.
-- Hand edits vs. `prisma migrate diff`:
--   * company_holidays.date: FILTERED unique index (WHERE status='use') instead of a plain
--     UNIQUE constraint — a deleted holiday's date can be added again.
--   * dropped the re-proposed plain UNIQUE on roles/departments/lines/employee_cards/
--     component_types (hand-written filtered indexes Prisma can't see).
-- weekly_off_days (year, lineId) stays a plain UNIQUE: SQL Server treats NULL as one value,
-- so there is exactly one factory-default row (lineId NULL) per year.

-- CreateTable
CREATE TABLE [dbo].[weekly_off_days] (
    [id] INT NOT NULL IDENTITY(1,1),
    [year] INT NOT NULL,
    [lineId] INT,
    [weekdays] NVARCHAR(20) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [weekly_off_days_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [weekly_off_days_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [weekly_off_days_year_lineId_key] UNIQUE NONCLUSTERED ([year],[lineId])
);

-- CreateTable
CREATE TABLE [dbo].[company_holidays] (
    [id] INT NOT NULL IDENTITY(1,1),
    [date] DATE NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [status] NVARCHAR(10) NOT NULL CONSTRAINT [company_holidays_status_df] DEFAULT 'use',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [company_holidays_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [company_holidays_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex (filtered — see header)
CREATE UNIQUE NONCLUSTERED INDEX [company_holidays_date_key] ON [dbo].[company_holidays]([date]) WHERE [status] = 'use';

-- AddForeignKey
ALTER TABLE [dbo].[weekly_off_days] ADD CONSTRAINT [weekly_off_days_lineId_fkey] FOREIGN KEY ([lineId]) REFERENCES [dbo].[lines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
