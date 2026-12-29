import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

if (!process.env.PAT_1) {
  throw new Error("Missing PROFILE_STATS_TOKEN. Configure this Actions secret with a personal access token that can read public repositories; the workflow passes it as PAT_1.");
}

const username = "KevinGuo1007";
const maxRepositories = 5;

const query = `
  query ($search: String!, $after: String) {
    search(type: ISSUE, query: $search, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ... on PullRequest {
          repository {
            nameWithOwner
            stargazerCount
            isPrivate
            primaryLanguage { name color }
          }
        }
      }
    }
  }
`;

async function fetchPage(after) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${process.env.PAT_1}`,
      "Content-Type": "application/json",
      "User-Agent": "profile-upstream-card",
    },
    body: JSON.stringify({
      query,
      variables: { search: `author:${username} is:pr is:merged -user:${username}`, after },
    }),
  });
  if (!response.ok) {
    throw new Error(`GitHub GraphQL request failed: HTTP ${response.status}`);
  }
  const { data, errors } = await response.json();
  if (errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${errors.map((error) => error.message).join("; ")}`);
  }
  return data.search;
}

async function fetchRepositories() {
  const repositories = new Map();
  let after = null;
  do {
    const { nodes, pageInfo } = await fetchPage(after);
    for (const node of nodes) {
      const repository = node?.repository;
      // The card is public: never expose private repositories the token can read.
      if (!repository || repository.isPrivate) continue;
      const entry = repositories.get(repository.nameWithOwner) ?? { ...repository, merged: 0 };
      entry.merged += 1;
      repositories.set(repository.nameWithOwner, entry);
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);

  return [...repositories.values()].sort(
    (a, b) =>
      b.merged - a.merged ||
      b.stargazerCount - a.stargazerCount ||
      (a.nameWithOwner < b.nameWithOwner ? -1 : 1),
  );
}

const escapeXml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );

const plural = (count, singular, many) => `${count} ${count === 1 ? singular : many}`;

const formatStars = (count) =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
    .format(count)
    .toLowerCase();

// SVG text cannot wrap or ellipsize, and the viewer's font is unknown, so estimate
// widths for bold 14px text generously and shorten anything that may not fit.
const charWidth = (char) => {
  if (/[mwMW@]/.test(char)) return 13.5;
  if (/[A-Z]/.test(char)) return 10.5;
  if (/[iljtfrI.\-/ ]/.test(char)) return 6;
  return 9;
};
const textWidth = (text) => [...text].reduce((sum, char) => sum + charWidth(char), 0);
const truncate = (text, maxWidth) => {
  if (textWidth(text) <= maxWidth) return text;
  let result = "";
  let width = 14; // Reserve room for the ellipsis.
  for (const char of text) {
    width += charWidth(char);
    if (width > maxWidth) break;
    result += char;
  }
  return `${result}…`;
};

// Shorten a long owner only as far as needed, so the repository name keeps most of the room.
const fitName = (nameWithOwner, maxWidth) => {
  const [owner, name] = nameWithOwner.split("/");
  const slash = charWidth("/");
  const ownerWidth = Math.max(maxWidth * 0.4, maxWidth - slash - textWidth(name));
  const shortOwner = truncate(owner, ownerWidth);
  return [shortOwner, truncate(name, maxWidth - slash - textWidth(shortOwner))];
};

const starPath =
  "M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25zm0 2.445L6.615 5.5a.75.75 0 01-.564.41l-3.097.45 2.24 2.184a.75.75 0 01.216.664l-.528 3.084 2.769-1.456a.75.75 0 01.698 0l2.77 1.456-.53-3.084a.75.75 0 01.216-.664l2.24-2.183-3.096-.45a.75.75 0 01-.564-.41L8 2.694v.001z";

// Matches the row below: stats card (450) + inline gap (4) + languages card (330).
const width = 784;
const left = 25;
const right = width - 25;
const languageX = 435;
const starsX = 605;
const rowHeight = 28;

function renderRow(repository, index) {
  const { nameWithOwner, primaryLanguage, stargazerCount, merged } = repository;
  const [owner, name] = fitName(nameWithOwner, languageX - left - 15);
  const language = primaryLanguage
    ? `
      <circle cx="${languageX + 5}" cy="-5" r="5" fill="${escapeXml(primaryLanguage.color ?? "#8b949e")}"/>
      <text class="stat muted" x="${languageX + 17}">${escapeXml(truncate(primaryLanguage.name, starsX - languageX - 32))}</text>`
    : "";
  return `
    <g transform="translate(0, ${72 + index * rowHeight})">
      <text class="stat" x="${left}"><tspan class="muted">${escapeXml(owner)}/</tspan><tspan class="bold">${escapeXml(name)}</tspan></text>${language}
      <path class="icon" transform="translate(${starsX}, -12.5)" fill-rule="evenodd" d="${starPath}"/>
      <text class="stat muted" x="${starsX + 22}">${formatStars(stargazerCount)}</text>
      <text class="stat bold" x="${right}" text-anchor="end">${merged} merged</text>
    </g>`;
}

function renderCard(repositories, colors) {
  const total = repositories.reduce((sum, { merged }) => sum + merged, 0);
  const shown = repositories.slice(0, maxRepositories);
  const height = 66 + shown.length * rowHeight;
  const summary = `${plural(total, "merged PR", "merged PRs")} · ${plural(repositories.length, "repository", "repositories")}`;
  const description = shown
    .map(({ nameWithOwner, merged }) => `${nameWithOwner}: ${merged} merged`)
    .join(", ");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="titleId descId">
    <title id="titleId">Upstream Contributions: ${escapeXml(summary)}</title>
    <desc id="descId">${escapeXml(description)}</desc>
    <style>
      .header { font: 600 18px 'Segoe UI', Ubuntu, Sans-Serif; fill: #${colors.title}; }
      .stat { font: 400 14px 'Segoe UI', Ubuntu, "Helvetica Neue", Sans-Serif; fill: #${colors.text}; }
      @supports(-moz-appearance: auto) {
        /* Selector detects Firefox */
        .header { font-size: 15.5px; }
        .stat { font-size: 12px; }
      }
      .muted { fill: #${colors.muted}; }
      .bold { font-weight: 700; }
      .icon { fill: #${colors.title}; }
    </style>
    <text class="header" x="${left}" y="35">Upstream Contributions</text>
    <text class="stat muted" x="${right}" y="35" text-anchor="end">${escapeXml(summary)}</text>${shown.map(renderRow).join("")}
</svg>
`;
}

const repositories = await fetchRepositories();
if (!repositories.length) {
  throw new Error("No merged pull requests in public upstream repositories were returned.");
}

// Keep title and text colors in sync with the themes in generate-stats.mjs.
// Render both cards before writing, so failures never replace good cards.
const cards = Object.entries({
  light: { title: "0969da", text: "1f2328", muted: "59636e" },
  dark: { title: "58a6ff", text: "c9d1d9", muted: "9198a1" },
}).map(([theme, colors]) => [`upstream-${theme}.svg`, renderCard(repositories, colors)]);

const output = resolve(process.env.PROFILE_OUTPUT || "profile");
await mkdir(output, { recursive: true });
for (const [name, svg] of cards) {
  await writeFile(resolve(output, name), svg, "utf8");
  console.log(`Generated ${name}`);
}
