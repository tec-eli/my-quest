// Persistence: a single human-readable JSON file in the data folder.
import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 1;

export function createStore(dir) {
  const file = path.join(dir, 'collections.json');
  let queue = Promise.resolve();

  async function load() {
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return { collections: [], warning: null };
      throw err;
    }
    try {
      const data = JSON.parse(text);
      if (!Array.isArray(data.collections)) throw new Error('unexpected format');
      return { collections: data.collections, warning: null };
    } catch {
      // Move the damaged file aside so the next save does not overwrite it.
      const backup = path.join(dir, `collections.corrupt-${Date.now()}.json`);
      await fs.rename(file, backup);
      return {
        collections: [],
        warning: `Could not read the collections file. A copy was kept at ${backup}`,
      };
    }
  }

  async function write(collections) {
    await fs.mkdir(dir, { recursive: true });
    // Write to a temp file and rename: an interrupted save cannot corrupt the data.
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: VERSION, collections }, null, 2), 'utf8');
    await fs.rename(tmp, file);
  }

  function save(collections) {
    const result = queue.then(() => write(collections));
    queue = result.catch(() => {});
    return result;
  }

  return { load, save, file };
}
