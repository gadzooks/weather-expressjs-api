// Hono app for the Cloudflare Worker. Kept separate from index.ts so tests
// can import the app directly.
import { Hono } from 'hono';
import { Env } from './env';
import geo from './routes/geo';
import forecasts from './routes/forecasts';

const app = new Hono<{ Bindings: Env }>();

app.get('/', (c) => c.html('<h1>Hello from the Cloudflare Worker!</h1>'));

app.get('/health', (c) =>
  c.json({
    status: 'UP',
    runtime: 'cloudflare-workers',
    environment: c.env.ENVIRONMENT
  })
);

app.route('/geo', geo);
app.route('/forecasts', forecasts);

export default app;
