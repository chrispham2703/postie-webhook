const express = require('express');
const dotenv = require('dotenv');
const morgan = require('morgan');
const cors = require('cors');
dotenv.config();

const healthRouter = require('./routes/health');
const eventRouter = require('./routes/events');
const endpointRouter = require('./routes/endpoints');
const applicationRouter = require('./routes/applications');
const authRouter = require('./routes/auth');
const apiKeyRouter = require('./routes/apiKeys');
const dashboardEventsRouter = require('./routes/dashboardEvents');
const dashboardApplicationsRouter = require('./routes/dashboardApplications');
const dashboardEndpointsRouter = require('./routes/dashboardEndpoints');
const notFoundHandler = require('./middleware/notFoundHandler');
const errorHandler = require('./middleware/errorHandler');
const { connect, close } = require('./config/rabbitmq');
const prisma = require('./db');
const { onShutdown } = require('./utils/shutdown');
const { warnIfPrivateAllowed } = require('./utils/safeUrl');

const app = express();
// Railway puts one proxy in front of the app. Without this, req.ip is the
// proxy's address for every caller, so the rate limiters would count all
// customers in one shared bucket instead of per caller.
app.set('trust proxy', 1);
const allowedOrigin = process.env.FRONTEND_URL || 'http://localhost:5173';

// Set on SIGTERM. Tells keep-alive clients (Railway's proxy) to open a new
// connection, which lands on the new version instead of this one.
let closing = false;
app.use((req, res, next) => {
    if (closing) res.set('Connection', 'close');
    next();
});
app.use(morgan('combined'));
app.use(cors({ origin: allowedOrigin }));
app.use(express.json());
app.use('/health', healthRouter);
app.use('/api/events', eventRouter);
app.use('/api/endpoints', endpointRouter);
app.use('/api/applications', applicationRouter);
app.use('/api/auth', authRouter);
app.use('/api/api-keys', apiKeyRouter);
app.use('/api/dashboard/events', dashboardEventsRouter);
app.use('/api/dashboard/applications', dashboardApplicationsRouter);
app.use('/api/dashboard/endpoints', dashboardEndpointsRouter);
app.use(notFoundHandler);
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
const FORCE_CLOSE_MS = 8 * 1000;
async function start() {
    warnIfPrivateAllowed('api');
    await connect();
    const server = app.listen(PORT, () => {
        console.log(`Server running at http://localhost:${PORT}`);
    });

    // Stop accepting, let open requests finish, then close the queue and DB.
    onShutdown('api', async () => {
        closing = true;
        // A keep-alive socket that stays busy would hold server.close() open
        // past the 10s cap; cut whatever is left at 8s.
        const force = setTimeout(() => server.closeAllConnections(), FORCE_CLOSE_MS);
        await new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
        clearTimeout(force);
        await close();
        await prisma.$disconnect();
    });
}
start();
