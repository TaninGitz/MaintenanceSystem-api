// Single shared PrismaClient for the whole app. Every controller/util MUST
// `require('../utils/prismaClient')` — do NOT `new PrismaClient()` per file, or you
// exhaust the DB connection pool (a real bug fixed in the reference project).
const { PrismaClient } = require('../generated/prisma');

module.exports = new PrismaClient();
