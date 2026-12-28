import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(repositoryRoot, 'release', 'self-host.json');
const installerPath = join(repositoryRoot, 'release', 'published', 'install.sh');
const composePath = join(repositoryRoot, 'release', 'published', 'docker-compose.yml');
const readmePath = join(repositoryRoot, 'README.md');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export const releaseAssetBaseUrl = (version) => `https://github.com/lord007tn/nibleaf/releases/download/${version}`;

export function renderInstaller(template, version, composeSha256) {
  return template.replaceAll('{{NIBLEAF_RELEASE_VERSION}}', version).replaceAll('{{NIBLEAF_COMPOSE_SHA256}}', composeSha256);
}

export function verifiedInstallCommand(version, installerSha256) {
  const baseUrl = releaseAssetBaseUrl(version);
  return `( set -eu; d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; curl -fsSLo "$d/nibleaf-install.sh" ${baseUrl}/nibleaf-install.sh; actual=$(openssl dgst -sha256 "$d/nibleaf-install.sh"); actual=\${actual##* }; [ "$actual" = "${installerSha256}" ] || { echo "Nibleaf installer checksum mismatch" >&2; exit 1; }; sh "$d/nibleaf-install.sh" )`;
}

const LATEST_RELEASE = { origin: 'https://github.com', pathname: '/lord007tn/nibleaf/releases/latest' };

/** Link targets in Markdown: `[text](url)`, `<url>` autolinks and HTML `href="url"`. */
export function markdownLinkTargets(markdown) {
  const targets = [];
  for (const match of markdown.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<(https?:\/\/[^>\s]+)>|href=["']([^"']+)["']/g)) {
    targets.push(match[1] ?? match[2] ?? match[3]);
  }
  return targets;
}

/** True when the README links readers to this repository's latest release page. */
export function linksToLatestRelease(markdown) {
  return markdownLinkTargets(markdown).some((target) => {
    try {
      const url = new URL(target);
      return url.origin === LATEST_RELEASE.origin && url.pathname.replace(/\/$/, '') === LATEST_RELEASE.pathname;
    } catch {
      return false;
    }
  });
}

export function assertReadmeInstallInstructions(readme, command) {
  // A latest-release link must never mask stale installer examples. Installer
  // instructions, when present, must be standalone generated command lines.
  const installerLines = readme.split(/\r?\n/).filter((line) => line.includes('nibleaf-install.sh'));
  if (installerLines.some((line) => line.trim() !== command)) {
    throw new Error('README.md: any line mentioning nibleaf-install.sh must be the generated verified install command');
  }
  if (!readme.includes(command) && !linksToLatestRelease(readme)) {
    throw new Error('README.md must link to the latest release or contain the verified install command generated from release/self-host.json');
  }
}

const VERSION = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Semantic version order: negative when `a` is older than `b`. Build metadata does not count. */
export function compareReleaseVersions(a, b) {
  const [left, right] = [a, b].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error(`Invalid release version: ${version}`);
    return { core: match.slice(1, 4).map(Number), prerelease: match[4]?.split('.') };
  });
  for (let index = 0; index < 3; index++) if (left.core[index] !== right.core[index]) return left.core[index] - right.core[index];
  if (!(left.prerelease && right.prerelease)) return Number(Boolean(right.prerelease)) - Number(Boolean(left.prerelease));
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index++) {
    const [x, y] = [left.prerelease[index], right.prerelease[index]];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [xNumeric, yNumeric] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (xNumeric && yNumeric) return Number(x) - Number(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** `upgradeFrom` is the oldest release that can upgrade straight to this one. */
export function assertUpgradeFrom({ version, upgradeFrom }) {
  if (!VERSION.test(upgradeFrom ?? '')) throw new Error(`release/self-host.json upgradeFrom must be a release version, got: ${upgradeFrom}`);
  if (compareReleaseVersions(upgradeFrom, version) > 0)
    throw new Error(`release/self-host.json upgradeFrom ${upgradeFrom} is newer than the release ${version}`);
}

export async function buildSelfHostRelease() {
  const [manifestSource, installerTemplate, compose, readme] = await Promise.all([
    readFile(manifestPath, 'utf8'),
    readFile(installerPath, 'utf8'),
    readFile(composePath, 'utf8'),
    readFile(readmePath, 'utf8'),
  ]);
  const manifest = JSON.parse(manifestSource);
  if (!VERSION.test(manifest.version)) throw new Error(`Invalid self-host release version: ${manifest.version}`);
  assertUpgradeFrom(manifest);

  const composeDigest = sha256(compose);
  const installer = renderInstaller(installerTemplate, manifest.version, composeDigest);
  const installerDigest = sha256(installer);
  const command = verifiedInstallCommand(manifest.version, installerDigest);
  if (!compose.includes(`NIBLEAF_VERSION:-${manifest.version}`))
    throw new Error('docker-compose.prod.yml does not default to the release manifest version');
  // Source pins can describe a release still being prepared. The README may
  // direct readers to published release instructions instead of advertising
  // that unpublished installer. Generated asset hashes remain mandatory below.
  assertReadmeInstallInstructions(readme, command);

  return {
    actualManifest: {
      version: manifest.version,
      upgradeFrom: manifest.upgradeFrom,
      installerSha256: installerDigest,
      composeSha256: composeDigest,
    },
    command,
    compose,
    installer,
    manifest,
    readme,
  };
}

export function assertManifestMatches({ actualManifest, manifest }) {
  for (const field of ['version', 'upgradeFrom', 'installerSha256', 'composeSha256']) {
    if (manifest[field] !== actualManifest[field]) throw new Error(`release/self-host.json ${field} is stale: expected ${actualManifest[field]}`);
  }
}

export async function writeReleaseAssets(directory, release) {
  await mkdir(directory, { recursive: true });
  const checksums = `${release.actualManifest.installerSha256}  nibleaf-install.sh\n${release.actualManifest.composeSha256}  docker-compose.yml\n`;
  await Promise.all([
    writeFile(join(directory, 'nibleaf-install.sh'), release.installer),
    writeFile(join(directory, 'docker-compose.yml'), release.compose),
    writeFile(join(directory, 'SHA256SUMS'), checksums),
    writeFile(join(directory, 'install-command.txt'), `${release.command}\n`),
    writeFile(join(directory, 'self-host-release.json'), `${JSON.stringify(release.actualManifest, null, 2)}\n`),
  ]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const release = await buildSelfHostRelease();
  if (process.argv.includes('--print-actual')) {
    process.stdout.write(`${JSON.stringify(release.actualManifest, null, 2)}\n`);
  } else if (process.argv.includes('--print-command')) {
    assertManifestMatches(release);
    process.stdout.write(`${release.command}\n`);
  } else {
    assertManifestMatches(release);
    const outputIndex = process.argv.indexOf('--output');
    if (outputIndex >= 0) {
      const output = process.argv[outputIndex + 1];
      if (!output) throw new Error('--output requires a directory');
      await writeReleaseAssets(resolve(output), release);
    }
    process.stdout.write(`Self-host release ${release.manifest.version} verified.\n`);
  }
}
