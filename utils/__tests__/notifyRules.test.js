const { eventNotifications, escalationStep, reminderDue, autoCloseDue, confirmLeads } = require('../notifyRules');

const req = (extra = {}) => ({ id: 9, code: 'MR-2611-0009', impact: 'ABNORMAL', reportedById: 1, departmentId: 10, machine: { code: 'M-PRESS-02' }, symptom: 'เซนเซอร์ไม่ทำงาน', ...extra });
const to = (list) => list.map((n) => n.to);

describe('eventNotifications (spec §9.2 — who hears about what)', () => {
    it('new request → all technicians + leaders; Line stop adds supervisors + sound', () => {
        const n = eventNotifications({ type: 'created', request: req() });
        expect(to(n)).toEqual([{ roles: ['TECHNICIAN', 'LEADER'] }]);
        expect(n[0]).toMatchObject({ type: 'NEW', sound: false, title: 'งานใหม่ M-PRESS-02' });
        const ls = eventNotifications({ type: 'created', request: req({ impact: 'LINE_STOP' }) });
        expect(to(ls)).toEqual([{ roles: ['TECHNICIAN', 'LEADER', 'SUPERVISOR'] }]);
        expect(ls[0]).toMatchObject({ type: 'NEW_LINE_STOP', sound: true, title: 'เครื่องหยุด M-PRESS-02' });
    });

    it('claim → the reporter', () => {
        expect(eventNotifications({ type: 'claim', request: req(), actorName: 'สมชาย' })).toEqual([
            { to: { userIds: [1] }, type: 'TAKEN', title: 'มีคนรับงาน MR-2611-0009 แล้ว', body: 'สมชาย · M-PRESS-02', sound: false },
        ]);
    });

    it('assign on OPEN → the technician + the reporter', () => {
        const n = eventNotifications({ type: 'assign', request: req(), wasOpen: true, newPrimary: { id: 5, name: 'วีระ' }, oldPrimary: null });
        expect(n.map((x) => [x.to, x.type])).toEqual([
            [{ userIds: [5] }, 'ASSIGNED_TO_YOU'],
            [{ userIds: [1] }, 'TAKEN'],
        ]);
    });

    it('transfer → new primary + old primary (moved out, or kept as helper)', () => {
        const out = eventNotifications({ type: 'assign', request: req(), wasOpen: false, newPrimary: { id: 5, name: 'วีระ' }, oldPrimary: { id: 4, name: 'สมชาย' }, keptAsHelper: false });
        expect(out.map((x) => [x.to, x.type])).toEqual([
            [{ userIds: [5] }, 'ASSIGNED_TO_YOU'],
            [{ userIds: [4] }, 'TRANSFERRED_OUT'],
        ]);
        const kept = eventNotifications({ type: 'assign', request: req(), wasOpen: false, newPrimary: { id: 5, name: 'วีระ' }, oldPrimary: { id: 4, name: 'สมชาย' }, keptAsHelper: true });
        expect(kept[1]).toMatchObject({ to: { userIds: [4] }, type: 'NOW_HELPER' });
    });

    it('helper added → that technician; joining yourself → nobody', () => {
        expect(eventNotifications({ type: 'addHelper', request: req(), helper: { id: 6, name: 'ธนา' } }).map((x) => [x.to, x.type])).toEqual([[{ userIds: [6] }, 'HELPER_ADDED']]);
        expect(eventNotifications({ type: 'join', request: req() })).toEqual([]);
    });

    it('done → reporter + REQ_LEAD of the reporting department', () => {
        expect(to(eventNotifications({ type: 'done', request: req() }))).toEqual([{ userIds: [1] }, { deptLeads: 10 }]);
    });

    it('rework → the team + leaders (reason in the body); hold → reporter + leaders', () => {
        const rw = eventNotifications({ type: 'rework', request: req(), teamIds: [4, 6], reason: 'ยังรั่ว' });
        expect(to(rw)).toEqual([{ userIds: [4, 6] }, { roles: ['LEADER'] }]);
        expect(rw[0].body).toContain('ยังรั่ว');
        expect(to(eventNotifications({ type: 'hold', request: req(), reason: 'รอซีล' }))).toEqual([{ userIds: [1] }, { roles: ['LEADER'] }]);
    });

    it('cancel → technicians in the job (none → no notification)', () => {
        expect(to(eventNotifications({ type: 'cancel', request: req(), teamIds: [4], reason: 'แจ้งผิด' }))).toEqual([{ userIds: [4] }]);
        expect(eventNotifications({ type: 'cancel', request: req(), teamIds: [], reason: 'x' })).toEqual([]);
    });

    it('no department and no line owner → done goes to the reporter only', () => {
        expect(to(eventNotifications({ type: 'done', request: req({ departmentId: null }) }))).toEqual([{ userIds: [1] }]);
    });

    it('B8c: done also reaches the leads of the department owning the line (once when the same)', () => {
        expect(to(eventNotifications({ type: 'done', request: req({ departmentId: 30, lineDepartmentId: 10 }) }))).toEqual([{ userIds: [1] }, { deptLeads: 30 }, { deptLeads: 10 }]);
        expect(to(eventNotifications({ type: 'done', request: req({ lineDepartmentId: 10 }) }))).toEqual([{ userIds: [1] }, { deptLeads: 10 }]);
        expect(to(eventNotifications({ type: 'done', request: req({ departmentId: null, lineDepartmentId: 10 }) }))).toEqual([{ userIds: [1] }, { deptLeads: 10 }]);
    });

    it('B8c: confirmLeads = reporting department + line owner, nulls and duplicates dropped', () => {
        expect(confirmLeads({ departmentId: 30, lineDepartmentId: 10 })).toEqual([{ deptLeads: 30 }, { deptLeads: 10 }]);
        expect(confirmLeads({ departmentId: 10, lineDepartmentId: 10 })).toEqual([{ deptLeads: 10 }]);
        expect(confirmLeads({ departmentId: null, lineDepartmentId: null })).toEqual([]);
    });
});

describe('escalationStep (spec §9.3, X = 10 / Y = 20)', () => {
    const P = { ESCALATE_OPEN_MIN: 10, ESCALATE_SUP_MIN: 20 };
    const now = new Date('2026-11-21T03:00:00Z');
    const open = (min, extra = {}) => ({ status: 'OPEN', impact: 'ABNORMAL', escalationLevel: 0, reportedAt: new Date(now.getTime() - min * 60000), ...extra });

    it('X → leader (level 1), Y → supervisor (level 2); exactly X is not yet', () => {
        expect(escalationStep(open(10), now, P, false)).toEqual({ level: 0, notify: [] });
        expect(escalationStep(open(11), now, P, false)).toEqual({ level: 1, notify: ['LEADER'] });
        expect(escalationStep(open(21, { escalationLevel: 1 }), now, P, false)).toEqual({ level: 2, notify: ['SUPERVISOR'] });
        expect(escalationStep(open(25), now, P, false)).toEqual({ level: 2, notify: ['LEADER', 'SUPERVISOR'] }); // missed a tick → both
    });

    it('Line stop past X → supervisor at once (and the leader)', () => {
        expect(escalationStep(open(11, { impact: 'LINE_STOP' }), now, P, false)).toEqual({ level: 2, notify: ['LEADER', 'SUPERVISOR'] });
    });

    it('already escalated / not OPEN → nothing', () => {
        expect(escalationStep(open(25, { escalationLevel: 2 }), now, P, false)).toEqual({ level: 2, notify: [] });
        expect(escalationStep(open(25, { status: 'ASSIGNED' }), now, P, false)).toEqual({ level: 0, notify: [] });
    });

    it('line off today: only Line stop escalates (user 2026-11-21)', () => {
        expect(escalationStep(open(30), now, P, true)).toEqual({ level: 0, notify: [] });
        expect(escalationStep(open(30, { impact: 'LINE_STOP' }), now, P, true).notify).toEqual(['LEADER', 'SUPERVISOR']);
    });
});

describe('reminderDue / autoCloseDue', () => {
    const now = new Date('2026-11-21T10:00:00Z');
    it('DONE waiting ≥ 2 h since done (or since the last reminder) → remind', () => {
        expect(reminderDue({ status: 'DONE', lastDoneAt: new Date('2026-11-21T08:00:00Z'), confirmRemindedAt: null }, now, 2)).toBe(true);
        expect(reminderDue({ status: 'DONE', lastDoneAt: new Date('2026-11-21T08:30:00Z'), confirmRemindedAt: null }, now, 2)).toBe(false);
        expect(reminderDue({ status: 'DONE', lastDoneAt: new Date('2026-11-21T06:00:00Z'), confirmRemindedAt: new Date('2026-11-21T09:00:00Z') }, now, 2)).toBe(false);
        expect(reminderDue({ status: 'CLOSED', lastDoneAt: new Date('2026-11-21T06:00:00Z'), confirmRemindedAt: null }, now, 2)).toBe(false);
    });
    it('auto-close once working minutes since DONE reach 12 h (spec §15 #2 / #11)', () => {
        expect(autoCloseDue(719, 12)).toBe(false);
        expect(autoCloseDue(720, 12)).toBe(true);
    });
});
