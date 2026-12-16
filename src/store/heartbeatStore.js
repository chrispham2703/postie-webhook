const prisma = require('../db');

async function upsertHeartbeat(name, at) {
    return prisma.workerHeartbeat.upsert({
        where: { name },
        create: { name, lastSeenAt: at },
        update: { lastSeenAt: at },
    });
}

async function findAllHeartbeats() {
    return prisma.workerHeartbeat.findMany();
}

module.exports = { upsertHeartbeat, findAllHeartbeats };
