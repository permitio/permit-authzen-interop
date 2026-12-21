import fastify, { type FastifyError } from 'fastify';
import { type IResource, type IUser, Permit } from 'permitio';

interface Resource {
  type: string;
  id?: string;
  properties?: Record<string, unknown>;
}

interface Evaluation {
  subject: { id: string };
  action: { name: string };
  resource: Resource;
}

interface Batch extends Omit<Evaluation, 'resource'> {
  evaluations: { resource: Resource }[];
}

const identifier = { type: 'string', minLength: 1 };
const subjectSchema = { type: 'object', required: ['id'], properties: { id: identifier } };
const actionSchema = { type: 'object', required: ['name'], properties: { name: identifier } };
const resourceSchema = {
  type: 'object',
  required: ['type'],
  properties: { type: identifier, id: identifier, properties: { type: 'object' } },
};
const single = {
  body: {
    type: 'object',
    required: ['subject', 'action', 'resource'],
    properties: { subject: subjectSchema, action: actionSchema, resource: resourceSchema },
  },
};
const batch = {
  body: {
    type: 'object',
    required: ['subject', 'action', 'evaluations'],
    properties: {
      subject: subjectSchema,
      action: actionSchema,
      evaluations: {
        type: 'array',
        minItems: 1,
        items: { type: 'object', required: ['resource'], properties: { resource: resourceSchema } },
      },
    },
  },
};

function toResource({ type, id, properties }: Resource): IResource {
  return { type, ...(id && { key: id }), attributes: properties ?? {}, tenant: 'default' };
}

async function getUser(permit: Permit, id: string): Promise<IUser> {
  const { key, email } = await permit.api.users.get(id);
  return { key, ...(email && { email, attributes: { email } }) };
}

async function searchResources(idp: Permit, { subject, action, resource }: Evaluation) {
  const { key, email, attributes } = await idp.api.users.get(subject.id);
  const { projId, envId } = idp.config.apiContext.environmentContext;
  const permissions = await idp.getUserPermissions(
    { key, ...(email && { email }), attributes: attributes ?? {} },
    ['default'],
    undefined,
    [resource.type],
    {
      context: {
        enable_abac_user_permissions: true,
        project_id: projId,
        environment_id: envId,
      },
    },
  );
  const permission = `${resource.type}:${action.name}`;
  return Object.entries(permissions)
    .filter(([, entry]) => entry.permissions.includes(permission))
    .map(([id]) => ({ type: resource.type, id }));
}

/**
 * Creates the AuthZEN HTTP gateway without opening a socket.
 *
 * Args:
 *   env: Deployment configuration with separate evaluation and IdP credentials.
 *
 * Returns:
 *   A Fastify server ready to listen or receive injected requests.
 */
export function createGateway(env: NodeJS.ProcessEnv) {
  function required(name: string) {
    const value = env[name];
    if (!value) {
      throw new Error(`Set ${name} before starting the gateway`);
    }
    return value;
  }

  const options = {
    apiUrl: env['PERMIT_API_URL'],
    apiTimeout: 10_000,
    timeout: 10_000,
    log: { level: 'silent' },
  };
  const permit = new Permit({
    ...options,
    pdp: required('PERMIT_PDP_URL'),
    token: required('PERMIT_API_KEY'),
  });
  const idp = new Permit({
    ...options,
    pdp: required('PERMIT_IDP_PDP_URL'),
    token: required('PERMIT_IDP_API_KEY'),
  });

  const app = fastify({ ajv: { customOptions: { coerceTypes: false } } });
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'Invalid AuthZEN request' });
    }
    console.error('Unable to evaluate access. Check Permit API and PDP connectivity.');
    return reply.code(502).send({ error: 'Unable to evaluate access' });
  });

  app.get('/', () => ({ status: 'ok' }));
  app.post<{ Body: Evaluation }>('/access/v1/evaluation', { schema: single }, async ({ body }) => {
    const user = await getUser(permit, body.subject.id);
    const decision = await permit.check(user, body.action.name, toResource(body.resource));
    return { decision };
  });
  app.post<{ Body: Batch }>('/access/v1/evaluations', { schema: batch }, async ({ body }) => {
    const user = await getUser(permit, body.subject.id);
    const decisions = await permit.bulkCheck(
      body.evaluations.map((entry) => ({
        user,
        action: body.action.name,
        resource: toResource(entry.resource),
      })),
    );
    return { evaluations: decisions.map((decision) => ({ decision })) };
  });
  app.post<{ Body: Evaluation }>(
    '/access/v1/search/resource',
    { schema: single },
    async ({ body }) => {
      try {
        return { results: await searchResources(idp, body) };
      } catch {
        console.error('Unable to search resources. Check IdP API and PDP connectivity.');
        return { results: [] };
      }
    },
  );
  return app;
}
