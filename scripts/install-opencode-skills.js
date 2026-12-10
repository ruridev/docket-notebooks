#!/usr/bin/env node
// Installs the app's skills into the user's OpenCode as docket-notebooks-<name>: what Install in OpenCode in
// Settings › Skills does, with the same record (data/skills-installed.json), so the settings page knows these
// copies. Copies nobody has edited get the new version; an edited copy is kept.

import path from 'node:path';
import { DATA_DIR, ROOT, agentHomes } from '../server/paths.js';
import { Skills } from '../server/skills.js';

const skills = new Skills({
  appDir: path.join(ROOT, 'skills'), dataDir: path.join(DATA_DIR, 'skills'), places: agentHomes(),
  installedFile: path.join(DATA_DIR, 'skills-installed.json'),
});

if (!skills.available('opencode')) {
  console.error(`OpenCode's config folder is not there: ${skills.places.opencode}`);
  process.exit(1);
}
const { installed, updated, kept } = skills.install('opencode');
const where = skills.installRoot('opencode');
if (installed.length + updated.length + kept.length === 0) console.log(`All ${skills.appSkills().length} docket-notebooks skills in ${where} are already up to date.`);
else console.log(`docket-notebooks skills in ${where}: ${installed.length} installed, ${updated.length} updated, ${kept.length} kept`);
if (kept.length) console.log(`Kept as you changed them: ${kept.join(', ')}. Settings › Skills can install the app's version next to them.`);
