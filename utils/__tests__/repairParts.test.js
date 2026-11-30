const { validatePartLines, unknownPartError, mergeLines, partsText, PART_LINES_MAX } = require('../repairParts');
const { pickPartOptions } = require('../sparePart');

describe('validatePartLines (B13b — used / waiting parts)', () => {
    it('missing / empty → no lines (parts are optional)', () => {
        expect(validatePartLines(undefined)).toEqual({ ok: true, lines: [] });
        expect(validatePartLines(null)).toEqual({ ok: true, lines: [] });
        expect(validatePartLines([])).toEqual({ ok: true, lines: [] });
    });

    it('a master part = id + qty; "อื่นๆ" = name + unit + qty (user 2026-11-30)', () => {
        expect(validatePartLines([{ sparePartId: '5', qty: '2' }, { partOther: ' โอริง ', unitOther: ' ชิ้น ', qty: 1.5 }])).toEqual({
            ok: true,
            lines: [
                { sparePartId: 5, partOther: null, unitOther: null, qty: 2 },
                { sparePartId: null, partOther: 'โอริง', unitOther: 'ชิ้น', qty: 1.5 },
            ],
        });
    });

    it('a master part ignores any other text sent with it', () => {
        expect(validatePartLines([{ sparePartId: 5, partOther: 'x', unitOther: 'y', qty: 1 }]).lines[0]).toEqual({ sparePartId: 5, partOther: null, unitOther: null, qty: 1 });
    });

    it('qty must be > 0 with at most 2 decimals (and fit Decimal(10,2))', () => {
        const msg = (n) => `จำนวนต้องมากกว่า 0 และทศนิยมไม่เกิน 2 ตำแหน่ง (รายการที่ ${n})`;
        for (const qty of [0, -1, '0', '1.555', 'x', '', null, undefined, 1e9, '1e2', true]) expect(validatePartLines([{ sparePartId: 1, qty }])).toEqual({ ok: false, message: msg(1) });
        expect(validatePartLines([{ sparePartId: 1, qty: 99999999.99 }]).ok).toBe(true);
        expect(validatePartLines([{ sparePartId: 1, qty: '0.25' }]).lines[0].qty).toBe(0.25);
    });

    it('"อื่นๆ" needs a name ≤100 and a unit ≤20', () => {
        expect(validatePartLines([{ qty: 1 }])).toEqual({ ok: false, message: 'กรุณาเลือกอะไหล่ หรือระบุชื่อ (รายการที่ 1)' });
        expect(validatePartLines([{ partOther: 'ก'.repeat(101), unitOther: 'ชิ้น', qty: 1 }])).toEqual({ ok: false, message: 'ชื่ออะไหล่ต้องไม่เกิน 100 ตัวอักษร (รายการที่ 1)' });
        expect(validatePartLines([{ partOther: 'โอริง', unitOther: '', qty: 1 }])).toEqual({ ok: false, message: 'กรุณาระบุหน่วย (รายการที่ 1)' });
        expect(validatePartLines([{ partOther: 'โอริง', unitOther: 'ก'.repeat(21), qty: 1 }])).toEqual({ ok: false, message: 'หน่วยต้องไม่เกิน 20 ตัวอักษร (รายการที่ 1)' });
    });

    it('the same part twice → error naming the line (same "อื่นๆ" = same name + unit, any case)', () => {
        expect(validatePartLines([{ sparePartId: 1, qty: 1 }, { sparePartId: '1', qty: 2 }])).toEqual({ ok: false, message: 'อะไหล่ซ้ำ (รายการที่ 2)' });
        expect(validatePartLines([{ partOther: 'O-Ring', unitOther: 'ชิ้น', qty: 1 }, { partOther: 'o-ring', unitOther: 'ชิ้น', qty: 1 }]).message).toBe('อะไหล่ซ้ำ (รายการที่ 2)');
        expect(validatePartLines([{ partOther: 'สาย', unitOther: 'เมตร', qty: 1 }, { partOther: 'สาย', unitOther: 'ม้วน', qty: 1 }]).ok).toBe(true);
    });

    it('not an array / not objects / too many lines', () => {
        expect(validatePartLines('x')).toEqual({ ok: false, message: 'รายการอะไหล่ไม่ถูกต้อง' });
        expect(validatePartLines([null])).toEqual({ ok: false, message: 'รายการอะไหล่ไม่ถูกต้อง' });
        const many = Array.from({ length: PART_LINES_MAX + 1 }, (_, i) => ({ sparePartId: i + 1, qty: 1 }));
        expect(validatePartLines(many)).toEqual({ ok: false, message: `อะไหล่ได้ไม่เกิน ${PART_LINES_MAX} รายการ` });
    });
});

describe('unknownPartError', () => {
    it('every master part must be active — or already on this request (edit keeps a part deactivated since)', () => {
        const lines = [{ sparePartId: 1 }, { sparePartId: 7 }, { sparePartId: null, partOther: 'x' }];
        expect(unknownPartError(lines, new Set([1, 7]))).toBeNull();
        expect(unknownPartError(lines, new Set([1]))).toBe('ไม่พบอะไหล่ หรือถูกปิดใช้งาน (รายการที่ 2)');
    });
});

describe('mergeLines (done form prefill from every hold round)', () => {
    it('sums the same part across rounds, keeps first-seen order, 2-decimal sums', () => {
        const rounds = [
            [{ sparePartId: 1, partOther: null, unitOther: null, qty: 2 }, { sparePartId: null, partOther: 'โอริง', unitOther: 'ชิ้น', qty: 0.1 }],
            [{ sparePartId: 3, partOther: null, unitOther: null, qty: 1 }, { sparePartId: 1, partOther: null, unitOther: null, qty: '1' }, { sparePartId: null, partOther: 'โอริง', unitOther: 'ชิ้น', qty: 0.2 }],
        ];
        expect(mergeLines(rounds.flat())).toEqual([
            { sparePartId: 1, partOther: null, unitOther: null, qty: 3 },
            { sparePartId: null, partOther: 'โอริง', unitOther: 'ชิ้น', qty: 0.3 },
            { sparePartId: 3, partOther: null, unitOther: null, qty: 1 },
        ]);
    });
    it('empty → empty', () => expect(mergeLines([])).toEqual([]));
});

describe('partsText (status note / notification / export)', () => {
    it('code name ×qty unit, others marked, trailing zeros dropped', () => {
        const lines = [
            { sparePart: { code: 'BRG-6205', name: 'ลูกปืน', unit: 'ตัว' }, qty: '2.00' },
            { sparePart: null, partOther: 'โอริง', unitOther: 'ชิ้น', qty: 1.5 },
        ];
        expect(partsText(lines)).toBe('BRG-6205 ลูกปืน ×2 ตัว, โอริง (อื่นๆ) ×1.5 ชิ้น');
        expect(partsText([])).toBe('');
    });
});

describe('pickPartOptions (B13b dropdown)', () => {
    const parts = [
        { id: 1, code: 'C-GEN', status: 'use', componentTypeIds: [] },
        { id: 2, code: 'A-MOTOR', status: 'use', componentTypeIds: [6] },
        { id: 3, code: 'B-PUMP', status: 'use', componentTypeIds: [2] },
        { id: 4, code: 'D-MOTOR', status: 'use', componentTypeIds: [6, 2] },
        { id: 5, code: 'E-OFF', status: 'inactive', componentTypeIds: [6] },
        { id: 6, code: 'A-GEN', status: 'use', componentTypeIds: [] },
    ];

    it('active only; bound to the type first, then general, then the rest — each by code', () => {
        expect(pickPartOptions(parts, 6).map((p) => [p.code, p.match])).toEqual([
            ['A-MOTOR', 'type'],
            ['D-MOTOR', 'type'],
            ['A-GEN', 'general'],
            ['C-GEN', 'general'],
            ['B-PUMP', 'other'],
        ]);
    });

    it('no type → general first, then the rest', () => {
        expect(pickPartOptions(parts, null).map((p) => p.code)).toEqual(['A-GEN', 'C-GEN', 'A-MOTOR', 'B-PUMP', 'D-MOTOR']);
    });
});
