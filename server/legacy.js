// Books and settings from before skills were Agent Skills folders: the skills had shorter names and
// numbered versions. Names are changed once at start; a note's numbers are read as the hashes of the
// skill as it was converted, when they were the last numbers, and as old otherwise.

const RENAMED = { 'study-notes': 'docket-notebooks-study-notes', 'term-notes': 'docket-notebooks-term-notes', overview: 'docket-notebooks-overview', 'key-points': 'docket-notebooks-key-points' };

// The last numbered version of each skill (shared instructions, then each level) and its hashes at conversion.
const LAST = {
  'docket-notebooks-study-notes': { version: 4, levels: { section: 1, chunk: 1, combine: 2, book: 2 }, skill: '1c4967b713c8', hashes: { section: '4a11f4f082e4', chunk: '38ffecc37d7c', combine: '87f3bb84be32', book: '9e827376b760' } },
  'docket-notebooks-term-notes': { version: 1, levels: { section: 1, chunk: 1, combine: 2, book: 2 }, skill: '9dc6a75d4644', hashes: { section: '4a11f4f082e4', chunk: '38ffecc37d7c', combine: '87f3bb84be32', book: '9e827376b760' } },
  'docket-notebooks-overview': { version: 1, levels: { section: 1, chunk: 1, combine: 1, book: 1 }, skill: '4e049b799c6a', hashes: { section: '737d378b04ad', chunk: '4bf33c6ddedd', combine: '587401e30e44', book: 'ff29a04e0d98' } },
  'docket-notebooks-key-points': { version: 1, levels: { section: 1, chunk: 1, combine: 1, book: 1 }, skill: 'b970ead1ff26', hashes: { section: 'efd6c4793cc3', chunk: '4bf33c6ddedd', combine: '12ca3cdbdd1c', book: '976ba53e0543' } },
};

export const renamedSkill = (name) => RENAMED[name] || name;

/** Gives the methods in the settings and the books' methods the skills' new names. Running it again changes nothing. */
export function renameSkills(settings, books) {
  const s = settings.get();
  if (s.methods.some((m) => RENAMED[m.skill])) settings.save({ ...s, methods: s.methods.map((m) => ({ ...m, skill: renamedSkill(m.skill) })) });
  for (const { id } of books.list()) {
    const b = books.get(id);
    if (RENAMED[b?.method?.skill]) books.update(id, (book) => { book.method.skill = renamedSkill(book.method.skill); });
  }
}

/**
 * The hashes for a note written with numbered versions (skillVersion, levelVersion; a missing level
 * version was 1): those of the converted skill when the numbers were the last ones, 'old' otherwise.
 */
export function hashesFromVersions(skillName, kind, skillVersion, levelVersion = 1) {
  const last = LAST[renamedSkill(skillName)];
  if (!last || skillVersion == null) return { skillHash: null, levelHash: null };
  const current = skillVersion >= last.version && levelVersion >= last.levels[kind];
  return current ? { skillHash: last.skill, levelHash: last.hashes[kind] } : { skillHash: 'old', levelHash: 'old' };
}
