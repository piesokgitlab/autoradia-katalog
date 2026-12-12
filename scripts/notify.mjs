// Pošle upozornenia z .notify.json: každé založí ako issue a hneď ho zavrie.
// GitHub o novom issue pošle vlastníkovi repozitára mail (zmienka @vlastník to zaručí).

import { readFile } from 'node:fs/promises';

const repo = process.env.GITHUB_REPOSITORY;
const owner = process.env.GITHUB_REPOSITORY_OWNER;
const token = process.env.GITHUB_TOKEN;

async function api(path, method, body) {
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GitHub API ${method} ${path}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

let notices = [];
try {
  notices = JSON.parse(await readFile('.notify.json', 'utf8'));
} catch {
  console.log('Žiadne upozornenia.');
  process.exit(0);
}

const pages = `https://${owner.toLowerCase()}.github.io/${repo.split('/')[1]}/sk-radia-v1.json`;
for (const notice of notices) {
  const body = `${notice.body}\n\nZáloha: ${pages}\n\n@${owner}`;
  const issue = await api('/issues', 'POST', { title: notice.title, body });
  await api(`/issues/${issue.number}`, 'PATCH', { state: 'closed', state_reason: 'completed' });
  console.log(`Upozornenie #${issue.number}: ${notice.title}`);
}
