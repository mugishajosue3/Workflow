const fs = require("node:fs");

const input = process.argv[2];
const files = input && fs.existsSync(input)
  ? fs.readFileSync(input, "utf8").split(/\r?\n/).filter(Boolean)
  : [];

const map = JSON.parse(fs.readFileSync(".github/test-selection-map.json", "utf8"));
const suites = ["unit", "integration", "e2e"];
const fullRun =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig(?:\.[^/]+)?\.json|jest\.config(?:\.[^/]+)?|playwright\.config(?:\.[^/]+)?)$|^\.github(?:\/|$)/;

const selected = Object.fromEntries(suites.map((suite) => [
  suite,
  !files.length ||
  files.some((file) => fullRun.test(file)) ||
  files.some((file) => (map[`${suite}Patterns`] || []).some((pattern) =>
    new RegExp(pattern).test(file)
  )),
]));

if (!Object.values(selected).some(Boolean)) {
  suites.forEach((suite) => selected[suite] = true);
}

const output = {
  ...selected,
  suites: JSON.stringify(suites.filter((suite) => selected[suite]))
};

for (const [key, value] of Object.entries(output)) {
  const line = `${key}=${value}`;
  console.log(line);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  }
}
