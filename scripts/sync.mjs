// Záloha zoznamu rádií AutoRádiá SK.
// Stiahne hlavný zoznam z piesok.com, skontroluje ho a pri zmene ho uloží do docs/,
// odkiaľ ho zverejní GitHub Pages. Upozornenia pre mail zapíše do .notify.json,
// pošle ich až scripts/notify.mjs po úspešnom uložení.
// Spúšťa sa v GitHub Actions (Node 20+), nič iné nepotrebuje.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';

export const SOURCE = 'https://www.piesok.com/sk-radia-v1.json';
const TARGET = 'docs/sk-radia-v1.json';
const STATE = 'state/status.json';
const NOTIFY = '.notify.json';
const MAX_BYTES = 2 * 1024 * 1024;
const DOWN_NOTIFY_HOURS = 6;
const HEARTBEAT_DAYS = 7;

// ---------- Kontrola a porovnanie (bez prístupu na sieť, dajú sa testovať samostatne) ----------

export function isEnabled(value) {
  if (value === true) return true;
  return ['true', 'on', 'yes', '1'].includes(String(value).trim().toLowerCase());
}

/** Vráti zoznam chýb. Prázdny zoznam znamená, že súbor je v poriadku. */
export function validate(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return [`Súbor nie je platný JSON: ${error.message}`];
  }
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['Súbor nie je objekt JSON.'];
  if (!Array.isArray(data.categories) || data.categories.length === 0) errors.push('Chýbajú kategórie.');
  const radios = data.radios;
  if (!radios || typeof radios !== 'object' || Array.isArray(radios) || Object.keys(radios).length === 0) {
    errors.push('Chýbajú rádiá.');
    return errors;
  }
  for (const [id, radio] of Object.entries(radios)) {
    if (!radio || typeof radio !== 'object') { errors.push(`Rádio ${id} nie je objekt.`); continue; }
    if (!('enabled' in radio)) errors.push(`Rádio ${id} nemá atribút enabled.`);
    if (typeof radio.name !== 'string' || !radio.name.trim()) errors.push(`Rádio ${id} nemá názov.`);
    if (typeof radio.streamUrl !== 'string' || !radio.streamUrl.startsWith('https://')) {
      errors.push(`Rádio ${id} nemá stream https://.`);
    }
  }
  return errors;
}

function radioName(radio, id) {
  return radio && typeof radio.name === 'string' ? `${radio.name} (${id})` : id;
}

function counts(data) {
  const radios = Object.values(data.radios || {});
  return { all: radios.length, enabled: radios.filter((r) => isEnabled(r && r.enabled)).length };
}

const FIELD_LABELS = {
  name: 'názov',
  streamUrl: 'stream',
  streamUrlBackup: 'záložný stream',
  logoUrl: 'logo',
  description: 'popis',
  descriptionEn: 'anglický popis',
  visibleFrom: 'zobraziť od',
  visibleUntil: 'zobraziť do',
  metadataOrder: 'poradie interpret/skladba',
};

/** Čitateľný prehľad zmien medzi dvoma zoznamami (riadky textu). */
export function describeChanges(oldData, newData) {
  const lines = [];
  const oldRadios = (oldData && oldData.radios) || {};
  const newRadios = newData.radios || {};

  for (const id of Object.keys(newRadios)) {
    if (!(id in oldRadios)) {
      const state = isEnabled(newRadios[id].enabled) ? '' : ', vypnuté';
      lines.push(`Pridané: ${radioName(newRadios[id], id)}${state}`);
    }
  }
  for (const id of Object.keys(oldRadios)) {
    if (!(id in newRadios)) lines.push(`Odstránené: ${radioName(oldRadios[id], id)}`);
  }
  for (const id of Object.keys(newRadios)) {
    if (!(id in oldRadios)) continue;
    const before = oldRadios[id] || {};
    const after = newRadios[id] || {};
    const label = radioName(after, id);
    const wasOn = isEnabled(before.enabled);
    const isOn = isEnabled(after.enabled);
    if (wasOn && !isOn) lines.push(`Vypnuté: ${label}`);
    if (!wasOn && isOn) lines.push(`Zapnuté: ${label}`);
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    keys.delete('enabled');
    const changed = [...keys].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    if (changed.length) {
      const names = changed.map((key) => FIELD_LABELS[key] || key);
      lines.push(`Zmenené pri ${label}: ${names.join(', ')}`);
    }
  }

  const categoryMap = (data) => new Map(((data && data.categories) || []).map((c) => [c.name, c]));
  const oldCats = categoryMap(oldData);
  const newCats = categoryMap(newData);
  for (const [name] of newCats) if (!oldCats.has(name)) lines.push(`Nová kategória: ${name}`);
  for (const [name] of oldCats) if (!newCats.has(name)) lines.push(`Odstránená kategória: ${name}`);
  for (const [name, after] of newCats) {
    const before = oldCats.get(name);
    if (!before) continue;
    const a = before.radios || [];
    const b = after.radios || [];
    const added = b.filter((id) => !a.includes(id));
    const removed = a.filter((id) => !b.includes(id));
    if (added.length) lines.push(`Kategória ${name}, pridané: ${added.join(', ')}`);
    if (removed.length) lines.push(`Kategória ${name}, vybrané: ${removed.join(', ')}`);
    if (!added.length && !removed.length && JSON.stringify(a) !== JSON.stringify(b)) {
      lines.push(`Kategória ${name}: zmenené poradie`);
    }
    const otherBefore = { ...before, radios: undefined };
    const otherAfter = { ...after, radios: undefined };
    if (JSON.stringify(otherBefore) !== JSON.stringify(otherAfter)) {
      lines.push(`Kategória ${name}: zmenené nastavenie`);
    }
  }
  const oldOrder = [...oldCats.keys()].filter((n) => newCats.has(n));
  const newOrder = [...newCats.keys()].filter((n) => oldCats.has(n));
  if (JSON.stringify(oldOrder) !== JSON.stringify(newOrder)) lines.push('Zmenené poradie kategórií');

  const otherKeys = new Set([...Object.keys(oldData || {}), ...Object.keys(newData)]);
  otherKeys.delete('radios');
  otherKeys.delete('categories');
  for (const key of otherKeys) {
    if (JSON.stringify((oldData || {})[key]) !== JSON.stringify(newData[key])) lines.push(`Zmenené: ${key}`);
  }

  if (!lines.length) lines.push('Zmenilo sa len formátovanie súboru, obsah je rovnaký.');
  return lines;
}

/** True, keď oba zoznamy majú pole updated a hlavný je starší ako záloha. */
export function sourceIsOlder(sourceData, mirrorData) {
  const a = Date.parse(sourceData && sourceData.updated);
  const b = Date.parse(mirrorData && mirrorData.updated);
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

// ---------- Beh v GitHub Actions ----------

function hash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function formatTime(date) {
  return new Date(date).toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' });
}

async function readText(path) {
  try { return await readFile(path, 'utf8'); } catch { return null; }
}

class DownError extends Error {}

async function download() {
  let response;
  try {
    response = await fetch(SOURCE, {
      headers: { 'User-Agent': 'AutoRadiaSK-zaloha-zoznamu', Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new DownError(`spojenie zlyhalo (${error.cause?.code || error.name})`);
  }
  if (!response.ok) throw new DownError(`server vrátil HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_BYTES) return { tooLarge: true };
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_BYTES) return { tooLarge: true };
  return { text: buffer.toString('utf8') };
}

async function main() {
  const now = new Date();
  const stateText = await readText(STATE);
  const state = stateText ? JSON.parse(stateText) : {};
  const before = JSON.stringify(state);
  const notices = [];
  let mirrorChanged = false;

  try {
    const result = await download();
    const text = result.tooLarge ? null : result.text;
    const errors = result.tooLarge ? [`Súbor je väčší ako ${MAX_BYTES / 1024 / 1024} MB.`] : validate(text);

    if (state.downNotified) {
      notices.push({
        title: 'Hlavný zoznam je znova dostupný',
        body: `piesok.com odpovedá znova (nedostupný od ${formatTime(state.downSince)}).`,
      });
    }
    delete state.downSince;
    delete state.downNotified;
    delete state.downError;

    if (errors.length) {
      const badHash = hash(text || 'too-large');
      if (state.invalidHash !== badHash) {
        state.invalidHash = badHash;
        notices.push({
          title: 'Hlavný zoznam je poškodený, záloha ho neprevzala',
          body: `Na ${SOURCE} je súbor, ktorý neprešiel kontrolou. Záloha ponechala posledný dobrý zoznam.\n\n`
            + errors.slice(0, 30).map((e) => `- ${e}`).join('\n'),
        });
      }
    } else {
      delete state.invalidHash;
      const mirrorText = await readText(TARGET);
      if (mirrorText !== text) {
        const sourceData = JSON.parse(text);
        let mirrorData = null;
        try { mirrorData = mirrorText ? JSON.parse(mirrorText) : null; } catch { mirrorData = null; }

        if (mirrorData && sourceIsOlder(sourceData, mirrorData)) {
          const key = `${sourceData.updated}|${mirrorData.updated}`;
          if (state.olderNotified !== key) {
            state.olderNotified = key;
            notices.push({
              title: 'Hlavný zoznam je starší ako záloha',
              body: `Záloha bola upravená neskôr (${mirrorData.updated}) ako zoznam na piesok.com (${sourceData.updated}). `
                + 'Záloha sa neprepísala. Prenes núdzovú úpravu do Správcu rádií a ulož ju, potom sa záloha znova zosúladí.',
            });
          }
        } else {
          delete state.olderNotified;
          await mkdir('docs', { recursive: true });
          await writeFile(TARGET, text);
          mirrorChanged = true;
          state.lastChange = now.toISOString();
          const was = mirrorData ? counts(mirrorData) : null;
          const is = counts(sourceData);
          const countLine = was
            ? `Rádiá: ${was.all} → ${is.all}, zapnuté: ${was.enabled} → ${is.enabled}`
            : `Rádiá: ${is.all}, zapnuté: ${is.enabled}`;
          const changes = mirrorData ? describeChanges(mirrorData, sourceData) : ['Prvé uloženie zálohy.'];
          notices.push({
            title: `Zoznam rádií aktualizovaný (${is.all} rádií, ${is.enabled} zapnutých)`,
            body: `Záloha prevzala zmenený zoznam z piesok.com.\n\n${changes.map((l) => `- ${l}`).join('\n')}\n\n${countLine}`,
          });
        }
      }
    }
  } catch (error) {
    if (!(error instanceof DownError)) throw error;
    state.downSince = state.downSince || now.toISOString();
    state.downError = error.message;
    const hours = (now - new Date(state.downSince)) / 3_600_000;
    if (hours >= DOWN_NOTIFY_HOURS && !state.downNotified) {
      state.downNotified = true;
      notices.push({
        title: 'Hlavný zoznam je nedostupný',
        body: `piesok.com nedáva zoznam rádií od ${formatTime(state.downSince)} (${error.message}). `
          + 'Appky používajú zálohu. Keď sa server vráti, príde ďalší mail.',
      });
    }
  }

  // Raz týždenne zápis, aby GitHub nevypol plánovanú úlohu po 60 dňoch bez aktivity.
  const lastBeat = Date.parse(state.heartbeat || 0);
  if (!Number.isFinite(lastBeat) || now - lastBeat > HEARTBEAT_DAYS * 86_400_000) {
    state.heartbeat = now.toISOString();
  }

  const stateChanged = JSON.stringify(state) !== before;
  if (stateChanged) {
    await mkdir('state', { recursive: true });
    await writeFile(STATE, JSON.stringify(state, null, 2) + '\n');
  }
  if (notices.length) await writeFile(NOTIFY, JSON.stringify(notices, null, 2));

  const output = process.env.GITHUB_OUTPUT;
  if (output) {
    appendFileSync(output, `commit=${mirrorChanged || stateChanged}\n`);
    appendFileSync(output, `deploy=${mirrorChanged}\n`);
  }
  console.log(`zmena zálohy: ${mirrorChanged}, zmena stavu: ${stateChanged}, upozornenia: ${notices.length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
