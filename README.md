# maintenance-system-api — backend skeleton

Express 5 + Prisma 6 + RBAC (JWT access token + rotating refresh cookie). Plain JavaScript / CommonJS. รายละเอียด convention + lessons-learned ดู `../GUIDE.md`

## รัน
```bash
npm install
cp .env.example .env        # แก้ DATABASE_URL / SECRET_KEY / FRONTEND_ORIGIN
npx prisma migrate dev --name init
npm run seed                # admin / admin123 (บังคับเปลี่ยนรหัสรอบแรก)
npm run dev                 # http://localhost:3000  (health: /api/health)
npm test                    # Jest — pure functions ใน utils/
```

## โครง
```
server.js               route ทั้งหมด mount ที่นี่ (ไม่มี routes folder)
prisma/schema.prisma    RBAC+Auth core + Example (แม่แบบ master data)
prisma/seed.js          seed permission + admin role + admin user
middlewares/            authGuard, requirePermission (RBAC), rateLimiter
controllers/            AuthController, ExampleController (copy เป็นแม่แบบ)
utils/                  prismaClient (singleton), tokenUtils, storageProvider,
                        excelHelper, filenameHelper, circuitBreaker
utils/__tests__/        Jest tests (pure functions)
```

## เพิ่ม resource ใหม่
ดู `../GUIDE.md` §5 "เพิ่ม resource ใหม่" — copy `ExampleController.js`, เพิ่ม model + permission + route แล้วลบ Example ทิ้ง
