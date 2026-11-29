import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const username = process.env.GITHUB_USERNAME ?? "dhidroid";
const token = process.env.GITHUB_TOKEN;

if (!token) {
  throw new Error("GITHUB_TOKEN is required to fetch repository language data.");
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = path.join(repositoryRoot, "README.md");
const startMarker = "<!-- LANGUAGES:START -->";
const endMarker = "<!-- LANGUAGES:END -->";
const icons = {
  Bash: "bash",
  "C#": "csharp",
  Go: "go",
  JavaScript: "javascript",
  Kotlin: "kotlin",
  Nix: "nixos",
  Python: "python",
  Shell: "bash",
  TypeScript: "typescript",
};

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

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderLanguageTable(totals, repositoriesByLanguage) {
  const entries = [...totals.entries()].sort(
    ([languageA, bytesA], [languageB, bytesB]) =>
      bytesB - bytesA || languageA.localeCompare(languageB),
  );
  const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);

  if (totalBytes === 0) {
    throw new Error("No language data found for public, non-fork repositories.");
  }

  const rows = entries
    .map(([language, bytes]) => {
      const escapedLanguage = escapeHtml(language);
      const icon = icons[language];
      const label = icon
        ? `<img src="https://cdn.jsdelivr.net/gh/devicons/devicon@latest/icons/${icon}/${icon}-original.svg" width="20" height="20" alt="" /> ${escapedLanguage}`
        : escapedLanguage;
      const percentage = ((bytes / totalBytes) * 100).toFixed(1);

      return `  <tr><td>${label}</td><td>${percentage}%</td><td>${repositoriesByLanguage.get(language)}</td></tr>`;
    })
    .join("\n");

  return [
    "<p>Aggregated by source-code bytes across my public, non-fork, non-archived repositories.</p>",
    "",
    "<table>",
    "  <thead><tr><th>Language</th><th>Share</th><th>Repositories</th></tr></thead>",
    "  <tbody>",
    rows,
    "  </tbody>",
    "</table>",
    "",
    "<sub>Automatically refreshed weekly by GitHub Actions.</sub>",
  ].join("\n");
}

const repositories = (await getRepositories()).filter(
  (repository) => !repository.fork && !repository.archived,
);
const { totals, repositoriesByLanguage } = await getLanguageTotals(repositories);
const generatedSection = renderLanguageTable(totals, repositoriesByLanguage);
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
  "\n" +
  generatedSection +
  "\n" +
  readme.slice(endIndex);
await writeFile(readmePath, updatedReadme);
console.log(`Updated language data for ${repositories.length} public repositories.`);
