import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { curveBasis, line } from "d3-shape";

const username = process.env.GITHUB_USERNAME ?? "dhidroid";
const token = process.env.GITHUB_TOKEN;

if (!token) {
  throw new Error("GITHUB_TOKEN is required to fetch repository language data.");
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = path.join(repositoryRoot, "README.md");
const chartPath = path.join(repositoryRoot, "assets", "languages-arc.svg");
const startMarker = "<!-- LANGUAGES:START -->";
const endMarker = "<!-- LANGUAGES:END -->";
const colors = ["#58a6ff", "#a371f7", "#3fb950", "#f78166", "#d2a8ff", "#79c0ff"];

async function githubGet(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}): ${url}`);
  }

  return response.json();
}

async function getRepositories() {
  const repositories = [];
  for (let page = 1; ; page += 1) {
    const batch = await githubGet(
      `https://api.github.com/users/${encodeURIComponent(username)}/repos?type=owner&per_page=100&page=${page}&sort=updated`,
    );
    repositories.push(...batch);
    if (batch.length < 100) return repositories;
  }
}

async function getLanguageTotals(repositories) {
  const totals = new Map();
  const repositoriesByLanguage = new Map();
  const languagesByRepository = [];
  const concurrency = 6;

  for (let offset = 0; offset < repositories.length; offset += concurrency) {
    const batch = repositories.slice(offset, offset + concurrency);
    const languageMaps = await Promise.all(
      batch.map((repository) =>
        githubGet(
          `https://api.github.com/repos/${encodeURIComponent(username)}/${encodeURIComponent(repository.name)}/languages`,
        ),
      ),
    );

    for (const languageMap of languageMaps) {
      const languages = Object.entries(languageMap);
      languagesByRepository.push(languages.map(([language]) => language));
      for (const [language, bytes] of languages) {
        totals.set(language, (totals.get(language) ?? 0) + bytes);
        repositoriesByLanguage.set(
          language,
          (repositoriesByLanguage.get(language) ?? 0) + 1,
        );
      }
    }
  }

  return { totals, repositoriesByLanguage, languagesByRepository };
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderLanguageArcDiagram(totals, repositoriesByLanguage, languagesByRepository) {
  const entries = [...totals.entries()].sort(
    ([languageA, bytesA], [languageB, bytesB]) =>
      bytesB - bytesA || languageA.localeCompare(languageB),
  );
  const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);

  if (totalBytes === 0) {
    throw new Error("No language data found for public, non-fork repositories.");
  }

  const width = 1200;
  const height = Math.max(760, entries.length * 30 + 40);
  const baseline = height - 220;
  const left = 46;
  const right = width - left;
  const xStep = entries.length > 1 ? (right - left) / (entries.length - 1) : 0;
  const maxRepositoryCount = Math.max(
    ...entries.map(([language]) => repositoriesByLanguage.get(language)),
  );
  const nodes = entries.map(([language, bytes], index) => ({
    language,
    bytes,
    x: left + xStep * index,
    repositoryCount: repositoriesByLanguage.get(language),
    color: colors[index % colors.length],
  }));
  const nodeByLanguage = new Map(nodes.map((node) => [node.language, node]));
  const nodeIndexByLanguage = new Map(
    nodes.map((node, index) => [node.language, index]),
  );
  const pairCounts = new Map();

  for (const repositoryLanguages of languagesByRepository) {
    const repositoryNodes = [...new Set(repositoryLanguages)]
      .map((language) => nodeByLanguage.get(language))
      .filter(Boolean)
      .sort(
        (nodeA, nodeB) =>
          nodeIndexByLanguage.get(nodeA.language) -
          nodeIndexByLanguage.get(nodeB.language),
      );

    for (let first = 0; first < repositoryNodes.length; first += 1) {
      for (let second = first + 1; second < repositoryNodes.length; second += 1) {
        const key = `${repositoryNodes[first].language}\u0000${repositoryNodes[second].language}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }

  const pairs = [...pairCounts.entries()]
    .map(([key, count]) => {
      const [sourceName, targetName] = key.split("\u0000");
      return {
        source: nodeByLanguage.get(sourceName),
        target: nodeByLanguage.get(targetName),
        count,
      };
    })
    .sort((pairA, pairB) => {
      const spanA = pairA.target.x - pairA.source.x;
      const spanB = pairB.target.x - pairB.source.x;
      return spanB - spanA;
    });
  const arcLine = line().curve(curveBasis);
  const maxPairCount = Math.max(1, ...pairCounts.values());
  const arcs = pairs
    .map(({ source, target, count }) => {
      const distance = target.x - source.x;
      const arcHeight = Math.min(340, Math.max(24, distance * 0.52));
      const path = arcLine([
        [source.x, baseline],
        [(source.x + target.x) / 2, baseline - arcHeight],
        [target.x, baseline],
      ]);
      const opacity = 0.12 + (count / maxPairCount) * 0.5;
      const strokeWidth = 0.8 + Math.log2(count + 1);
      const description = escapeXml(
        `${source.language} and ${target.language} appear together in ${count} public repositories`,
      );
      return `<path d="${path}" fill="none" stroke="#58a6ff" stroke-width="${strokeWidth}" stroke-linecap="round" opacity="${opacity.toFixed(2)}"><title>${description}</title></path>`;
    })
    .join("\n");
  const axis = `<line x1="${left - 14}" y1="${baseline}" x2="${right + 14}" y2="${baseline}" stroke="#484f58" stroke-width="1" />`;
  const nodeMarkup = nodes
    .map((node) => {
      const share = ((node.bytes / totalBytes) * 100).toFixed(1);
      const radius = 3 + (Math.sqrt(node.repositoryCount / maxRepositoryCount) * 5);
      const nodeTitle = escapeXml(
        `${node.language}: ${node.repositoryCount} repositories, ${share}% of detected source bytes`,
      );
      const label = escapeXml(`${node.language} · ${node.repositoryCount}`);
      const labelY = baseline + 18;
      return [
        `<circle cx="${node.x}" cy="${baseline}" r="${radius}" fill="${node.color}"><title>${nodeTitle}</title></circle>`,
        `<text x="${node.x + 3}" y="${labelY}" transform="rotate(90 ${node.x + 3} ${labelY})" text-anchor="start" dominant-baseline="middle" fill="#c9d1d9" font-size="12">${label}</text>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">`,
    "<title id=\"title\">Programming language co-occurrence across public repositories</title>",
    `<desc id="description">An arc diagram of ${entries.length} programming languages. An arc connects two languages when they occur in the same repository; wider arcs indicate more shared repositories.</desc>`,
    `<rect width="${width}" height="${height}" fill="#0d1117" rx="8" />`,
    `<text x="${width / 2}" y="28" text-anchor="middle" fill="#8b949e" font-size="13" letter-spacing="2">LANGUAGE CO-OCCURRENCE</text>`,
    arcs,
    axis,
    nodeMarkup,
    `<text x="${width / 2}" y="${height - 24}" text-anchor="middle" fill="#8b949e" font-size="12">Node size = repositories using a language · Arc width = repositories using both languages</text>`,
    "</svg>",
    "",
  ].join("\n");
}

const repositories = (await getRepositories()).filter(
  (repository) => !repository.fork && !repository.archived,
);
const { totals, repositoriesByLanguage, languagesByRepository } =
  await getLanguageTotals(repositories);
const generatedChart = renderLanguageArcDiagram(
  totals,
  repositoriesByLanguage,
  languagesByRepository,
);
const readme = await readFile(readmePath, "utf8");
const startIndex = readme.indexOf(startMarker);
const endIndex = readme.indexOf(endMarker);

if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
  throw new Error("README language section markers are missing or out of order.");
}
if (
  readme.indexOf(startMarker, startIndex + startMarker.length) !== -1 ||
  readme.indexOf(endMarker, endIndex + endMarker.length) !== -1
) {
  throw new Error("README must contain exactly one pair of language section markers.");
}

const updatedReadme =
  readme.slice(0, startIndex + startMarker.length) +
  "\n<p align=\"center\">\n  <img src=\"./assets/languages-arc.svg\" alt=\"Arc diagram of programming languages used together across public repositories\" />\n</p>\n<p align=\"center\"><sub>Each arc connects languages used in the same repository; thicker arcs mean more shared repositories. Larger nodes appear in more repositories.</sub></p>\n" +
  readme.slice(endIndex);
await mkdir(path.dirname(chartPath), { recursive: true });
await writeFile(chartPath, generatedChart);
await writeFile(readmePath, updatedReadme);
console.log(`Updated the language arc diagram for ${repositories.length} public repositories.`);
