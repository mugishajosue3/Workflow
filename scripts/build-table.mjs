import fs from 'node:fs';
import path from 'node:path';

const inputFile = process.argv[2] || 'docs/baseline-raw.tsv';
const outputFile = process.argv[3] || 'docs/ci-measurements.md';

function median(values) {
  const nums = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  const rawMed =
    nums.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return Math.round(rawMed * 10) / 10;
}

function parseTsv(raw) {
  const blocks = raw
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n(?=run=)/)
    .filter(Boolean);

  return blocks.map((block, index) => {
    const lines = block.trim().split('\n');
    const header = lines[0];

    const totalMatch = header.match(/\btotal_s=(\d+)/);
    const conclusionMatch = header.match(/\bconclusion=([^\s]*)/);

    const steps = {};
    const stepDurations = [];
    for (const line of lines.slice(1)) {
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      const [, stepName, , durRaw] = parts;
      const dur = Number(durRaw.trim());
      if (!Number.isNaN(dur)) {
        steps[stepName.trim()] = dur;
        stepDurations.push([stepName.trim(), dur]);
      }
    }

    const e2eSummary = block.match(/\be2e_s=(\d+)/);
    const buildSummary = block.match(/\bbuild_s=(\d+)/);
    const ramMatch = block.match(/\bpeak_ram_mb=([\d.]+)/);
    const diskMatch = block.match(/\bpeak_disk_delta_mb=([\d.]+)/);

    const stepDuration = (pattern) =>
      Object.entries(steps).find(([name]) => pattern.test(name))?.[1] ?? null;

    const install = stepDuration(/^(?:Install dependencies|Run npm ci\b)/i);
    const lint = stepDuration(/^(?:Lint|Run npm run lint:ci\b)/i);
    const typecheck = stepDuration(
      /^(?:Type check|Run npm run frontend:typecheck\b)/i
    );
    const lintType =
      lint !== null || typecheck !== null
        ? (lint ?? 0) + (typecheck ?? 0)
        : null;
    const unit = stepDuration(/^(?:Unit tests|Run npm run test:unit\b)/i);
    const integr = stepDuration(
      /^(?:Integration tests|Run npm run test:integration\b)/i
    );
    const e2e =
      steps['E2E tests'] ?? (e2eSummary ? Number(e2eSummary[1]) : null);
    const build =
      stepDuration(/^(?:Production build|Run npm run build)$/i) ??
      (buildSummary ? Number(buildSummary[1]) : null);
    const artifactUpload = stepDurations
      .filter(([name]) => /^Upload node_modules artifact$/i.test(name))
      .reduce((total, [, duration]) => total + duration, 0);
    const artifactDownload = stepDurations
      .filter(([name]) => /^Download node_modules artifact$/i.test(name))
      .reduce((total, [, duration]) => total + duration, 0);
    const artifactExtraction = stepDurations
      .filter(([name]) =>
        /^(?:Extract node_modules|Run tar -xzf node_modules\.tar\.gz)$/i.test(
          name
        )
      )
      .reduce((total, [, duration]) => total + duration, 0);
    const hasArtifactMetrics =
      artifactUpload > 0 || artifactDownload > 0 || artifactExtraction > 0;
    const artifactTotal = hasArtifactMetrics
      ? artifactUpload + artifactDownload + artifactExtraction
      : null;

    const peakRam = ramMatch ? Number(ramMatch[1]) : null;
    const peakDisk = diskMatch ? Number(diskMatch[1]) : null;
    const total = totalMatch ? Number(totalMatch[1]) : null;
    const result = conclusionMatch && conclusionMatch[1] ? conclusionMatch[1] : 'unknown';

    return {
      runNum: index + 1,
      total,
      install,
      lintType,
      unit,
      integr,
      e2e,
      build,
      artifactUpload: hasArtifactMetrics && artifactUpload > 0 ? artifactUpload : null,
      artifactDownload:
        hasArtifactMetrics && artifactDownload > 0 ? artifactDownload : null,
      artifactExtraction:
        hasArtifactMetrics && artifactExtraction > 0
          ? artifactExtraction
          : null,
      artifactTotal,
      peakRam,
      peakDisk,
      result,
    };
  });
}

function fmtSec(val) {
  return val === null || val === undefined ? ' ' : `${val}s`;
}

function fmtMb(val) {
  return val === null || val === undefined ? ' ' : `${val} MB`;
}

function buildMarkdownTable(rows) {
  const header =
    '| Run        | Total     | Install | Lint/Type | Unit | Integr. | E2E    | Build | Peak RAM | Peak disk | Result |';
  const separator =
    '| :--------- | :---:     | :-----: | :-------: | :--: | :-----: | :-:    | :---: | :------: | :-------: | :----: |';

  const body = rows.map(
    (r) =>
      `| ${String(r.runNum).padEnd(10)} | ${fmtSec(r.total).padEnd(9)} | ${fmtSec(r.install).padEnd(7)} | ${fmtSec(r.lintType).padEnd(9)} | ${fmtSec(r.unit).padEnd(4)} | ${fmtSec(r.integr).padEnd(7)} | ${fmtSec(r.e2e).padEnd(6)} | ${fmtSec(r.build).padEnd(5)} | ${fmtMb(r.peakRam).padEnd(8)} | ${fmtMb(r.peakDisk).padEnd(9)} | ${r.result.padEnd(6)} |`
  );

  const passCount = rows.filter((r) => r.result === 'success').length;
  const summaryResult = `${passCount}/${rows.length} pass`;

  const medRow = `| **Median** | ${fmtSec(median(rows.map((r) => r.total))).padEnd(9)} | ${fmtSec(median(rows.map((r) => r.install))).padEnd(7)} | ${fmtSec(median(rows.map((r) => r.lintType))).padEnd(9)} | ${fmtSec(median(rows.map((r) => r.unit))).padEnd(4)} | ${fmtSec(median(rows.map((r) => r.integr))).padEnd(7)} | ${fmtSec(median(rows.map((r) => r.e2e))).padEnd(6)} | ${fmtSec(median(rows.map((r) => r.build))).padEnd(5)} | ${fmtMb(median(rows.map((r) => r.peakRam))).padEnd(8)} | ${fmtMb(median(rows.map((r) => r.peakDisk))).padEnd(9)} | ${summaryResult.padEnd(6)} |`;

  return [header, separator, ...body, medRow].join('\n');
}

function buildArtifactTable(rows) {
  const metrics = [
    ['Artifact upload (s)', 'artifactUpload'],
    ['Artifact download (s)', 'artifactDownload'],
    ['Artifact extraction (s)', 'artifactExtraction'],
    ['Total artifact transfer + extraction (s)', 'artifactTotal'],
  ];
  const availableMetrics = metrics.filter(([, key]) =>
    rows.some((row) => row[key] !== null)
  );

  if (availableMetrics.length === 0) return null;

  const lines = [
    '| Metric | Value |',
    '| :----- | ----: |',
    ...availableMetrics.map(
      ([label, key]) =>
        `| ${label} | ${fmtSec(median(rows.map((row) => row[key])))} |`
    ),
  ];

  return lines.join('\n');
}

function writeTableToMarkdown(tsvPath, mdPath) {
  const rawTsv = fs.readFileSync(tsvPath, 'utf8');
  const rows = parseTsv(rawTsv);
  const newTable = buildMarkdownTable(rows);
  const title = path.basename(tsvPath, path.extname(tsvPath));
  const artifactTable =
    title === 'c-raw' ? buildArtifactTable(rows) : null;
  const artifactSection = artifactTable
    ? `\n\n### Artifact transfer\n\n${artifactTable}\n`
    : '';
  const section = `## ${title}\n\n${newTable}${artifactSection}`;

  fs.mkdirSync(path.dirname(mdPath), { recursive: true });

  const existingMd = fs.existsSync(mdPath)
    ? fs.readFileSync(mdPath, 'utf8').trimEnd()
    : '';
  const updatedMd = existingMd ? `${existingMd}\n\n${section}` : section;

  fs.writeFileSync(mdPath, updatedMd, 'utf8');
}

writeTableToMarkdown(inputFile, outputFile);
console.log(`Added table to ${outputFile}`);
