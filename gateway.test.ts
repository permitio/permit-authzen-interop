import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createGateway } from '#gateway';

const upstream = fastify();
const env = {
  PERMIT_API_URL: '',
  PERMIT_PDP_URL: '',
  PERMIT_API_KEY: 'test-only-evaluation',
  PERMIT_IDP_PDP_URL: '',
  PERMIT_IDP_API_KEY: 'test-only-search',
};
const calls: { path: string; token: string | undefined; body: unknown }[] = [];
const user = { key: 'alice', email: 'alice@example.com', attributes: { team: 'books' } };
const request = {
  subject: { id: 'alice' },
  action: { name: 'read' },
  resource: { type: 'record', id: '123', properties: { owner: 'alice' } },
};
const evaluation = '/access/v1/evaluation';
const search = '/access/v1/search/resource';
const scope = { organization_id: 'org', project_id: 'project', environment_id: 'env' };
let gateway: ReturnType<typeof createGateway>;
let failPath = '';

beforeAll(async () => {
  upstream.addHook('preHandler', async (incoming, reply) => {
    calls.push({ path: incoming.url, token: incoming.headers.authorization, body: incoming.body });
    if (incoming.url === failPath) {
      return reply.code(503).send({ message: env.PERMIT_IDP_API_KEY });
    }
  });
  upstream.get('/v2/api-key/scope', () => scope);
  upstream.get('/v2/facts/project/env/users/:key', (incoming) =>
    incoming.url.endsWith('/bob') ? { key: 'bob' } : user,
  );
  upstream.post('/main/allowed', () => ({ allow: true }));
  upstream.post('/main/allowed/bulk', () => ({ allow: [{ allow: false }, { allow: true }] }));
  upstream.post('/idp/user-permissions', () => ({
    '123': { permissions: ['record:read', 'record:edit'] },
    '456': { permissions: ['record:edit'] },
    '789': { permissions: ['other:read'] },
  }));
  upstream.post('/v2/*', (incoming) => (incoming.url.endsWith('/set_rules') ? [{}] : {}));
  const address = await upstream.listen({ port: 0, host: '127.0.0.1' });
  env.PERMIT_API_URL = address;
  env.PERMIT_PDP_URL = `${address}/main`;
  env.PERMIT_IDP_PDP_URL = `${address}/idp`;
  gateway = createGateway(env);
});

beforeEach(() => {
  calls.length = 0;
  failPath = '';
});

afterAll(async () => {
  await gateway?.close();
  await upstream.close();
});

it('serves health checks without contacting Permit', async () => {
  const response = await gateway.inject('/');
  expect(response.json()).toEqual({ status: 'ok' });
  expect(calls).toHaveLength(0);
});

it('never falls back to the evaluation credentials for resource search', () => {
  expect(() => createGateway({ ...env, PERMIT_IDP_API_KEY: '' })).toThrow('PERMIT_IDP_API_KEY');
  expect(() => createGateway({ ...env, PERMIT_IDP_PDP_URL: '' })).toThrow('PERMIT_IDP_PDP_URL');
});

it('passes the resource instance key and ABAC attributes to the evaluation PDP', async () => {
  const response = await gateway.inject({ method: 'POST', url: evaluation, payload: request });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ decision: true });
  expect(calls.at(-1)).toMatchObject({
    token: 'Bearer test-only-evaluation',
    path: '/main/allowed',
    body: {
      action: 'read',
      user: { key: 'alice', email: user.email, attributes: { email: user.email } },
      resource: { type: 'record', key: '123', attributes: { owner: 'alice' }, tenant: 'default' },
    },
  });
});

it('preserves the order of denials and grants in a batch', async () => {
  const payload = {
    subject: request.subject,
    action: request.action,
    evaluations: [{ resource: { type: 'todo' } }, { resource: request.resource }],
  };
  const response = await gateway.inject({ method: 'POST', url: `${evaluation}s`, payload });
  expect(response.json()).toEqual({ evaluations: [{ decision: false }, { decision: true }] });
  expect(calls.at(-1)?.body).toMatchObject([
    { action: 'read', resource: { type: 'todo', attributes: {} } },
    { action: 'read', resource: { type: 'record', key: '123' } },
  ]);
});

it('searches privately with the IdP key and returns exact permission matches', async () => {
  const log = vi.spyOn(console, 'log');
  try {
    const response = await gateway.inject({ method: 'POST', url: search, payload: request });
    expect(response.json()).toEqual({ results: [{ type: 'record', id: '123' }] });
    expect(calls.every(({ token }) => token === 'Bearer test-only-search')).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      path: '/idp/user-permissions',
      body: {
        user,
        tenants: ['default'],
        resource_types: ['record'],
        context: {
          enable_abac_user_permissions: true,
          project_id: 'project',
          environment_id: 'env',
        },
      },
    });
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it.each([
  [evaluation, {}],
  [evaluation, { ...request, subject: { id: 42 } }],
  [evaluation, { ...request, resource: { type: '' } }],
  [`${evaluation}s`, { ...request, evaluations: [] }],
  [`${evaluation}s`, { ...request, evaluations: [{}] }],
  [search, { ...request, action: {} }],
] as const)('rejects malformed %s input without contacting Permit', async (url, payload) => {
  const response = await gateway.inject({ method: 'POST', url, payload });
  expect(response.statusCode).toBe(400);
  expect(calls).toHaveLength(0);
});

it.each([
  [evaluation, '/main/allowed', 502, { error: 'Unable to evaluate access' }],
  [search, '/idp/user-permissions', 200, { results: [] }],
] as const)(
  'keeps failure details out of %s responses and logs',
  async (url, path, status, body) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      failPath = path;
      const response = await gateway.inject({ method: 'POST', url, payload: request });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual(body);
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain(env.PERMIT_IDP_API_KEY);
    } finally {
      log.mockRestore();
    }
  },
);

it('routes every interop fixture through the gateway', async () => {
  const fixtures: { decisions: { request: object }[] } = JSON.parse(
    readFileSync('test/decisions.json', 'utf8'),
  );
  expect(fixtures.decisions.length).toBeGreaterThan(0);
  for (const { request: payload } of fixtures.decisions) {
    const response = await gateway.inject({ method: 'POST', url: evaluation, payload });
    expect(response.statusCode).toBe(200);
  }
  expect(calls.filter(({ path }) => path === '/main/allowed')).toHaveLength(
    fixtures.decisions.length,
  );
});

it('searches for a user with no profile fields', async () => {
  const payload = { ...request, subject: { id: 'bob' } };
  const response = await gateway.inject({ method: 'POST', url: search, payload });
  expect(response.json()).toEqual({ results: [{ type: 'record', id: '123' }] });
  expect(calls.at(-1)?.body).toMatchObject({ user: { key: 'bob', attributes: {} } });
});

it('seeds all roles and users through the evaluation environment', async () => {
  await promisify(execFile)(process.execPath, ['setup.js'], { env });
  expect(calls.filter(({ path }) => path.endsWith('/set_rules'))).toHaveLength(4);
  expect(calls.filter(({ path }) => path.endsWith('/users'))).toHaveLength(5);
  expect(calls.filter(({ path }) => path.endsWith('/role_assignments'))).toHaveLength(6);
  expect(calls.every(({ token }) => token === 'Bearer test-only-evaluation')).toBe(true);
});

it('stops setup on first API failure without printing the response', async () => {
  failPath = '/v2/api-key/scope';
  const setup = promisify(execFile)(process.execPath, ['setup.js'], { env });
  await expect(setup).rejects.toMatchObject({
    stderr: expect.stringContaining('Failed to create resources'),
  });
  await expect(setup).rejects.toMatchObject({
    stderr: expect.not.stringContaining(env.PERMIT_IDP_API_KEY),
  });
  expect(calls).toHaveLength(1);
});
