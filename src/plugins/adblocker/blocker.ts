// Used for caching
import path from 'node:path';
import fs, { promises } from 'node:fs';
import crypto from 'node:crypto';

import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { app, net } from 'electron';

const DEFAULT_SOURCES = [
  'https://raw.githubusercontent.com/kbinani/adblock-youtube-ads/master/signed.txt',
  // UBlock Origin
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/filters.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/quick-fixes.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/unbreak.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/filters-2020.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/filters-2021.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/filters-2022.txt',
  'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/filters-2023.txt',
  // Fanboy Annoyances
  'https://secure.fanboy.co.nz/fanboy-annoyance_ubo.txt',
  // AdGuard
  'https://filters.adtidy.org/extension/ublock/filters/122_optimized.txt',
];

let blocker: ElectronBlocker | undefined;

const getCacheDirectory = () => {
  const cacheDirectory = path.join(app.getPath('userData'), 'adblock_cache');
  if (!fs.existsSync(cacheDirectory)) {
    fs.mkdirSync(cacheDirectory, { recursive: true });
  }
  return cacheDirectory;
};

/**
 * Fetches raw content from a list of URLs and returns a hash of the combined content.
 */
const fetchAndHashLists = async (urls: string[]): Promise<{ hash: string; contents: string[] }> => {
  const contents: string[] = [];
  for (const url of urls) {
    try {
      const response = await net.fetch(url);
      if (response.ok) {
        contents.push(await response.text());
      }
    } catch {
      // Skip failed URLs silently
    }
  }
  const combined = contents.join('\n');
  const hash = crypto.createHash('sha256').update(combined).digest('hex');
  return { hash, contents };
};

/**
 * Checks if filter lists have been updated remotely by comparing hashes.
 * Returns true if lists were updated.
 */
export const checkForFilterListUpdates = async (
  session: Electron.Session | undefined,
  cache: boolean,
  additionalBlockLists: string[],
  disableDefaultLists: boolean | unknown[],
  filterListRepos: string[],
): Promise<boolean> => {
  const cacheDirectory = getCacheDirectory();
  const hashFile = path.join(cacheDirectory, 'lists-hash.txt');

  const lists = buildListUrls(disableDefaultLists, additionalBlockLists, filterListRepos);

  try {
    const { hash } = await fetchAndHashLists(lists);

    // Check stored hash
    let storedHash = '';
    if (fs.existsSync(hashFile)) {
      storedHash = fs.readFileSync(hashFile, 'utf-8').trim();
    }

    if (hash !== storedHash) {
      console.log('[AdBlocker] Filter lists updated, rebuilding engine...');
      // Save new hash
      await promises.writeFile(hashFile, hash, 'utf-8');

      // Rebuild the engine with fresh lists
      if (session && blocker) {
        blocker.disableBlockingInSession(session);
      }
      blocker = undefined;

      await loadAdBlockerEngine(session, cache, additionalBlockLists, disableDefaultLists, filterListRepos);
      return true;
    }

    console.log('[AdBlocker] Filter lists are up to date.');
    return false;
  } catch (error) {
    console.error('[AdBlocker] Error checking for filter list updates:', error);
    return false;
  }
};

/**
 * Build final list of filter URLs from defaults + additionalBlockLists + filterListRepos.
 */
const buildListUrls = (
  disableDefaultLists: boolean | unknown[],
  additionalBlockLists: string[],
  filterListRepos: string[] = [],
): string[] => {
  const defaults =
    (disableDefaultLists && !Array.isArray(disableDefaultLists)) ||
    (Array.isArray(disableDefaultLists) && disableDefaultLists.length > 0)
      ? []
      : DEFAULT_SOURCES;

  return [...defaults, ...additionalBlockLists, ...filterListRepos];
};

export const loadAdBlockerEngine = async (
  session: Electron.Session | undefined = undefined,
  cache: boolean = true,
  additionalBlockLists: string[] = [],
  disableDefaultLists: boolean | unknown[] = false,
  filterListRepos: string[] = [],
) => {
  const cacheDirectory = getCacheDirectory();

  // Only use cache if no additional blocklists are passed
  const cachingOptions =
    cache && additionalBlockLists.length === 0 && filterListRepos.length === 0
      ? {
          path: path.join(cacheDirectory, 'adblocker-engine.bin'),
          read: promises.readFile,
          write: promises.writeFile,
        }
      : undefined;

  const lists = buildListUrls(disableDefaultLists, additionalBlockLists, filterListRepos);

  try {
    blocker = await ElectronBlocker.fromLists(
      (url: string) => net.fetch(url),
      lists,
      {
        enableCompression: true,
        // When generating the engine for caching, do not load network filters
        // So that enhancing the session works as expected
        // Allowing to define multiple webRequest listeners
        loadNetworkFilters: session !== undefined,
      },
      cachingOptions,
    );
    if (session) {
      blocker.enableBlockingInSession(session);
    }
  } catch (error) {
    console.error('Error loading adBlocker engine', error);
  }
};

export const unloadAdBlockerEngine = (session: Electron.Session) => {
  if (blocker) {
    blocker.disableBlockingInSession(session);
  }
};

export const isBlockerEnabled = (session: Electron.Session) =>
  blocker !== undefined && blocker.isBlockingEnabled(session);
