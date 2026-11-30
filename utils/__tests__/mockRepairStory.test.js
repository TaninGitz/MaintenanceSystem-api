// B18 mock data — the story of one repair request must follow the real rules (repairFlow.ACTION_TARGET,
// WorkLog rules of RepairController: start/resume open the actor's log, startWork opens a helper's,
// hold / done / cancel close everyone's).
const { mulberry32, simulate, historicalPlan } = require('../mockRepairStory');
const { ACTION_TARGET } = require('../repairFlow');

const T0 = new Date('2026-10-05T02:00:00Z'); // Mon 09:00 Bangkok
const at = (min) => new Date(T0.getTime() + min * 60000);
const PEOPLE = { reporter: 'req', primary: 'tech1', helper: 'tech2', confirmer: 'lead', leader: 'leader' };

describe('mulberry32', () => {
    it('same seed → same numbers, in [0, 1)', () => {
        const a = mulberry32(42);
        const b = mulberry32(42);
        const xs = Array.from({ length: 5 }, () => a());
        expect(xs).toEqual(Array.from({ length: 5 }, () => b()));
        expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    });
});

describe('simulate (steps → status logs, team, work logs)', () => {
    it('plain flow: report → claim → start → done → confirm', () => {
        const s = simulate([
            { action: 'report', at: at(0), actor: 'req' },
            { action: 'claim', at: at(5), actor: 'tech1' },
            { action: 'start', at: at(10), actor: 'tech1' },
            { action: 'done', at: at(70), actor: 'tech1' },
            { action: 'confirm', at: at(90), actor: 'lead' },
        ]);
        expect(s.status).toBe('CLOSED');
        expect(s.statusLogs.map((l) => [l.from, l.to])).toEqual([[null, 'OPEN'], ['OPEN', 'ASSIGNED'], ['ASSIGNED', 'IN_PROGRESS'], ['IN_PROGRESS', 'DONE'], ['DONE', 'CLOSED']]);
        expect(s).toMatchObject({ firstAssignedAt: at(5), lastDoneAt: at(70), closedAt: at(90), closedBy: 'lead', autoClosed: false, reworkCount: 0 });
        expect(s.assignments).toEqual([{ user: 'tech1', role: 'PRIMARY', joinedAt: at(5), leftAt: null }]);
        expect(s.workLogs).toEqual([{ user: 'tech1', startedAt: at(10), endedAt: at(70) }]);
    });

    it('helper, hold (everyone stops), resume (only the resumer), rework round', () => {
        const s = simulate([
            { action: 'report', at: at(0), actor: 'req' },
            { action: 'claim', at: at(3), actor: 'tech1' },
            { action: 'start', at: at(8), actor: 'tech1' },
            { action: 'join', at: at(20), actor: 'tech2' },
            { action: 'startWork', at: at(21), actor: 'tech2' },
            { action: 'hold', at: at(60), actor: 'tech1', note: 'รอซีล' },
            { action: 'resume', at: at(600), actor: 'tech1' },
            { action: 'done', at: at(660), actor: 'tech1' },
            { action: 'rework', at: at(700), actor: 'lead', note: 'ยังรั่ว' },
            { action: 'start', at: at(720), actor: 'tech1' },
            { action: 'done', at: at(760), actor: 'tech1' },
            { action: 'confirm', at: at(800), actor: 'lead' },
        ]);
        expect(s.workLogs).toEqual([
            { user: 'tech1', startedAt: at(8), endedAt: at(60) },
            { user: 'tech2', startedAt: at(21), endedAt: at(60) },
            { user: 'tech1', startedAt: at(600), endedAt: at(660) },
            { user: 'tech1', startedAt: at(720), endedAt: at(760) },
        ]);
        expect(s).toMatchObject({ status: 'CLOSED', reworkCount: 1, lastDoneAt: at(760), holdReason: null });
        expect(s.assignments.map((a) => [a.user, a.role])).toEqual([['tech1', 'PRIMARY'], ['tech2', 'HELPER']]);
        expect(s.statusLogs.find((l) => l.to === 'ON_HOLD').note).toBe('รอซีล');
    });

    it('auto-close = system (no actor); cancel closes the team', () => {
        const a = simulate([
            { action: 'report', at: at(0), actor: 'req' },
            { action: 'claim', at: at(5), actor: 'tech1' },
            { action: 'start', at: at(6), actor: 'tech1' },
            { action: 'done', at: at(30), actor: 'tech1' },
            { action: 'autoClose', at: at(800) },
        ]);
        expect(a).toMatchObject({ status: 'CLOSED', autoClosed: true, closedBy: null, closedAt: at(800) });
        expect(a.statusLogs.at(-1)).toMatchObject({ from: 'DONE', to: 'CLOSED', actor: null });
        const c = simulate([
            { action: 'report', at: at(0), actor: 'req' },
            { action: 'claim', at: at(5), actor: 'tech1' },
            { action: 'cancel', at: at(9), actor: 'req', note: 'แจ้งผิดเครื่อง' },
        ]);
        expect(c.status).toBe('CANCELLED');
        expect(c.assignments[0].leftAt).toEqual(at(9));
    });

    it('stops where the steps stop (open jobs) — a running log stays open', () => {
        const s = simulate([
            { action: 'report', at: at(0), actor: 'req' },
            { action: 'claim', at: at(5), actor: 'tech1' },
            { action: 'start', at: at(6), actor: 'tech1' },
        ]);
        expect(s.status).toBe('IN_PROGRESS');
        expect(s.workLogs).toEqual([{ user: 'tech1', startedAt: at(6), endedAt: null }]);
        expect(s.lastDoneAt).toBeNull();
    });

    it('rejects a step the real rules refuse, or time going backwards', () => {
        expect(() => simulate([{ action: 'report', at: at(0), actor: 'req' }, { action: 'start', at: at(5), actor: 'tech1' }])).toThrow(/start.*OPEN/);
        expect(() => simulate([{ action: 'report', at: at(0), actor: 'req' }, { action: 'claim', at: at(-1), actor: 'tech1' }])).toThrow(/time/);
    });
});

describe('historicalPlan (random but always valid)', () => {
    it('500 seeds: every step allowed by ACTION_TARGET, time increasing, ends CLOSED or CANCELLED', () => {
        const seen = new Set();
        for (let seed = 1; seed <= 500; seed++) {
            const rng = mulberry32(seed);
            const impact = ['LINE_STOP', 'ABNORMAL', 'QUALITY'][seed % 3];
            const steps = historicalPlan(rng, T0, impact, PEOPLE);
            const s = simulate(steps); // throws on any invalid step
            expect(['CLOSED', 'CANCELLED']).toContain(s.status);
            for (let i = 1; i < steps.length; i++) expect(steps[i].at.getTime()).toBeGreaterThanOrEqual(steps[i - 1].at.getTime());
            for (const l of s.statusLogs.slice(1)) {
                const rule = l.action === 'autoClose' ? ACTION_TARGET.confirm : ACTION_TARGET[l.action];
                expect(rule.from).toContain(l.from);
            }
            expect(s.workLogs.every((w) => w.endedAt && w.endedAt >= w.startedAt)).toBe(true);
            steps.forEach((st) => seen.add(st.action));
        }
        // the generator really produces the variety the demo needs
        for (const a of ['claim', 'start', 'join', 'startWork', 'hold', 'resume', 'done', 'rework', 'confirm', 'autoClose', 'cancel']) expect(seen).toContain(a);
    });

    it('stopped time comes before the report; line stop is answered faster on average', () => {
        const resp = { LINE_STOP: [], ABNORMAL: [] };
        for (let seed = 1; seed <= 200; seed++) {
            for (const impact of Object.keys(resp)) {
                const steps = historicalPlan(mulberry32(seed), T0, impact, PEOPLE);
                expect(steps[0].stoppedAt.getTime()).toBeLessThan(steps[0].at.getTime());
                const claim = steps.find((s) => s.action === 'claim');
                if (claim) resp[impact].push(claim.at - steps[0].at);
            }
        }
        const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
        expect(avg(resp.LINE_STOP)).toBeLessThan(avg(resp.ABNORMAL));
    });
});
