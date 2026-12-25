import { serveAuth } from '../packages/server/src/authProcess';
import { mountAuthRoutes } from './authRoutes';

await serveAuth((app, users, hooks) => mountAuthRoutes(app, users, hooks, true));
