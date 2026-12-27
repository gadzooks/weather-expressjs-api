// /admin: the allow-list of members (admins only; see app.ts).
//   GET    /admin/users          { data: { members, admins } }
//   PUT    /admin/users/:email   add a member
//   DELETE /admin/users/:email   remove a member
// Admins come from the ADMIN_EMAILS secret and can't be changed here.
import { Hono } from 'hono';
import { AppEnv } from '../middleware';
import {
  addMember,
  adminEmails,
  isEmail,
  listMembers,
  normalizeEmail,
  removeMember
} from '../accounts';

const admin = new Hono<AppEnv>();

const NO_STORE = { 'Cache-Control': 'no-store' };

admin.get('/users', async (c) => {
  try {
    const members = await listMembers(c.env);
    return c.json(
      { data: { members, admins: adminEmails(c.env) } },
      200,
      NO_STORE
    );
  } catch (err) {
    console.error('GET /admin/users error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

admin.put('/users/:email', async (c) => {
  const email = normalizeEmail(c.req.param('email'));
  if (!isEmail(email)) return c.json({ error: 'Not an email address' }, 400);
  try {
    const member = await addMember(c.env, email, c.get('session')?.email ?? '');
    return c.json({ data: { member } }, 200, NO_STORE);
  } catch (err) {
    console.error('PUT /admin/users error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

admin.delete('/users/:email', async (c) => {
  const email = normalizeEmail(c.req.param('email'));
  if (!isEmail(email)) return c.json({ error: 'Not an email address' }, 400);
  try {
    await removeMember(c.env, email);
    return c.body(null, 204);
  } catch (err) {
    console.error('DELETE /admin/users error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

export default admin;
