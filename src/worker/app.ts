// Hono app for the Cloudflare Worker. Kept separate from index.ts so tests
// can import the app directly.
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { Env } from './env';
import { corsMiddleware, rateLimit } from './middleware';
import geo from './routes/geo';
import forecasts from './routes/forecasts';
import wta from './routes/wta';

const app = new Hono<{ Bindings: Env }>();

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
    environment: c.env.ENVIRONMENT
  })
);

// Stricter limit for forecasts, as in Express
app.use(
  '/forecasts/*',
  rateLimit('FORECAST_RATE_LIMITER', {
    error: 'Too many forecast requests from this IP, please try again later',
    retryAfter: '1 minute',
    tip: 'Forecast data is cached for hours - repeated requests are unnecessary'
  })
);

app.route('/geo', geo);
app.route('/forecasts', forecasts);
app.route('/api/wta', wta);

export default app;
