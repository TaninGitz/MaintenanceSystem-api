const { ROLE_PERMISSIONS } = require('../rbacMatrix');
const {
    ACTION_TARGET,
    allowedActions,
    canView,
    defaultPriority,
    yymmOf,
    requestCode,
    validateStoppedAt,
    validateReport,
    validateDone,
} = require('../repairFlow');

// Actors built from the real role matrix so the tests follow spec §3.1.
const actor = (id, role, departmentId = 10) => ({ id, departmentId, permissions: ROLE_PERMISSIONS[role] });
const REQ = actor(1, 'REQUESTER');
const REQ_OTHER = actor(2, 'REQUESTER');
const LEAD = actor(3, 'REQUESTER_LEAD');
const LEAD_OTHER_DEPT = actor(4, 'REQUESTER_LEAD', 20);
const TECH = actor(5, 'TECHNICIAN', 30);
const TECH2 = actor(6, 'TECHNICIAN', 30);
const LEADER = actor(7, 'LEADER', 30);
const SUP = actor(8, 'SUPERVISOR', 30);
const ADMIN = actor(9, 'ADMIN', null);

// memberIds = everyone currently in the job (primary + helpers); workingIds = open WorkLog.
const req = (status, extra = {}) => ({
    status,
    reportedById: 1,
    departmentId: 10,
    primaryTechId: null,
    memberIds: extra.primaryTechId ? [extra.primaryTechId] : [],
    workingIds: [],
    ...extra,
});
const acts = (r, a) => allowedActions(r, a).sort();

describe('ACTION_TARGET (spec §6.2 diagram)', () => {
    it('maps each action to its from-states and target', () => {
        expect(ACTION_TARGET.claim).toEqual({ from: ['OPEN'], to: 'ASSIGNED' });
        expect(ACTION_TARGET.start).toEqual({ from: ['ASSIGNED', 'REWORK'], to: 'IN_PROGRESS' });
        expect(ACTION_TARGET.hold).toEqual({ from: ['IN_PROGRESS'], to: 'ON_HOLD' });
        expect(ACTION_TARGET.resume).toEqual({ from: ['ON_HOLD'], to: 'IN_PROGRESS' });
        expect(ACTION_TARGET.done).toEqual({ from: ['IN_PROGRESS'], to: 'DONE' });
        expect(ACTION_TARGET.confirm).toEqual({ from: ['DONE'], to: 'CLOSED' });
        expect(ACTION_TARGET.rework).toEqual({ from: ['DONE'], to: 'REWORK' });
        expect(ACTION_TARGET.cancel).toEqual({ from: ['OPEN', 'ASSIGNED'], to: 'CANCELLED' });
    });
});

describe('allowedActions', () => {
    it('OPEN: technician claims; leader claims/assigns/cancels/priority', () => {
        expect(acts(req('OPEN'), TECH)).toEqual(['claim']);
        expect(acts(req('OPEN'), LEADER)).toEqual(['assign', 'cancel', 'claim', 'priority']);
    });

    it('cancel: own request / own department lead / any (leader) — not another requester, not other dept lead', () => {
        expect(acts(req('OPEN'), REQ)).toEqual(['cancel']);
        expect(acts(req('OPEN'), REQ_OTHER)).toEqual([]);
        expect(acts(req('ASSIGNED', { primaryTechId: 5 }), LEAD)).toEqual(['cancel']);
        expect(acts(req('OPEN'), LEAD_OTHER_DEPT)).toEqual([]);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), REQ)).toEqual([]); // too late to cancel
    });

    it('ASSIGNED / REWORK: anyone in the job starts; others may join; primary adds helpers', () => {
        expect(acts(req('ASSIGNED', { primaryTechId: 5 }), TECH)).toEqual(['addHelper', 'start']);
        expect(acts(req('ASSIGNED', { primaryTechId: 5 }), TECH2)).toEqual(['join']);
        expect(acts(req('ASSIGNED', { primaryTechId: 5, memberIds: [5, 6] }), TECH2)).toEqual(['leave', 'start']);
        expect(acts(req('REWORK', { primaryTechId: 5 }), TECH)).toEqual(['addHelper', 'start']);
        expect(acts(req('REWORK', { primaryTechId: 5, memberIds: [5, 6] }), TECH2)).toEqual(['leave', 'start']);
        expect(acts(req('ASSIGNED', { primaryTechId: 5 }), LEADER)).toEqual(['addHelper', 'assign', 'cancel', 'join', 'priority']);
    });

    it('IN_PROGRESS: primary holds or finishes; everyone in the job starts / stops their own time', () => {
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5, workingIds: [5] }), TECH)).toEqual(['addHelper', 'done', 'hold', 'stopWork']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), TECH)).toEqual(['addHelper', 'done', 'hold', 'startWork']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), TECH2)).toEqual(['join']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5, memberIds: [5, 6] }), TECH2)).toEqual(['leave', 'startWork']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5, memberIds: [5, 6], workingIds: [6] }), TECH2)).toEqual(['leave', 'stopWork']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 7, workingIds: [7] }), LEADER)).toEqual(['addHelper', 'assign', 'done', 'hold', 'priority', 'stopWork']); // leader as primary
    });

    it('ON_HOLD: anyone in the job resumes; hold/done stay primary-only', () => {
        expect(acts(req('ON_HOLD', { primaryTechId: 5 }), TECH)).toEqual(['addHelper', 'resume']);
        expect(acts(req('ON_HOLD', { primaryTechId: 5, memberIds: [5, 6] }), TECH2)).toEqual(['leave', 'resume']);
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5, memberIds: [5, 6] }), TECH2)).not.toContain('done');
    });

    it('removeHelper only when there is a helper — primary or leader/supervisor', () => {
        const withHelper = req('IN_PROGRESS', { primaryTechId: 5, memberIds: [5, 6] });
        expect(acts(withHelper, TECH)).toContain('removeHelper');
        expect(acts(withHelper, LEADER)).toContain('removeHelper');
        expect(acts(withHelper, TECH2)).not.toContain('removeHelper'); // a helper uses leave
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), LEADER)).not.toContain('removeHelper');
    });

    it('the primary cannot leave (a leader transfers instead); requesters get no team actions', () => {
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), TECH)).not.toContain('leave');
        expect(acts(req('IN_PROGRESS', { primaryTechId: 5 }), REQ)).toEqual([]);
        expect(acts(req('ASSIGNED', { primaryTechId: 5 }), LEAD)).toEqual(['cancel']);
    });

    it('no team changes once DONE / CLOSED', () => {
        expect(acts(req('DONE', { primaryTechId: 5, memberIds: [5, 6] }), TECH)).toEqual([]);
        expect(acts(req('DONE', { primaryTechId: 5, memberIds: [5, 6] }), LEADER)).toEqual(['editDone', 'priority']);
    });

    it('DONE: lead of the reporting department confirms or reworks', () => {
        expect(acts(req('DONE', { primaryTechId: 5 }), LEAD)).toEqual(['confirm', 'rework']);
        expect(acts(req('DONE', { primaryTechId: 5 }), LEAD_OTHER_DEPT)).toEqual([]);
        expect(acts(req('DONE', { primaryTechId: 5 }), REQ)).toEqual([]);
        expect(acts(req('DONE', { primaryTechId: 5 }), TECH)).toEqual([]);
        expect(acts(req('DONE', { primaryTechId: 5 }), SUP)).toEqual(['editDone', 'priority']);
    });

    it('CLOSED / CANCELLED: only edit of repair data after close; nothing on cancelled', () => {
        expect(acts(req('CLOSED', { primaryTechId: 5 }), LEADER)).toEqual(['editDone']);
        expect(acts(req('CANCELLED'), LEADER)).toEqual([]);
        expect(acts(req('CLOSED', { primaryTechId: 5 }), ADMIN)).toEqual([]);
    });

    it('accepts permissions as a Set too', () => {
        expect(allowedActions(req('OPEN'), { ...TECH, permissions: new Set(TECH.permissions) })).toEqual(['claim']);
    });
});

describe('canView', () => {
    it('view.all sees everything; view.dept only its department; own request always', () => {
        expect(canView(req('OPEN', { departmentId: 99, reportedById: 50 }), TECH)).toBe(true);
        expect(canView(req('OPEN'), LEAD)).toBe(true);
        expect(canView(req('OPEN'), LEAD_OTHER_DEPT)).toBe(false);
        expect(canView(req('OPEN', { departmentId: 99 }), REQ)).toBe(true); // reporter moved department
        expect(canView(req('OPEN', { departmentId: 99, reportedById: 50 }), REQ)).toBe(false);
        expect(canView(req('OPEN', { departmentId: 99 }), ADMIN)).toBe(true);
    });

    it('B8: view.dept also sees every request on a line owned by its department (line screen)', () => {
        // reported by maintenance (dept 30) on a line of dept 10
        expect(canView(req('OPEN', { departmentId: 30, reportedById: 50, lineDepartmentId: 10 }), LEAD)).toBe(true);
        expect(canView(req('OPEN', { departmentId: 30, reportedById: 50, lineDepartmentId: 10 }), REQ)).toBe(true);
        expect(canView(req('OPEN', { departmentId: 30, reportedById: 50, lineDepartmentId: 10 }), LEAD_OTHER_DEPT)).toBe(false);
        // a user without a department never matches a null line department
        expect(canView(req('OPEN', { departmentId: 30, reportedById: 50, lineDepartmentId: null }), { ...REQ, departmentId: null })).toBe(false);
    });

    it('B8c: the lead of the department owning the line confirms / reworks too (user 2026-11-23)', () => {
        // maintenance (dept 30) reported it on a line of dept 10
        const onMyLine = (status) => req(status, { departmentId: 30, reportedById: 50, lineDepartmentId: 10, primaryTechId: 5 });
        expect(acts(onMyLine('DONE'), LEAD)).toEqual(['confirm', 'rework']);
        expect(acts(onMyLine('DONE'), LEAD_OTHER_DEPT)).toEqual([]);
        expect(acts(onMyLine('DONE'), REQ)).toEqual([]); // view.dept alone is not repair.confirm
        // the reporting department's lead still can
        expect(acts(onMyLine('DONE'), { ...LEAD, id: 33, departmentId: 30 })).toEqual(['confirm', 'rework']);
        // reporter without a department → the line owner still confirms
        expect(acts(req('DONE', { departmentId: null, reportedById: 50, lineDepartmentId: 10, primaryTechId: 5 }), LEAD)).toEqual(['confirm', 'rework']);
        // a lead without a department never matches a null line department
        expect(acts(req('DONE', { departmentId: null, reportedById: 50, lineDepartmentId: null, primaryTechId: 5 }), { ...LEAD, departmentId: null })).toEqual([]);
    });

    it('B8c: cancelling stays with the reporting department (user 2026-11-23)', () => {
        const r = req('OPEN', { departmentId: 30, reportedById: 50, lineDepartmentId: 10 });
        expect(acts(r, LEAD)).toEqual([]);
        expect(acts({ ...r, status: 'ASSIGNED', primaryTechId: 5 }, LEAD)).toEqual([]);
    });
});

// B25 (user 2026-12-03): home department 20 + looks after 10 and 40 (token departmentIds).
describe('B25: departments looked after besides the home one', () => {
    const MULTI_LEAD = { ...actor(11, 'REQUESTER_LEAD', 20), departmentIds: [20, 10, 40] };
    const MULTI_REQ = { ...actor(12, 'REQUESTER', 20), departmentIds: [20, 10] };
    const other = (status, extra = {}) => req(status, { reportedById: 50, primaryTechId: 5, ...extra });

    it('sees requests reported by / on a line of an extra department', () => {
        expect(canView(other('OPEN', { departmentId: 10 }), MULTI_LEAD)).toBe(true);
        expect(canView(other('OPEN', { departmentId: 99, lineDepartmentId: 40 }), MULTI_LEAD)).toBe(true);
        expect(canView(other('OPEN', { departmentId: 10 }), MULTI_REQ)).toBe(true);
    });

    it('not a department it looks after → still hidden', () => {
        expect(canView(other('OPEN', { departmentId: 99, lineDepartmentId: 98 }), MULTI_LEAD)).toBe(false);
        expect(canView(other('OPEN', { departmentId: 40 }), MULTI_REQ)).toBe(false);
    });

    it('confirms / reworks for an extra department (reporter or line owner)', () => {
        expect(acts(other('DONE', { departmentId: 10 }), MULTI_LEAD)).toEqual(['confirm', 'rework']);
        expect(acts(other('DONE', { departmentId: 99, lineDepartmentId: 40 }), MULTI_LEAD)).toEqual(['confirm', 'rework']);
        expect(acts(other('DONE', { departmentId: 99, lineDepartmentId: 98 }), MULTI_LEAD)).toEqual([]);
    });

    it('cancels for an extra reporting department; a requester still only cancels their own', () => {
        expect(acts(other('OPEN', { departmentId: 10, primaryTechId: null }), MULTI_LEAD)).toEqual(['cancel']);
        expect(acts(other('OPEN', { departmentId: 10, primaryTechId: null }), MULTI_REQ)).toEqual([]);
    });

    it('an extra department never gives a requester the confirm right', () => {
        expect(acts(other('DONE', { departmentId: 10 }), MULTI_REQ)).toEqual([]);
    });
});

describe('defaultPriority (decided 2026-11-20)', () => {
    it('Line stop = URGENT, quality = HIGH, abnormal = NORMAL', () => {
        expect(defaultPriority('LINE_STOP')).toBe('URGENT');
        expect(defaultPriority('QUALITY')).toBe('HIGH');
        expect(defaultPriority('ABNORMAL')).toBe('NORMAL');
    });
});

describe('request code MR-YYMM-NNNN (Bangkok month)', () => {
    it('yymm uses the local month', () => {
        expect(yymmOf(new Date('2026-11-30T16:59:59Z'))).toBe('2611');
        expect(yymmOf(new Date('2026-11-30T17:00:00Z'))).toBe('2612'); // already 1 Dec in Bangkok
        expect(yymmOf(new Date('2026-12-31T17:00:00Z'))).toBe('2701');
    });
    it('pads to 4 digits, grows past 9999', () => {
        expect(requestCode('2611', 1)).toBe('MR-2611-0001');
        expect(requestCode('2611', 9999)).toBe('MR-2611-9999');
        expect(requestCode('2611', 10000)).toBe('MR-2611-10000');
    });
});

describe('validateStoppedAt (spec §8.2)', () => {
    const now = new Date('2026-11-20T10:00:00Z');

    it('accepts now and up to 12 h back', () => {
        expect(validateStoppedAt('2026-11-20T10:00:00Z', { now, maxBackHours: 12 })).toEqual({ ok: true, value: new Date('2026-11-20T10:00:00Z') });
        expect(validateStoppedAt('2026-11-19T22:00:00Z', { now, maxBackHours: 12 }).ok).toBe(true);
    });

    it('rejects > 12 h back, the future, garbage', () => {
        expect(validateStoppedAt('2026-11-19T21:59:00Z', { now, maxBackHours: 12 })).toEqual({ ok: false, message: 'เวลาเครื่องหยุดย้อนได้ไม่เกิน 12 ชม.' });
        expect(validateStoppedAt('2026-11-20T10:05:00Z', { now, maxBackHours: 12 })).toEqual({ ok: false, message: 'เวลาเครื่องหยุดต้องไม่เป็นเวลาในอนาคต' });
        expect(validateStoppedAt('xx', { now, maxBackHours: 12 })).toEqual({ ok: false, message: 'เวลาเครื่องหยุดไม่ถูกต้อง' });
        expect(validateStoppedAt(undefined, { now, maxBackHours: 12 }).ok).toBe(false);
    });

    it('the limit is the system setting STOPPED_AT_MAX_BACK_HOURS (B12d)', () => {
        expect(validateStoppedAt('2026-11-19T21:59:00Z', { now, maxBackHours: 24 }).ok).toBe(true);
        expect(validateStoppedAt('2026-11-20T07:59:00Z', { now, maxBackHours: 2 })).toEqual({ ok: false, message: 'เวลาเครื่องหยุดย้อนได้ไม่เกิน 2 ชม.' });
        expect(validateStoppedAt('2026-11-20T08:00:00Z', { now, maxBackHours: 2 }).ok).toBe(true);
    });

    it('throws without maxBackHours rather than allowing any age', () => {
        expect(() => validateStoppedAt('2026-11-20T10:00:00Z', { now })).toThrow();
    });

    it('a device clock up to 2 min ahead is clamped to now', () => {
        expect(validateStoppedAt('2026-11-20T10:01:30Z', { now, maxBackHours: 12 })).toEqual({ ok: true, value: now });
    });

    it('not before the previous Line-stop DONE on the same machine', () => {
        const prevDoneAt = new Date('2026-11-20T08:00:00Z');
        expect(validateStoppedAt('2026-11-20T07:59:00Z', { now, prevDoneAt, maxBackHours: 12 }).ok).toBe(false);
        expect(validateStoppedAt('2026-11-20T07:59:00Z', { now, prevDoneAt, maxBackHours: 12 }).message).toMatch(/^ห้ามก่อนเวลาซ่อมเสร็จของใบก่อนหน้า/);
        expect(validateStoppedAt('2026-11-20T08:00:00Z', { now, prevDoneAt, maxBackHours: 12 }).ok).toBe(true);
    });

    it('same minute as the previous DONE (datetime-local has no seconds) → clamped to it', () => {
        const prevDoneAt = new Date('2026-11-20T08:00:25Z');
        expect(validateStoppedAt('2026-11-20T08:00:00Z', { now, prevDoneAt, maxBackHours: 12 })).toEqual({ ok: true, value: prevDoneAt });
        expect(validateStoppedAt('2026-11-20T07:59:30Z', { now, prevDoneAt, maxBackHours: 12 }).ok).toBe(true); // < 60 s before
        expect(validateStoppedAt('2026-11-20T07:59:25Z', { now, prevDoneAt, maxBackHours: 12 }).ok).toBe(false); // a full minute before
    });
});

describe('validateReport (spec §6.3)', () => {
    const base = { machineId: 3, impact: 'LINE_STOP', stoppedAt: '2026-11-20T10:00:00Z', symptomCodeId: 4 };

    it('normalises and fills the default priority', () => {
        expect(validateReport({ ...base, detail: '  มีน้ำมันหยด ', reportedComponentId: '7' })).toEqual({
            ok: true,
            value: { machineId: 3, impact: 'LINE_STOP', priority: 'URGENT', stoppedAt: '2026-11-20T10:00:00Z', symptomCodeId: 4, symptomOther: null, reportedComponentId: 7, detail: 'มีน้ำมันหยด' },
        });
    });

    it('symptom = code OR "อื่นๆ" text (code wins when both)', () => {
        expect(validateReport({ ...base, symptomCodeId: null, symptomOther: ' เสียงแปลก ' }).value).toMatchObject({ symptomCodeId: null, symptomOther: 'เสียงแปลก' });
        expect(validateReport({ ...base, symptomOther: 'x' }).value).toMatchObject({ symptomCodeId: 4, symptomOther: null });
        expect(validateReport({ ...base, symptomCodeId: null })).toEqual({ ok: false, message: 'กรุณาเลือกอาการ หรือพิมพ์ในช่องอื่นๆ' });
        expect(validateReport({ ...base, symptomCodeId: null, symptomOther: 'ก'.repeat(201) }).ok).toBe(false);
    });

    it('requires machine and a valid impact', () => {
        expect(validateReport({ ...base, machineId: 0 })).toEqual({ ok: false, message: 'กรุณาเลือกเครื่องจักร' });
        expect(validateReport({ ...base, impact: 'BIG' })).toEqual({ ok: false, message: 'กรุณาเลือกผลกระทบ' });
        expect(validateReport({ ...base, detail: 'ก'.repeat(1001) }).ok).toBe(false);
    });
});

describe('validateDone (spec §6.4)', () => {
    const base = { actualComponentId: 9, causeCodeId: 1, actionCodeId: 2 };

    it('actual component + cause + action required, "อื่นๆ" allowed', () => {
        expect(validateDone({ ...base, prevention: ' หล่อลื่นทุกสัปดาห์ ' })).toEqual({
            ok: true,
            value: { actualComponentId: 9, causeCodeId: 1, causeOther: null, actionCodeId: 2, actionOther: null, prevention: 'หล่อลื่นทุกสัปดาห์' },
        });
        expect(validateDone({ ...base, causeCodeId: null, causeOther: 'ฝุ่นเข้า' }).value).toMatchObject({ causeCodeId: null, causeOther: 'ฝุ่นเข้า' });
        expect(validateDone({ ...base, actualComponentId: null })).toEqual({ ok: false, message: 'กรุณาเลือกจุดเสียจริง' });
        expect(validateDone({ ...base, causeCodeId: null })).toEqual({ ok: false, message: 'กรุณาเลือกสาเหตุ หรือพิมพ์ในช่องอื่นๆ' });
        expect(validateDone({ ...base, actionCodeId: null })).toEqual({ ok: false, message: 'กรุณาเลือกการแก้ไข หรือพิมพ์ในช่องอื่นๆ' });
    });
});

describe('validateReason (cancel / hold / rework)', () => {
    const { validateReason } = require('../repairFlow');
    it('required, trimmed, max 1000', () => {
        expect(validateReason('  รออะไหล่ซีล ', 'เหตุผล')).toEqual({ ok: true, value: 'รออะไหล่ซีล' });
        expect(validateReason('   ', 'เหตุผล')).toEqual({ ok: false, message: 'กรุณาระบุเหตุผล' });
        expect(validateReason(undefined, 'เหตุผล').ok).toBe(false);
        expect(validateReason('ก'.repeat(1001), 'เหตุผล').ok).toBe(false);
    });
});

describe('B30 Job modify (MODIFY — install accessories, not a Breakdown)', () => {
    const { IMPACTS } = require('../repairPolicy');

    it('is a valid impact with NORMAL default priority', () => {
        expect(IMPACTS).toContain('MODIFY');
        expect(defaultPriority('MODIFY')).toBe('NORMAL');
    });

    it('report: no symptom / stop time needed, detail required; stoppedAt left to the server', () => {
        const body = { machineId: 3, impact: 'MODIFY', detail: '  ติดตั้งพัดลมเป่าชิ้นงาน ', reportedComponentId: '7', stoppedAt: '2026-11-20T10:00:00Z', symptomCodeId: 4, symptomOther: 'x' };
        expect(validateReport(body)).toEqual({
            ok: true,
            value: { machineId: 3, impact: 'MODIFY', priority: 'NORMAL', stoppedAt: null, symptomCodeId: null, symptomOther: null, reportedComponentId: 7, detail: 'ติดตั้งพัดลมเป่าชิ้นงาน' },
        });
    });

    it('report: detail is required and max 1000', () => {
        expect(validateReport({ machineId: 3, impact: 'MODIFY', detail: '   ' })).toEqual({ ok: false, message: 'กรุณาระบุรายละเอียดงานที่ต้องการให้ทำ' });
        expect(validateReport({ machineId: 3, impact: 'MODIFY' }).ok).toBe(false);
        expect(validateReport({ machineId: 3, impact: 'MODIFY', detail: 'ก'.repeat(1001) }).ok).toBe(false);
    });

    it('done: only "work done" required (kept in actionOther); codes / prevention dropped, component optional', () => {
        expect(validateDone({ actionOther: ' ติดตั้งพัดลม 2 ตัว ', causeCodeId: 1, actionCodeId: 2, prevention: 'x' }, 'MODIFY')).toEqual({
            ok: true,
            value: { actualComponentId: null, causeCodeId: null, causeOther: null, actionCodeId: null, actionOther: 'ติดตั้งพัดลม 2 ตัว', prevention: null },
        });
        expect(validateDone({ actionOther: 'ok', actualComponentId: '9' }, 'MODIFY').value.actualComponentId).toBe(9);
        expect(validateDone({ actionOther: '  ' }, 'MODIFY')).toEqual({ ok: false, message: 'กรุณาระบุสิ่งที่ทำ' });
        expect(validateDone({ actionOther: 'ก'.repeat(201) }, 'MODIFY').ok).toBe(false);
    });

    it('done: other impacts still need component + cause + action', () => {
        expect(validateDone({ actionOther: 'x' }, 'ABNORMAL')).toEqual({ ok: false, message: 'กรุณาเลือกจุดเสียจริง' });
    });
});
