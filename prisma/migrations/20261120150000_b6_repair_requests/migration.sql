BEGIN TRY

BEGIN TRAN;

-- B6: repair requests + status log + assignments (PRIMARY in B6) + attachments + code counter.
-- Hand edits vs. `prisma migrate diff`: dropped the re-proposed plain UNIQUE on roles/departments/
-- lines/employee_cards/component_types/company_holidays (hand-written filtered indexes).
-- All FKs NO ACTION (SQL Server multiple cascade paths: users x5, failure_codes x3, components x2).

-- CreateTable
CREATE TABLE [dbo].[repair_requests] (
    [id] INT NOT NULL IDENTITY(1,1),
    [code] NVARCHAR(20) NOT NULL,
    [machineId] INT NOT NULL,
    [lineId] INT NOT NULL,
    [departmentId] INT,
    [impact] NVARCHAR(20) NOT NULL,
    [priority] NVARCHAR(10) NOT NULL,
    [status] NVARCHAR(20) NOT NULL,
    [stoppedAt] DATETIME2 NOT NULL,
    [reportedAt] DATETIME2 NOT NULL CONSTRAINT [repair_requests_reportedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [reportedById] INT NOT NULL,
    [symptomCodeId] INT,
    [symptomOther] NVARCHAR(200),
    [reportedComponentId] INT,
    [detail] NVARCHAR(1000),
    [actualComponentId] INT,
    [causeCodeId] INT,
    [causeOther] NVARCHAR(200),
    [actionCodeId] INT,
    [actionOther] NVARCHAR(200),
    [prevention] NVARCHAR(1000),
    [holdReason] NVARCHAR(1000),
    [firstAssignedAt] DATETIME2,
    [lastDoneAt] DATETIME2,
    [downtimeNetMin] INT,
    [closedAt] DATETIME2,
    [closedById] INT,
    [autoClosed] BIT NOT NULL CONSTRAINT [repair_requests_autoClosed_df] DEFAULT 0,
    [reworkCount] INT NOT NULL CONSTRAINT [repair_requests_reworkCount_df] DEFAULT 0,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [repair_requests_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [repair_requests_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [repair_requests_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[repair_status_logs] (
    [id] INT NOT NULL IDENTITY(1,1),
    [requestId] INT NOT NULL,
    [fromStatus] NVARCHAR(20),
    [toStatus] NVARCHAR(20) NOT NULL,
    [actorId] INT,
    [at] DATETIME2 NOT NULL CONSTRAINT [repair_status_logs_at_df] DEFAULT CURRENT_TIMESTAMP,
    [note] NVARCHAR(1000),
    CONSTRAINT [repair_status_logs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[assignments] (
    [id] INT NOT NULL IDENTITY(1,1),
    [requestId] INT NOT NULL,
    [userId] INT NOT NULL,
    [role] NVARCHAR(10) NOT NULL,
    [assignedById] INT,
    [joinedAt] DATETIME2 NOT NULL CONSTRAINT [assignments_joinedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [leftAt] DATETIME2,
    CONSTRAINT [assignments_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[attachments] (
    [id] INT NOT NULL IDENTITY(1,1),
    [requestId] INT NOT NULL,
    [stage] NVARCHAR(10) NOT NULL,
    [path] NVARCHAR(300) NOT NULL,
    [uploadedById] INT NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [attachments_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [attachments_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[repair_code_counters] (
    [yymm] NVARCHAR(4) NOT NULL,
    [lastNo] INT NOT NULL,
    CONSTRAINT [repair_code_counters_pkey] PRIMARY KEY CLUSTERED ([yymm])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_requests_machineId_status_idx] ON [dbo].[repair_requests]([machineId], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_requests_status_idx] ON [dbo].[repair_requests]([status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_requests_departmentId_idx] ON [dbo].[repair_requests]([departmentId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_requests_reportedAt_idx] ON [dbo].[repair_requests]([reportedAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [repair_status_logs_requestId_idx] ON [dbo].[repair_status_logs]([requestId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [assignments_requestId_idx] ON [dbo].[assignments]([requestId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [assignments_userId_idx] ON [dbo].[assignments]([userId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [attachments_requestId_idx] ON [dbo].[attachments]([requestId]);

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_machineId_fkey] FOREIGN KEY ([machineId]) REFERENCES [dbo].[machines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_lineId_fkey] FOREIGN KEY ([lineId]) REFERENCES [dbo].[lines]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_departmentId_fkey] FOREIGN KEY ([departmentId]) REFERENCES [dbo].[departments]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_reportedById_fkey] FOREIGN KEY ([reportedById]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_closedById_fkey] FOREIGN KEY ([closedById]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_symptomCodeId_fkey] FOREIGN KEY ([symptomCodeId]) REFERENCES [dbo].[failure_codes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_causeCodeId_fkey] FOREIGN KEY ([causeCodeId]) REFERENCES [dbo].[failure_codes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_actionCodeId_fkey] FOREIGN KEY ([actionCodeId]) REFERENCES [dbo].[failure_codes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_reportedComponentId_fkey] FOREIGN KEY ([reportedComponentId]) REFERENCES [dbo].[components]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_requests] ADD CONSTRAINT [repair_requests_actualComponentId_fkey] FOREIGN KEY ([actualComponentId]) REFERENCES [dbo].[components]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_status_logs] ADD CONSTRAINT [repair_status_logs_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[repair_status_logs] ADD CONSTRAINT [repair_status_logs_actorId_fkey] FOREIGN KEY ([actorId]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[assignments] ADD CONSTRAINT [assignments_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[assignments] ADD CONSTRAINT [assignments_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[assignments] ADD CONSTRAINT [assignments_assignedById_fkey] FOREIGN KEY ([assignedById]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[attachments] ADD CONSTRAINT [attachments_requestId_fkey] FOREIGN KEY ([requestId]) REFERENCES [dbo].[repair_requests]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[attachments] ADD CONSTRAINT [attachments_uploadedById_fkey] FOREIGN KEY ([uploadedById]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

