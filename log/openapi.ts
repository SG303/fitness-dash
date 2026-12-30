/**
 * Single source of truth for all public HTTP routes, their access levels
 * (`open`, `read`, `session`) and the generated OpenAPI 3.1.0 specification.
 *
 * Every public route handled by log/server.ts MUST be declared here; anything
 * not declared here is closed to API keys and returns 404. Internal routes
 * (`/api/internal/*`, blocked externally by Caddy) are intentionally omitted.
 */

export type AccessLevel = 'open' | 'read' | 'session';
export type HttpMethod = 'GET' | 'POST' | 'DELETE';

export interface RouteDef {
  id: string;
  method: HttpMethod;
  /** OpenAPI path template (e.g. '/api/v1/auth/keys/{id}'). */
  path: string;
  access: AccessLevel;
  /** True when the route remains readable/usable without login while AUTH_REQUIRED=false. */
  optionalWhenAuthDisabled?: boolean;
  tag: string;
  summary: string;
  description?: string;
  parameters?: Record<string, unknown>[];
  requestBody?: Record<string, unknown>;
  responses: Record<string, Record<string, unknown>>;
}

const jsonResponse = (description: string, schema: Record<string, unknown>) => ({
  description,
  content: { 'application/json': { schema } },
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

export const SCHEMAS: Record<string, Record<string, unknown>> = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: { type: 'string' },
      code: { type: 'string' },
    },
  },
  HealthOk: {
    type: 'object',
    required: ['status', 'version'],
    properties: {
      status: { type: 'string', enum: ['ok'] },
      version: { type: 'string' },
    },
    additionalProperties: false,
  },
  SessionInfo: {
    type: 'object',
    required: ['authenticated', 'authRequired', 'setupRequired', 'username'],
    properties: {
      authenticated: { type: 'boolean' },
      authRequired: { type: 'boolean' },
      setupRequired: { type: 'boolean' },
      username: { type: ['string', 'null'] },
    },
    additionalProperties: false,
  },
  AuthSuccess: {
    type: 'object',
    required: ['authenticated', 'username'],
    properties: {
      authenticated: { type: 'boolean' },
      username: { type: 'string' },
    },
    additionalProperties: false,
  },
  OkResponse: {
    type: 'object',
    required: ['ok'],
    properties: {
      ok: { type: 'boolean' },
    },
  },
  RevokeSessionsResponse: {
    type: 'object',
    required: ['ok', 'revoked'],
    properties: {
      ok: { type: 'boolean' },
      revoked: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  ApiKeyInfo: {
    type: 'object',
    required: ['id', 'name', 'createdAt', 'lastUsedAt'],
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      createdAt: { type: 'string' },
      lastUsedAt: { type: ['string', 'null'] },
    },
    additionalProperties: false,
  },
  ApiKeyList: {
    type: 'object',
    required: ['keys'],
    properties: {
      keys: { type: 'array', items: ref('ApiKeyInfo') },
    },
    additionalProperties: false,
  },
  ApiKeyCreated: {
    type: 'object',
    required: ['id', 'name', 'key', 'createdAt'],
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      key: { type: 'string', description: 'Shown once on creation (prefix fdash_).' },
      createdAt: { type: 'string' },
    },
    additionalProperties: false,
  },
  BackupStatus: {
    type: 'object',
    required: ['lastBackupAt', 'ok', 'error', 'count', 'keep'],
    properties: {
      lastBackupAt: { type: ['string', 'null'] },
      ok: { type: 'boolean' },
      error: { type: ['string', 'null'] },
      count: { type: 'integer', minimum: 0 },
      keep: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
  },
  TrainingFile: {
    type: 'object',
    required: ['schema_version', 'performance_entries'],
    properties: {
      schema_version: { type: 'integer', const: 1 },
      updated_at: { type: 'string' },
      timezone: { type: 'string' },
      revision: { type: 'integer' },
      sessions: { type: 'object' },
      performance_entries: { type: 'array', items: { type: 'object' } },
      exercise_comments: { type: 'object' },
      plans: { type: 'object' },
    },
  },
  WeightFile: {
    type: 'object',
    required: ['schema_version', 'measurements'],
    properties: {
      schema_version: { type: 'integer', const: 1 },
      updated_at: { type: 'string' },
      timezone: { type: 'string' },
      measurements: { type: 'array', items: { type: 'object' } },
    },
  },
  Summary: {
    type: 'object',
    required: [
      'today',
      'timezone',
      'updatedAt',
      'weekStreak',
      'monthWorkouts',
      'weekVolumeKg',
      'averageDurationMin',
      'lastWorkout',
      'nextPlan',
      'weight',
    ],
    properties: {
      today: { type: 'string' },
      timezone: { type: 'string' },
      updatedAt: { type: 'string' },
      weekStreak: { type: 'integer', minimum: 0 },
      monthWorkouts: { type: 'integer', minimum: 0 },
      weekVolumeKg: { type: 'number', minimum: 0 },
      averageDurationMin: { type: ['integer', 'null'] },
      lastWorkout: {
        type: ['object', 'null'],
        required: ['id', 'date', 'plan', 'daysAgo', 'volumeKg', 'durationMin', 'exerciseCount'],
        properties: {
          id: { type: 'string' },
          date: { type: 'string' },
          plan: { type: ['string', 'null'] },
          daysAgo: { type: 'integer' },
          volumeKg: { type: 'number' },
          durationMin: { type: ['integer', 'null'] },
          exerciseCount: { type: 'integer', minimum: 0 },
        },
        additionalProperties: false,
      },
      nextPlan: {
        type: ['object', 'null'],
        required: ['plan', 'exerciseCount', 'notesCount'],
        properties: {
          plan: { type: 'string' },
          exerciseCount: { type: 'integer', minimum: 0 },
          notesCount: { type: 'integer', minimum: 0 },
        },
        additionalProperties: false,
      },
      weight: {
        type: ['object', 'null'],
        required: ['updatedAt', 'latestDate', 'latestKg', 'trendKg', 'change4wKg'],
        properties: {
          updatedAt: { type: 'string' },
          latestDate: { type: 'string' },
          latestKg: { type: 'number' },
          trendKg: { type: 'number' },
          change4wKg: { type: ['number', 'null'] },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
  RecordsResponse: {
    type: 'object',
    required: ['results', 'revision', 'file'],
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', enum: ['accepted', 'duplicate', 'rejected'] },
            reason: { type: 'string' },
          },
        },
      },
      revision: { type: 'integer' },
      file: ref('TrainingFile'),
    },
    additionalProperties: false,
  },
};

export const PUBLIC_ROUTES: readonly RouteDef[] = [
  {
    id: 'health',
    method: 'GET',
    path: '/api/health',
    access: 'open',
    tag: 'system',
    summary: 'Service liveness and storage health check',
    responses: {
      '200': jsonResponse('Service is healthy', ref('HealthOk')),
      '503': jsonResponse('Data file or auth database unavailable', ref('Error')),
    },
  },
  {
    id: 'authSession',
    method: 'GET',
    path: '/api/v1/auth/session',
    access: 'open',
    tag: 'auth',
    summary: 'Current browser session and auth configuration state',
    responses: {
      '200': jsonResponse('Session state', ref('SessionInfo')),
    },
  },
  {
    id: 'authSetup',
    method: 'POST',
    path: '/api/v1/auth/setup',
    access: 'open',
    tag: 'auth',
    summary: 'Create the initial account using the one-time server setup code',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['code', 'username', 'password'],
            properties: {
              code: { type: 'string' },
              username: { type: 'string' },
              password: { type: 'string', minLength: 10 },
            },
          },
        },
      },
    },
    responses: {
      '201': jsonResponse('Account created and session issued', ref('AuthSuccess')),
      '400': jsonResponse('Invalid input', ref('Error')),
      '403': jsonResponse('Invalid setup code or origin', ref('Error')),
      '409': jsonResponse('Account already exists', ref('Error')),
      '429': jsonResponse('Rate limited', ref('Error')),
    },
  },
  {
    id: 'authLogin',
    method: 'POST',
    path: '/api/v1/auth/login',
    access: 'open',
    tag: 'auth',
    summary: 'Sign in with username and password',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['username', 'password'],
            properties: {
              username: { type: 'string' },
              password: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      '200': jsonResponse('Signed in and session cookie issued', ref('AuthSuccess')),
      '401': jsonResponse('Invalid credentials', ref('Error')),
      '403': jsonResponse('Origin not allowed', ref('Error')),
      '429': jsonResponse('Rate limited', ref('Error')),
    },
  },
  {
    id: 'authLogout',
    method: 'POST',
    path: '/api/v1/auth/logout',
    access: 'session',
    tag: 'auth',
    summary: 'Sign out the current browser session',
    responses: {
      '200': jsonResponse('Session terminated', ref('OkResponse')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('API keys cannot access account endpoints or origin refused', ref('Error')),
    },
  },
  {
    id: 'authPassword',
    method: 'POST',
    path: '/api/v1/auth/password',
    access: 'session',
    tag: 'auth',
    summary: 'Change password and revoke all other sessions',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['currentPassword', 'newPassword'],
            properties: {
              currentPassword: { type: 'string' },
              newPassword: { type: 'string', minLength: 10 },
            },
          },
        },
      },
    },
    responses: {
      '200': jsonResponse('Password updated', ref('OkResponse')),
      '400': jsonResponse('Invalid new password', ref('Error')),
      '401': jsonResponse('Unauthorized or current password incorrect', ref('Error')),
      '403': jsonResponse('Forbidden', ref('Error')),
      '409': jsonResponse('Password changed concurrently', ref('Error')),
    },
  },
  {
    id: 'authRevokeOthers',
    method: 'DELETE',
    path: '/api/v1/auth/sessions/others',
    access: 'session',
    tag: 'auth',
    summary: 'Sign out all other active sessions',
    responses: {
      '200': jsonResponse('Other sessions revoked', ref('RevokeSessionsResponse')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('Forbidden', ref('Error')),
    },
  },
  {
    id: 'authKeysList',
    method: 'GET',
    path: '/api/v1/auth/keys',
    access: 'session',
    tag: 'auth',
    summary: 'List read-only API keys for the signed-in account',
    responses: {
      '200': jsonResponse('API key metadata list', ref('ApiKeyList')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('API keys cannot manage keys', ref('Error')),
    },
  },
  {
    id: 'authKeysCreate',
    method: 'POST',
    path: '/api/v1/auth/keys',
    access: 'session',
    tag: 'auth',
    summary: 'Create a new read-only API key (shown once)',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
            },
          },
        },
      },
    },
    responses: {
      '201': jsonResponse('Created API key (plaintext shown once)', ref('ApiKeyCreated')),
      '400': jsonResponse('Invalid key name', ref('Error')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('Forbidden', ref('Error')),
      '409': jsonResponse('API key limit reached (max 30)', ref('Error')),
    },
  },
  {
    id: 'authKeysDelete',
    method: 'DELETE',
    path: '/api/v1/auth/keys/{id}',
    access: 'session',
    tag: 'auth',
    summary: 'Revoke a read-only API key immediately',
    parameters: [
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'integer', minimum: 1 },
      },
    ],
    responses: {
      '200': jsonResponse('API key revoked', ref('OkResponse')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('Forbidden', ref('Error')),
      '404': jsonResponse('Key not found', ref('Error')),
    },
  },
  {
    id: 'backupStatus',
    method: 'GET',
    path: '/api/v1/backup/status',
    access: 'session',
    optionalWhenAuthDisabled: true,
    tag: 'system',
    summary: 'Status of the daily verified backups',
    responses: {
      '200': jsonResponse('Backup status', ref('BackupStatus')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('API keys cannot read backup status', ref('Error')),
    },
  },
  {
    id: 'trainingV1',
    method: 'GET',
    path: '/api/v1/training',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'data',
    summary: 'Full training history JSON (trainingsdaten.json)',
    responses: {
      '200': jsonResponse('Full training history', ref('TrainingFile')),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
      '404': jsonResponse('Training file missing', ref('Error')),
    },
  },
  {
    id: 'trainingLegacy',
    method: 'GET',
    path: '/data/trainingsdaten.json',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'data',
    summary: 'Alias for /api/v1/training (full trainingsdaten.json)',
    responses: {
      '200': jsonResponse('Full training history', ref('TrainingFile')),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
      '404': jsonResponse('Training file missing', ref('Error')),
    },
  },
  {
    id: 'weightV1',
    method: 'GET',
    path: '/api/v1/weight',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'data',
    summary: 'Optional body weight history JSON (gewichtsdaten.json)',
    responses: {
      '200': jsonResponse('Weight history', ref('WeightFile')),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
      '404': jsonResponse('Weight data not configured or missing', ref('Error')),
    },
  },
  {
    id: 'weightLegacy',
    method: 'GET',
    path: '/data/gewichtsdaten.json',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'data',
    summary: 'Alias for /api/v1/weight (optional gewichtsdaten.json)',
    responses: {
      '200': jsonResponse('Weight history', ref('WeightFile')),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
      '404': jsonResponse('Weight data not configured or missing', ref('Error')),
    },
  },
  {
    id: 'summaryV1',
    method: 'GET',
    path: '/api/v1/summary',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'data',
    summary: 'Compact summary of recent training, streak, next plan and weight trend',
    responses: {
      '200': jsonResponse('Training and weight summary', ref('Summary')),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
      '503': jsonResponse('Training data invalid or unavailable', ref('Error')),
    },
  },
  {
    id: 'openapiV1',
    method: 'GET',
    path: '/api/v1/openapi.json',
    access: 'read',
    optionalWhenAuthDisabled: true,
    tag: 'system',
    summary: 'OpenAPI 3.1.0 specification generated from the route registry',
    responses: {
      '200': jsonResponse('OpenAPI 3.1.0 document', { type: 'object' }),
      '401': jsonResponse('Authentication required or invalid API key', ref('Error')),
    },
  },
  {
    id: 'recordsV1',
    method: 'POST',
    path: '/api/v1/records',
    access: 'session',
    optionalWhenAuthDisabled: true,
    tag: 'logging',
    summary: 'Append workout sessions, entries, comments or plan changes',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['base_revision', 'records'],
            properties: {
              base_revision: { type: 'integer', minimum: 0 },
              recovery: { type: 'boolean' },
              records: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
    },
    responses: {
      '200': jsonResponse('Batch processed', ref('RecordsResponse')),
      '400': jsonResponse('Invalid batch', ref('Error')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('Read-only API keys cannot write or origin refused', ref('Error')),
      '409': jsonResponse('Server was restored to an older revision', ref('Error')),
    },
  },
  {
    id: 'recordsLegacy',
    method: 'POST',
    path: '/api/records',
    access: 'session',
    optionalWhenAuthDisabled: true,
    tag: 'logging',
    summary: 'Alias for /api/v1/records',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['base_revision', 'records'],
            properties: {
              base_revision: { type: 'integer', minimum: 0 },
              recovery: { type: 'boolean' },
              records: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
    },
    responses: {
      '200': jsonResponse('Batch processed', ref('RecordsResponse')),
      '400': jsonResponse('Invalid batch', ref('Error')),
      '401': jsonResponse('Authentication required', ref('Error')),
      '403': jsonResponse('Read-only API keys cannot write or origin refused', ref('Error')),
      '409': jsonResponse('Server was restored to an older revision', ref('Error')),
    },
  },
];

export type RouteMatch =
  | { status: 'matched'; route: RouteDef; params: Record<string, string> }
  | { status: 'method_not_allowed' }
  | { status: 'not_found' };

function matchPath(template: string, pathname: string): Record<string, string> | null {
  if (!template.includes('{')) {
    return template === pathname ? {} : null;
  }
  const tParts = template.split('/');
  const pParts = pathname.split('/');
  if (tParts.length !== pParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < tParts.length; i += 1) {
    const t = tParts[i];
    const p = pParts[i];
    if (t.startsWith('{') && t.endsWith('}')) {
      if (!p) return null;
      params[t.slice(1, -1)] = p;
    } else if (t !== p) {
      return null;
    }
  }
  return params;
}

/** Resolves a public HTTP method + pathname against PUBLIC_ROUTES. */
export function matchPublicRoute(method: string | undefined, pathname: string): RouteMatch {
  let pathMatched = false;
  for (const route of PUBLIC_ROUTES) {
    const params = matchPath(route.path, pathname);
    if (!params) continue;
    pathMatched = true;
    if (route.method === method) {
      return { status: 'matched', route, params };
    }
  }
  return pathMatched ? { status: 'method_not_allowed' } : { status: 'not_found' };
}

function securityFor(access: AccessLevel): Record<string, string[]>[] {
  if (access === 'open') return [];
  if (access === 'read') return [{ sessionCookie: [] }, { bearerAuth: [] }];
  return [{ sessionCookie: [] }];
}

/** Builds the OpenAPI 3.1.0 document directly from PUBLIC_ROUTES. */
export function buildOpenApiDocument(version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of PUBLIC_ROUTES) {
    paths[route.path] ??= {};
    const op: Record<string, unknown> = {
      operationId: route.id,
      tags: [route.tag],
      summary: route.summary,
      'x-access-level': route.access,
      security: securityFor(route.access),
      responses: route.responses,
    };
    if (route.description) op.description = route.description;
    if (route.parameters) op.parameters = route.parameters;
    if (route.requestBody) op.requestBody = route.requestBody;
    paths[route.path][route.method.toLowerCase()] = op;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Fitness-Dash API',
      version,
      description: 'Personal gym log API. Read-only API keys (fdash_...) can read training data, weight data, summary and this specification.',
    },
    paths,
    components: {
      securitySchemes: {
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'fitness_dash_session',
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Read-only API key (prefix fdash_), sent via Authorization: Bearer <key>.',
        },
      },
      schemas: SCHEMAS,
    },
  };
}
