import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { sankey, sankeyLinkHorizontal } from "d3-sankey";

const username = process.env.GITHUB_USERNAME ?? "dhidroid";
const token = process.env.GITHUB_TOKEN;

if (!token) {
  throw new Error("GITHUB_TOKEN is required to fetch repository language data.");
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = path.join(repositoryRoot, "README.md");
const chartPath = path.join(repositoryRoot, "assets", "languages-sankey.svg");
const startMarker = "<!-- LANGUAGES:START -->";
const endMarker = "<!-- LANGUAGES:END -->";
const colors = [
  "#58a6ff",
  "#a371f7",
  "#3fb950",
  "#f78166",
  "#d2a8ff",
  "#79c0ff",
  "#ffa657",
  "#56d364",
  "#ff7b72",
  "#e3b341",
  "#a5d6ff",
  "#f0f6fc",
];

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
      for (const [language, bytes] of Object.entries(languageMap)) {
        totals.set(language, (totals.get(language) ?? 0) + bytes);
        repositoriesByLanguage.set(
          language,
          (repositoriesByLanguage.get(language) ?? 0) + 1,
        );
      }
    }
  }

  return { totals, repositoriesByLanguage };
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderLanguageSankey(totals, repositoriesByLanguage) {
  const entries = [...totals.entries()].sort(
    ([languageA, bytesA], [languageB, bytesB]) =>
      bytesB - bytesA || languageA.localeCompare(languageB),
  );
  const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);

  if (totalBytes === 0) {
    throw new Error("No language data found for public, non-fork repositories.");
  }

  const width = 1040;
  const rowHeight = 28;
  const height = Math.max(480, entries.length * rowHeight + 64);
  const labelX = 700;
  const graphNodes = [
    { id: "repositories", name: "Public repositories" },
    ...entries.map(([language], index) => ({
      id: `language-${index}`,
      name: language,
      color: colors[index % colors.length],
    })),
  ];
  const graphLinks = entries.map(([language, bytes], index) => ({
    source: "repositories",
    target: `language-${index}`,
    value: bytes,
    language,
    color: colors[index % colors.length],
  }));
  const graph = sankey()
    .nodeId((node) => node.id)
    .nodeWidth(14)
    .nodePadding(8)
    .nodeSort((nodeA, nodeB) => nodeB.value - nodeA.value)
    .extent([
      [150, 32],
      [610, height - 24],
    ])({ nodes: graphNodes, links: graphLinks });
  const linkPath = sankeyLinkHorizontal();
  const links = graph.links
    .map(
      (link) =>
        `<path d="${linkPath(link)}" fill="none" stroke="${link.color}" stroke-width="${link.width}" opacity="0.38" />`,
    )
    .join("\n");
  const nodes = graph.nodes
    .map((node) => {
      const nodeHeight = node.y1 - node.y0;
      return `<rect x="${node.x0}" y="${node.y0}" width="${node.x1 - node.x0}" height="${nodeHeight}" rx="2" fill="${node.color ?? "#8b949e"}" />`;
    })
    .join("\n");
  const source = graph.nodes.find((node) => node.id === "repositories");
  const sourceLabel = `<text x="${source.x0 - 10}" y="${(source.y0 + source.y1) / 2}" text-anchor="end" dominant-baseline="middle" fill="#c9d1d9" font-size="13">Public repositories</text>`;
  const labels = entries
    .map(([language, bytes], index) => {
      const node = graph.nodes.find((item) => item.id === `language-${index}`);
      const rowY = 36 + index * rowHeight;
      const nodeY = (node.y0 + node.y1) / 2;
      const share = (bytes / totalBytes) * 100;
      const percentage = share < 0.1 ? "<0.1%" : `${share.toFixed(1)}%`;
      const repoCount = repositoriesByLanguage.get(language);
      const connector = `<path d="M ${node.x1 + 4} ${nodeY} H ${labelX - 18} V ${rowY} H ${labelX - 8}" fill="none" stroke="#484f58" stroke-width="1" />`;
      const label = escapeXml(`${language}  ·  ${percentage}  ·  ${repoCount} repos`);
      return `${connector}<text x="${labelX}" y="${rowY}" dominant-baseline="middle" fill="#c9d1d9" font-size="13">${label}</text>`;
    })
    .join("\n");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">`,
    "<title id=\"title\">Programming language usage across public repositories</title>",
    `<desc id="description">A Sankey diagram flowing from public repositories to ${entries.length} programming languages. Link widths represent source-code bytes.</desc>`,
    `<rect width="${width}" height="${height}" fill="#0d1117" rx="8" />`,
    links,
    nodes,
    sourceLabel,
    labels,
    "</svg>",
    "",
  ].join("\n");
}

const repositories = (await getRepositories()).filter(
  (repository) => !repository.fork && !repository.archived,
);
const { totals, repositoriesByLanguage } = await getLanguageTotals(repositories);
const generatedChart = renderLanguageSankey(totals, repositoriesByLanguage);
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
  "\n<p align=\"center\">\n  <img src=\"./assets/languages-sankey.svg\" alt=\"Sankey flow from public repositories to programming languages, with language share and repository counts\" />\n</p>\n<p align=\"center\"><sub>Flow width represents source-code bytes. All detected languages are shown; GitHub Actions refreshes the diagram weekly.</sub></p>\n" +
  readme.slice(endIndex);
await mkdir(path.dirname(chartPath), { recursive: true });
await writeFile(chartPath, generatedChart);
await writeFile(readmePath, updatedReadme);
console.log(`Updated language data for ${repositories.length} public repositories.`);
