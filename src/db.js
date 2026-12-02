const { PrismaClient } = require('@prisma/client');

// One client, so one connection pool, per process. Every file uses this one
// instead of its own (docs/GRACEFUL_SHUTDOWN.md).
module.exports = new PrismaClient();
