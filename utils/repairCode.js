const { yymmOf, requestCode } = require('./repairFlow');

// Next MR-YYMM-NNNN inside the caller's transaction (B6). One MERGE … WITH (HOLDLOCK)
// statement both bumps the month's counter and creates it on the month's first request, so
// concurrent reports serialize on the counter row/range — no duplicate numbers, no retry.
// The number is only "used" if the transaction commits (a rolled-back report frees it).
async function nextCode(tx, now = new Date()) {
    const yymm = yymmOf(now);
    const rows = await tx.$queryRaw`
        MERGE [dbo].[repair_code_counters] WITH (HOLDLOCK) AS t
        USING (SELECT ${yymm} AS yymm) AS s ON t.yymm = s.yymm
        WHEN MATCHED THEN UPDATE SET lastNo = t.lastNo + 1
        WHEN NOT MATCHED THEN INSERT (yymm, lastNo) VALUES (s.yymm, 1)
        OUTPUT inserted.lastNo;`;
    return requestCode(yymm, rows[0].lastNo);
}

module.exports = { nextCode };
