// DEV ONLY — B20 guide screenshots run on a copy DB with demo data only (the dev DB has real people).
// Preload: takes .env as is, swaps the database Press_MS_dev → Press_MS_guide and the upload folder,
// in memory only (never writes or prints .env). dotenv in server.js doesn't override what's set here.
//
//   node -r ./prisma/guide-env.js server.js
//   node -r ./prisma/guide-env.js node_modules/prisma/build/index.js migrate deploy
//   node -r ./prisma/guide-env.js prisma/seed.js   (seed-demo.js, seed-mock.js --apply)
const path = require('path');
const env = require('dotenv').config({ path: path.join(__dirname, '..', '.env'), processEnv: {} }).parsed ?? {};
const url = env.DATABASE_URL ?? '';
const guide = url.replace(/(database=)Press_MS_dev(?=;|$)/i, '$1Press_MS_guide');
if (guide === url) throw new Error('guide-env: DATABASE_URL in .env does not point at Press_MS_dev — refusing to guess');
process.env.DATABASE_URL = guide;
process.env.GUIDE_DB = 'Press_MS_guide'; // B23: server.js sends it as X-Guide-DB → scenario.mjs guard
process.env.UPLOAD_ROOT = '../maintenance-system-uploads-guide';
