// Recompute downtimeNetMin of every finished-at-least-once request with the CURRENT calendar rules.
// Needed when the rules change for all days at once (B17: working day starts 07:00), not when one
// day of the calendar changes (that path is utils/repairDowntime.recomputeRange, run by the API).
//
//   npm run recompute:downtime            → dry run: lists what would change, writes nothing
//   npm run recompute:downtime -- --apply → writes the changes (one transaction, audit log per request)
const prisma = require('../utils/prismaClient');
const { computeDowntime } = require('../utils/repairDowntime');
const { logAudit } = require('../utils/auditLog');

const APPLY = process.argv.includes('--apply');
const REASON = 'วันทำงานเริ่ม 07:00 (B17) — คำนวณ Downtime ใหม่ทั้งหมด';

async function main() {
    const rows = await prisma.repairRequest.findMany({
        where: { lastDoneAt: { not: null } },
        select: { id: true, code: true, lineId: true, stoppedAt: true, lastDoneAt: true, downtimeNetMin: true },
        orderBy: { id: 'asc' },
    });
    const changes = [];
    for (const r of rows) {
        const { netMin } = await computeDowntime(prisma, r);
        if (netMin !== r.downtimeNetMin) changes.push({ ...r, netMin });
    }

    console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} — ${rows.length} requests checked, ${changes.length} change`);
    for (const c of changes) {
        const d = c.netMin - (c.downtimeNetMin ?? 0);
        console.log(`  ${c.code}  ${c.downtimeNetMin ?? '—'} → ${c.netMin} min (${d > 0 ? '+' : ''}${d})`);
    }
    if (!APPLY || !changes.length) {
        if (!APPLY && changes.length) console.log('\nNothing written. Re-run with --apply to save.');
        return;
    }
    await prisma.$transaction(
        async (tx) => {
            for (const c of changes) {
                await tx.repairRequest.update({ where: { id: c.id }, data: { downtimeNetMin: c.netMin } });
                await logAudit(tx, { entityType: 'RepairRequest', entityId: c.id, action: 'update', actorId: null, changes: { downtimeNetMin: { from: c.downtimeNetMin, to: c.netMin }, reason: REASON } });
            }
        },
        { timeout: 120000 }
    );
    console.log(`\nSaved ${changes.length} requests.`);
}

main()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
