const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const mapperPath = path.join(
  repoRoot,
  '.github',
  'scripts',
  'map-changes-to-tests.js',
);

function runMapper(changedFiles) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-change-selection-'));

  try {
    const changedFilesPath = path.join(tempDir, 'changed-files.txt');
    const githubOutputPath = path.join(tempDir, 'github-output.txt');
    fs.writeFileSync(changedFilesPath, changedFiles.join('\n'));

    const stdout = execFileSync(
      process.execPath,
      [mapperPath, changedFilesPath],
      {
        cwd: repoRoot,
        env: { ...process.env, GITHUB_OUTPUT: githubOutputPath },
        encoding: 'utf8',
      },
    );
    const expectedOutput = stdout;

    assert.equal(fs.readFileSync(githubOutputPath, 'utf8'), expectedOutput);

    const lines = stdout.trim().split(/\r?\n/);
    const selections = Object.fromEntries(
      lines
        .filter((line) => !line.startsWith('suites='))
        .map((line) => {
          const [suite, selected] = line.split('=');
          return [suite, selected === 'true'];
        }),
    );
    selections.suites = JSON.parse(
      lines.find((line) => line.startsWith('suites=')).slice('suites='.length),
    );
    return selections;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test('selects suites from newline-separated changed paths', () => {
  assert.deepEqual(
    runMapper(['tests/unit/auth-controller.test.js', 'tests/e2e/auth.spec.ts']),
    { unit: true, integration: false, e2e: true, suites: ['unit', 'e2e'] },
  );
});

test('runs every suite for package and workflow changes', () => {
  const fullRunFiles = [
    'frontendnext/package.json',
    'package-lock.json',
    'frontendnext/tsconfig.json',
    'jest.config',
    'jest.config.cjs',
    'playwright.config',
    'frontendnext/playwright.config.ts',
    '.github/workflows/ci-candidate-b.yml',
  ];

  for (const file of fullRunFiles) {
    assert.deepEqual(runMapper([file]), {
      unit: true,
      integration: true,
      e2e: true,
      suites: ['unit', 'integration', 'e2e'],
    });
  }
});

test('runs every suite when a change has no mapped test path', () => {
  assert.deepEqual(runMapper(['README.md']), {
    unit: true,
    integration: true,
    e2e: true,
    suites: ['unit', 'integration', 'e2e'],
  });
});
