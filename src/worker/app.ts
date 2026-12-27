// Hono app for the Cloudflare Worker. Kept separate from index.ts so tests
// can import the app directly.
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import {
  AppEnv,
  bySessionOrIp,
  corsMiddleware,
  rateLimit,
  requireRole,
  requireSession
} from './middleware';
import geo from './routes/geo';
import forecasts from './routes/forecasts';
import wta from './routes/wta';
import passes from './routes/passes';
import session from './routes/session';
import admin from './routes/admin';
import { buildInfo } from './buildInfo';

const app = new Hono<AppEnv>();

app.use(corsMiddleware);
app.use(secureHeaders());
app.use(
  rateLimit('GLOBAL_RATE_LIMITER', {
    error: 'Too many requests from this IP, please try again later',
    retryAfter: '1 minute'
  })
);

app.get('/', (c) => c.html('<h1>Hello from the Cloudflare Worker!</h1>'));

app.get('/health', (c) =>
  c.json({
    status: 'UP',
    runtime: 'cloudflare-workers',
    environment: c.env.ENVIRONMENT,
    // Deployed commit and latest changes (the app's Settings → About)
    build: buildInfo
  })
);

// Session tokens are issued per solved Turnstile challenge; limit per IP
app.use(
  '/auth/*',
  rateLimit('SESSION_RATE_LIMITER', {
    error: 'Too many session requests, please try again later',
    retryAfter: '1 minute'
  })
);
app.route('/auth', session);

// API routes need a session when AUTH_MODE = "required" (/, /health and
// /auth/session stay open)
for (const path of [
  '/geo',
  '/geo/*',
  '/forecasts/*',
  '/api/wta/*',
  '/passes',
  '/admin/*'
]) {
  app.use(path, requireSession);
}

// Roles (accounts.ts). Trip reports go to members once TRIP_REPORTS_ROLE is
// set; until then any session, as before.
app.use(
  '/api/wta/*',
  requireRole((env) => env.TRIP_REPORTS_ROLE)
);
app.use('/forecasts/clear', requireRole('admin'));
app.use('/admin/*', requireRole('admin'));

// Stricter limit for forecasts; per session when there is one
app.use(
  '/forecasts/*',
  rateLimit(
    'FORECAST_RATE_LIMITER',
    {
      error: 'Too many forecast requests, please try again later',
      retryAfter: '1 minute',
      tip: 'Forecast data is cached for hours - repeated requests are unnecessary'
    },
    bySessionOrIp
  )
);

app.route('/geo', geo);
app.route('/forecasts', forecasts);
app.route('/api/wta', wta);
app.route('/passes', passes);
app.route('/admin', admin);

export default app;
