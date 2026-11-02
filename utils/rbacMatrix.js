// Role → permission matrix — the code form of spec §3.1 (maintenance-request-requirements.md).
// Single source of truth for prisma/seed.js; guarded by utils/__tests__/rbacMatrix.test.js.
// Fine-grained rules (e.g. "only the PRIMARY technician may mark DONE", "REQUESTER_LEAD only
// for their own department") are checked in the repair domain, not here.

const ROLES = ['REQUESTER', 'REQUESTER_LEAD', 'TECHNICIAN', 'LEADER', 'SUPERVISOR', 'ADMIN'];

const PERMISSIONS = [
    { code: 'repair.create', description: 'แจ้งซ่อม' },
    { code: 'repair.view.dept', description: 'ดูใบแจ้งซ่อมของแผนกตัวเอง' },
    { code: 'repair.view.all', description: 'ดูงานซ่อมทั้งหมด' },
    { code: 'repair.cancel.own', description: 'ยกเลิกใบแจ้งของตัวเอง (ก่อนเริ่มซ่อม)' },
    { code: 'repair.cancel.dept', description: 'ยกเลิกใบแจ้งของแผนก (ก่อนเริ่มซ่อม)' },
    { code: 'repair.cancel.any', description: 'ยกเลิกใบแจ้งใดก็ได้ (ก่อนเริ่มซ่อม)' },
    { code: 'repair.confirm', description: 'ยืนยันรับเครื่อง / ตีกลับ' },
    { code: 'repair.work', description: 'รับงาน / เข้าร่วมงาน / บันทึกเวลา / ซ่อมเสร็จ / รออะไหล่' },
    { code: 'repair.assign', description: 'มอบหมาย / โอนงาน / เปลี่ยนช่างหลัก' },
    { code: 'repair.priority', description: 'ปรับ Priority' },
    { code: 'repair.edit_done', description: 'แก้ข้อมูลซ่อมหลังซ่อมเสร็จ' },
    { code: 'report.view.dept', description: 'รายงาน / KPI ของแผนกตัวเอง' },
    { code: 'report.view.all', description: 'รายงาน / KPI ทั้งหมด' },
    { code: 'master.manage', description: 'Master เครื่องจักร / Component / Failure code / อะไหล่' },
    { code: 'calendar.company', description: 'ปฏิทินวันหยุดบริษัท' },
    { code: 'calendar.line', description: 'วันทำงานพิเศษ / วันหยุดเฉพาะไลน์' },
    { code: 'user.manage', description: 'จัดการผู้ใช้ / แผนก / บัตร' },
    { code: 'role.manage', description: 'จัดการ Role และสิทธิ์' },
    { code: 'setting.manage', description: 'ค่าระบบ' },
    { code: 'audit.view', description: 'ดูประวัติการเปลี่ยนแปลง (Audit Log)' },
    // Template example resource — removed together with Example in B3.
    { code: 'example.manage', description: 'Example (ตัวอย่างของ template)' },
];

const REQUESTER = ['repair.create', 'repair.view.dept', 'repair.cancel.own', 'report.view.dept'];
const TECHNICIAN = ['repair.create', 'repair.view.all', 'repair.work'];
const LEADER = [
    ...TECHNICIAN,
    'repair.cancel.any',
    'repair.assign',
    'repair.priority',
    'repair.edit_done',
    'report.view.all',
];

const ROLE_PERMISSIONS = {
    REQUESTER,
    REQUESTER_LEAD: ['repair.create', 'repair.view.dept', 'repair.cancel.dept', 'repair.confirm', 'report.view.dept'],
    TECHNICIAN,
    LEADER,
    SUPERVISOR: [...LEADER, 'master.manage', 'calendar.line', 'audit.view'],
    ADMIN: [
        'repair.view.all',
        'report.view.all',
        'master.manage',
        'calendar.company',
        'calendar.line',
        'user.manage',
        'role.manage',
        'setting.manage',
        'audit.view',
        'example.manage',
    ],
};

function permissionsOf(role) {
    return ROLE_PERMISSIONS[role] ?? [];
}

module.exports = { ROLES, PERMISSIONS, ROLE_PERMISSIONS, permissionsOf };
