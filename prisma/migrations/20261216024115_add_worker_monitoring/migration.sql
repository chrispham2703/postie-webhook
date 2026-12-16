-- CreateTable
CREATE TABLE "worker_heartbeats" (
    "name" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "monitor_state" (
    "id" TEXT NOT NULL,
    "problemSince" TIMESTAMP(3),
    "problemKind" TEXT,
    "lastSentAt" TIMESTAMP(3),

    CONSTRAINT "monitor_state_pkey" PRIMARY KEY ("id")
);
