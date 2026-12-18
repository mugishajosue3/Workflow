const test = require('node:test');
const assert = require('node:assert/strict');
const { ZodError } = require('zod');

const { httpError } = require('../../backend/src/utils/httpError');
const { asyncHandler } = require('../../backend/src/utils/asyncHandler');
const { stripHtml, sanitizeClientErrorMessage } = require('../../backend/src/utils/runtimeEnv');
const { getClientIp } = require('../../backend/src/utils/clientIp');
const { normalizeAuthEmail } = require('../../backend/src/utils/normalizeAuthEmail');
const { normalizeKey, pickPagination, buildSearchMatch } = require('../../backend/src/utils/versioning');
const {
  normalizeGotoWaitUntil,
  normalizeTimeoutInputMs,
  resolveStepTimeoutMs,
} = require('../../backend/src/utils/automationTimeouts');
const { errorMiddleware } = require('../../backend/src/middlewares/errorMiddleware');
const { authorize, authenticateAutomationIngest } = require('../../backend/src/middlewares/authMiddleware');
const { decryptText } = require('../../backend/src/utils/jiraVault');
const { normalizeActor, pickEntityAuditFields } = require('../../backend/src/utils/auditFromRequest');

function createMockRes() {
  return {
    headersSent: false,
    statusCode: 200,
    headers: {},
    body: null,
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('httpError attaches statusCode and merges object details only', () => {
  const withDetails = httpError(422, 'Unprocessable', { code: 'BAD_INPUT', conflict: true });
  assert.equal(withDetails.statusCode, 422);
  assert.equal(withDetails.message, 'Unprocessable');
  assert.equal(withDetails.code, 'BAD_INPUT');
  assert.equal(withDetails.conflict, true);

  const withoutDetails = httpError(404, 'Not found', 'ignored-string');
  assert.equal(withoutDetails.statusCode, 404);
  assert.equal(withoutDetails[0], undefined);
});

test('asyncHandler forwards rejected promises to next', async () => {
  const expected = new Error('boom');
  const wrapped = asyncHandler(async () => {
    throw expected;
  });

  let captured = null;
  await new Promise((resolve) => {
    wrapped({}, {}, (err) => {
      captured = err;
      resolve();
    });
  });

  assert.equal(captured, expected);
});

test('asyncHandler resolves cleanly without calling next on success', async () => {
  let ran = false;
  let nextCalls = 0;
  const wrapped = asyncHandler(async () => {
    ran = true;
  });

  wrapped({}, {}, () => {
    nextCalls += 1;
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(ran, true);
  assert.equal(nextCalls, 0);
});

test('stripHtml removes scripts, styles, tags, and extra whitespace', () => {
  const cleaned = stripHtml(
    '<div>Hello <script>alert(1)</script><style>.x{color:red}</style>  <b>World</b>!</div>',
  );
  assert.equal(cleaned, 'Hello World !');
  assert.equal(stripHtml(null), '');
});

test('sanitizeClientErrorMessage hides markup and long messages in production', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(
      sanitizeClientErrorMessage('<div>raw markup</div>', { statusCode: 400 }),
      'Request failed',
    );
    assert.equal(
      sanitizeClientErrorMessage('x'.repeat(241), { statusCode: 500 }),
      'Internal Server Error',
    );
    assert.equal(
      sanitizeClientErrorMessage('Invalid project code', { statusCode: 400 }),
      'Invalid project code',
    );
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
});

test('sanitizeClientErrorMessage chooses status-specific fallbacks', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(sanitizeClientErrorMessage('', { statusCode: 502 }), 'Upstream service error');
    assert.equal(sanitizeClientErrorMessage('', { statusCode: 500 }), 'Internal Server Error');
    assert.equal(sanitizeClientErrorMessage('', { statusCode: 404 }), 'Request failed');
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
});

test('getClientIp falls back through req.ip, socket.remoteAddress, and unknown', () => {
  assert.equal(getClientIp({ headers: {}, ip: '10.1.2.3' }), '10.1.2.3');
  assert.equal(
    getClientIp({ headers: { 'x-forwarded-for': '  ' }, socket: { remoteAddress: '192.168.1.5' } }),
    '192.168.1.5',
  );
  assert.equal(getClientIp({ headers: {} }), 'unknown');
});

test('normalizeAuthEmail handles null, undefined, and whitespace-only values', () => {
  assert.equal(normalizeAuthEmail(null), '');
  assert.equal(normalizeAuthEmail(undefined), '');
  assert.equal(normalizeAuthEmail('   '), '');
});

test('versioning normalizeKey converts whitespace and symbols into uppercase hyphenated keys', () => {
  assert.equal(normalizeKey('  smoke test / login_v1! '), 'SMOKE-TEST-LOGIN_V1');
  assert.equal(normalizeKey('---'), '');
});

test('versioning pickPagination enforces page >= 1 and caps limit at 100', () => {
  assert.deepEqual(pickPagination({ page: '0', limit: '250' }), {
    page: 1,
    limit: 100,
    skip: 0,
  });
  assert.deepEqual(pickPagination({ page: '3', limit: '25' }), {
    page: 3,
    limit: 25,
    skip: 50,
  });
  assert.deepEqual(pickPagination({ page: '2' }), {
    page: 2,
    limit: null,
    skip: 0,
  });
});

test('versioning buildSearchMatch escapes regex characters into anchored prefix queries', () => {
  assert.deepEqual(buildSearchMatch('   ', ['name']), {});
  const query = buildSearchMatch('tc.01+login', ['caseKey', 'title']);
  assert.deepEqual(query, {
    $or: [
      { caseKey: { $regex: '^tc\\.01\\+login', $options: 'i' } },
      { title: { $regex: '^tc\\.01\\+login', $options: 'i' } },
    ],
  });
});

test('automationTimeouts normalizeGotoWaitUntil accepts domcontentloaded and defaults to load', () => {
  assert.equal(normalizeGotoWaitUntil('DOMContentLoaded'), 'domcontentloaded');
  assert.equal(normalizeGotoWaitUntil('networkidle'), 'load');
  assert.equal(normalizeGotoWaitUntil(undefined), 'load');
});

test('automationTimeouts normalizeTimeoutInputMs converts seconds under 1000 to milliseconds', () => {
  assert.equal(normalizeTimeoutInputMs(15), 15000);
  assert.equal(normalizeTimeoutInputMs(2500), 2500);
  assert.equal(normalizeTimeoutInputMs(0), null);
  assert.equal(normalizeTimeoutInputMs(-5), null);
  assert.equal(normalizeTimeoutInputMs(''), null);
});

test('automationTimeouts resolveStepTimeoutMs uses step -> case -> default precedence', () => {
  assert.equal(resolveStepTimeoutMs(5, 20000), 5000);
  assert.equal(resolveStepTimeoutMs(null, 12000), 12000);
  assert.equal(resolveStepTimeoutMs(undefined, undefined), 30000);
});

test('errorMiddleware maps Mongo E11000 duplicate key variants to 409 messages', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const runDupRes = createMockRes();
    errorMiddleware(
      { code: 11000, keyPattern: { name: 1 }, keyValue: { testPlanEntityId: 'p1', name: 'Run 1' } },
      {},
      runDupRes,
      () => {},
    );
    assert.equal(runDupRes.statusCode, 409);
    assert.equal(runDupRes.body.message, 'Run name already exists in this plan');

    const codeDupRes = createMockRes();
    errorMiddleware(
      { code: 11000, keyPattern: { code: 1 }, keyValue: { code: 'TCM' } },
      {},
      codeDupRes,
      () => {},
    );
    assert.equal(codeDupRes.statusCode, 409);
    assert.equal(codeDupRes.body.message, 'Project code already exists');
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
});

test('errorMiddleware maps Mongoose ValidationError and Multer LIMIT_FILE_SIZE to 400', () => {
  const valRes = createMockRes();
  errorMiddleware(
    { name: 'ValidationError', errors: { title: { message: 'Title required' } } },
    {},
    valRes,
    () => {},
  );
  assert.equal(valRes.statusCode, 400);
  assert.match(valRes.body.message, /Title required/);

  const multerRes = createMockRes();
  errorMiddleware({ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }, {}, multerRes, () => {});
  assert.equal(multerRes.statusCode, 400);
  assert.equal(multerRes.body.message, 'File size exceeds 50MB limit');
});

test('errorMiddleware formats ZodError details and sets Retry-After on 429', () => {
  const zodErr = new ZodError([
    { code: 'custom', path: ['body', 'name'], message: 'Name is required' },
  ]);
  const zodRes = createMockRes();
  errorMiddleware(zodErr, {}, zodRes, () => {});
  assert.equal(zodRes.statusCode, 400);
  assert.equal(zodRes.body.message, 'Validation failed');
  assert.deepEqual(zodRes.body.details, [
    { path: 'body.name', message: 'Name is required', code: 'custom' },
  ]);

  const rateRes = createMockRes();
  const rateErr = httpError(429, 'Too many requests', { retryAfterSeconds: 45 });
  errorMiddleware(rateErr, {}, rateRes, () => {});
  assert.equal(rateRes.statusCode, 429);
  assert.equal(rateRes.headers['Retry-After'], '45');
});

test('errorMiddleware delegates to next when headers are already sent', () => {
  const res = createMockRes();
  res.headersSent = true;
  const err = new Error('late failure');
  let forwarded = null;

  errorMiddleware(err, {}, res, (nextErr) => {
    forwarded = nextErr;
  });

  assert.equal(forwarded, err);
  assert.equal(res.body, null);
});

test('authorize enforces authentication and role membership', () => {
  const adminOnly = authorize('admin');

  let unauthErr = null;
  adminOnly({}, {}, (err) => {
    unauthErr = err;
  });
  assert.equal(unauthErr.statusCode, 401);

  let forbiddenErr = null;
  adminOnly({ user: { role: 'employee' } }, {}, (err) => {
    forbiddenErr = err;
  });
  assert.equal(forbiddenErr.statusCode, 403);

  let allowedErr = 'not-called';
  adminOnly({ user: { role: 'admin' } }, {}, (err) => {
    allowedErr = err;
  });
  assert.equal(allowedErr, undefined);
});

test('authenticateAutomationIngest handles valid secret, missing config, and invalid secret', async () => {
  const prevSecret = process.env.AUTOMATION_SECRET;
  try {
    delete process.env.AUTOMATION_SECRET;
    await new Promise((resolve) => {
      authenticateAutomationIngest({ headers: {}, cookies: {} }, {}, (err) => {
        assert.equal(err.statusCode, 503);
        resolve();
      });
    });

    process.env.AUTOMATION_SECRET = 'ci-ingest-secret';
    const okReq = { headers: { 'x-automation-secret': 'ci-ingest-secret' }, cookies: {} };
    await new Promise((resolve) => {
      authenticateAutomationIngest(okReq, {}, (err) => {
        assert.equal(err, undefined);
        resolve();
      });
    });
    assert.deepEqual(okReq.automationIngest, { source: 'secret' });

    await new Promise((resolve) => {
      authenticateAutomationIngest(
        { headers: { 'x-automation-secret': 'wrong-secret' }, cookies: {} },
        {},
        (err) => {
          assert.equal(err.statusCode, 401);
          resolve();
        },
      );
    });
  } finally {
    if (prevSecret === undefined) delete process.env.AUTOMATION_SECRET;
    else process.env.AUTOMATION_SECRET = prevSecret;
  }
});

test('jiraVault decryptText handles empty values and passes through legacy plaintext', () => {
  assert.equal(decryptText(''), '');
  assert.equal(decryptText(null), '');
  assert.equal(decryptText('legacy-plain-password'), 'legacy-plain-password');
});

test('auditFromRequest helpers normalize actor fields and pick entity audit metadata', () => {
  assert.deepEqual(normalizeActor(null), {
    userId: '',
    userName: '',
    userEmail: '',
    userRole: '',
  });
  assert.deepEqual(
    normalizeActor({ _id: 'u1', name: ' QA Admin ', email: 'QA@Example.COM ', role: 'admin' }),
    {
      userId: 'u1',
      userName: 'QA Admin',
      userEmail: 'qa@example.com',
      userRole: 'admin',
    },
  );
  assert.deepEqual(
    pickEntityAuditFields({
      _id: 'ver1',
      entityId: 'ent1',
      caseKey: 'TC-101',
      project: { entityId: 'proj1', _id: 'projVer1' },
    }),
    {
      resourceId: 'ent1',
      resourceLabel: 'TC-101',
      projectId: 'proj1',
    },
  );
});
