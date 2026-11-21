const { machineStatus, MACHINE_STATUS } = require('../lineBoard');

const at = (hhmm) => new Date(`2026-11-21T${hhmm}:00+07:00`);
const r = (id, impact, status, hhmm = '08:00') => ({ id, impact, status, stoppedAt: at(hhmm), holdReason: status === 'ON_HOLD' ? 'รออะไหล่' : null });

describe('machineStatus (B8 line screen tiles)', () => {
    it('no active request → เดินปกติ', () => {
        expect(machineStatus([])).toEqual({ status: 'RUNNING', requestId: null, since: null, onHold: false });
        expect(machineStatus([r(1, 'LINE_STOP', 'CLOSED'), r(2, 'ABNORMAL', 'CANCELLED')]).status).toBe('RUNNING');
    });

    it('an unfinished Line stop → หยุด since its stoppedAt (wins over everything)', () => {
        expect(machineStatus([r(1, 'ABNORMAL', 'OPEN', '07:00'), r(2, 'LINE_STOP', 'IN_PROGRESS', '09:00')])).toEqual({ status: 'STOPPED', requestId: 2, since: at('09:00'), onHold: false });
        expect(machineStatus([r(3, 'LINE_STOP', 'REWORK')]).status).toBe('STOPPED');
    });

    it('a Line stop waiting for parts is still stopped, flagged onHold', () => {
        expect(machineStatus([r(1, 'LINE_STOP', 'ON_HOLD')])).toMatchObject({ status: 'STOPPED', onHold: true, requestId: 1 });
    });

    it('a Line stop already DONE (waiting for the line) → รอยืนยัน', () => {
        expect(machineStatus([r(1, 'LINE_STOP', 'DONE')])).toMatchObject({ status: 'WAIT_CONFIRM', requestId: 1 });
    });

    it('other unfinished requests → ผิดปกติ (beats รอยืนยัน); oldest one is linked', () => {
        expect(machineStatus([r(1, 'LINE_STOP', 'DONE'), r(5, 'QUALITY', 'ON_HOLD', '10:00'), r(4, 'ABNORMAL', 'OPEN', '09:00')])).toEqual({ status: 'ABNORMAL', requestId: 4, since: at('09:00'), onHold: false });
    });

    it('statuses are the 4 tile kinds', () => {
        expect(MACHINE_STATUS).toEqual(['STOPPED', 'ABNORMAL', 'WAIT_CONFIRM', 'RUNNING']);
    });
});
