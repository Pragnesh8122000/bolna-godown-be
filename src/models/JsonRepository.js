import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * JsonRepository: persistence over ONE JSON file that holds an array.
 *
 *  - Every mutating call runs inside a per-file async mutex (FIFO promise queue), so
 *    read-modify-write cycles never interleave, even under heavy concurrency.
 *  - Saves are atomic: write a temp file in the same directory, then rename() over the target.
 *  - Everything returned is a deep copy (structuredClone); mutating a returned object never
 *    changes repository state. To change data, call a mutating method.
 *  - Reads are served from an in-memory cache that is reloaded when the file's mtime changes,
 *    so hand-edits of the stub files are picked up without a restart.
 *
 * For operations that must change SEVERAL files consistently, use `withLocks` (below).
 */

/** Simple FIFO async mutex. `acquire()` resolves to a `release` function. */
class Mutex {
  #tail = Promise.resolve();

  acquire() {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const ready = this.#tail.then(() => release);
    this.#tail = this.#tail.then(() => held);
    return ready;
  }
}

/** Tracks which repositories the current async context holds (to fail fast instead of deadlocking). */
const heldLocks = new AsyncLocalStorage();

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

export class JsonRepository {
  #mutex = new Mutex();
  #cache = null;
  #mtimeMs = -1;

  /** @param {string} filePath absolute path of the JSON array file */
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.name = path.basename(this.filePath);
  }

  // ---------------------------------------------------------------- internals

  /** Current array (internal reference, never hand it out). Missing file => []. */
  async _load() {
    let stat;
    try {
      stat = await fs.stat(this.filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.#cache = [];
        this.#mtimeMs = -1;
        return this.#cache;
      }
      throw err;
    }
    if (this.#cache && stat.mtimeMs === this.#mtimeMs) return this.#cache;

    const raw = await fs.readFile(this.filePath, 'utf8');
    let parsed;
    try {
      parsed = raw.trim() === '' ? [] : JSON.parse(raw);
    } catch (err) {
      throw new Error(`Corrupt JSON in ${this.name}: ${err.message}`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${this.name} must contain a JSON array`);
    this.#cache = parsed;
    this.#mtimeMs = stat.mtimeMs;
    return this.#cache;
  }

  /** Atomically persist `items` (caller must hold the lock). */
  async _save(items) {
    if (!Array.isArray(items)) throw new TypeError(`${this.name}: can only save an array`);
    const data = clone(items);
    const dir = path.dirname(this.filePath);
    const tmp = path.join(dir, `.${this.name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    await fs.mkdir(dir, { recursive: true });
    try {
      await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      await fs.rename(tmp, this.filePath);
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
    this.#cache = data;
    try {
      this.#mtimeMs = (await fs.stat(this.filePath)).mtimeMs;
    } catch {
      this.#mtimeMs = -1;
    }
  }

  _assertNotHeld() {
    const held = heldLocks.getStore();
    if (held && held.has(this)) {
      throw new Error(
        `${this.name}: plain repository methods cannot be called inside withLocks() for a ` +
          'repository that the transaction already holds; use tx.read()/tx.write() instead.',
      );
    }
  }

  /** Acquire the raw lock. Used by withLocks; returns a release function. */
  _acquire() {
    return this.#mutex.acquire();
  }

  /** Run `fn` while holding this repository's lock. */
  async _locked(fn) {
    this._assertNotHeld();
    const release = await this.#mutex.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // ---------------------------------------------------------------- reads

  /** All items (deep copy). */
  async findAll() {
    this._assertNotHeld();
    return clone(await this._load());
  }

  /** Items matching `predicate(item)` (deep copies). */
  async find(predicate) {
    this._assertNotHeld();
    return clone((await this._load()).filter(predicate));
  }

  /** First item matching `predicate(item)` (deep copy) or null. */
  async findOne(predicate) {
    this._assertNotHeld();
    const found = (await this._load()).find(predicate);
    return found === undefined ? null : clone(found);
  }

  // ---------------------------------------------------------------- writes (all locked)

  /**
   * Append an item. `itemOrFn` may be an object, or `(items) => object` evaluated under the
   * lock — use the function form to derive sequential document numbers safely:
   *   await repo.insert((items) => ({ id: randomUUID(), po_number: nextDocumentNumber('PO', items, 'po_number'), ...rest }))
   * Returns a copy of the inserted item.
   */
  insert(itemOrFn) {
    return this._locked(async () => {
      const items = clone(await this._load());
      const item = typeof itemOrFn === 'function' ? await itemOrFn(clone(items)) : itemOrFn;
      if (item === null || typeof item !== 'object') {
        throw new TypeError(`${this.name}: insert() needs an object`);
      }
      items.push(clone(item));
      await this._save(items);
      return clone(item);
    });
  }

  /**
   * Update the FIRST item matching `predicate`.
   * `patchOrFn` is either a partial object (shallow-merged) or `(item) => newItem`
   * (the fn may also mutate `item` in place and return undefined).
   * Returns a copy of the updated item, or null when nothing matched (no write happens).
   */
  updateWhere(predicate, patchOrFn) {
    return this._locked(async () => {
      const items = clone(await this._load());
      const index = items.findIndex(predicate);
      if (index === -1) return null;
      const current = items[index];
      let next;
      if (typeof patchOrFn === 'function') {
        const returned = await patchOrFn(current);
        next = returned === undefined ? current : returned;
      } else {
        next = { ...current, ...patchOrFn };
      }
      items[index] = next;
      await this._save(items);
      return clone(next);
    });
  }

  /** Remove every item matching `predicate`. Returns copies of the removed items ([] = no write). */
  removeWhere(predicate) {
    return this._locked(async () => {
      const items = clone(await this._load());
      const removed = [];
      const kept = [];
      for (const item of items) (predicate(item) ? removed : kept).push(item);
      if (removed.length > 0) await this._save(kept);
      return removed;
    });
  }

  /**
   * General read-modify-write under the lock. `fn(items)` receives a private copy and may:
   *   - mutate it in place and return undefined        -> mutated array is saved, mutate() returns it
   *   - return a new array                             -> that array is saved, mutate() returns it
   *   - return `{ items, result }`                     -> `items` is saved, mutate() returns `result`
   * If `fn` throws, nothing is saved and the error propagates.
   */
  mutate(fn) {
    return this._locked(async () => {
      const items = clone(await this._load());
      const returned = await fn(items);
      if (returned === undefined) {
        await this._save(items);
        return clone(items);
      }
      if (Array.isArray(returned)) {
        await this._save(returned);
        return clone(returned);
      }
      if (returned && typeof returned === 'object' && Array.isArray(returned.items)) {
        await this._save(returned.items);
        return clone(returned.result);
      }
      throw new TypeError(`${this.name}: mutate() fn must return undefined, an array, or { items, result }`);
    });
  }
}

/**
 * withLocks(repos, fn) — multi-file transaction.
 *
 * Acquires the locks of every repository in `repos` in a deterministic order (sorted by file
 * name, then full path) so two transactions over overlapping repos can never deadlock each
 * other, then runs `fn(tx)`:
 *
 *   tx.read(repo)         -> Promise<array>  deep copy of that repo's items (reflects any
 *                                            earlier tx.write in this same transaction)
 *   tx.write(repo, items) -> stages `items` as the new full content of `repo`
 *
 * Staged writes are flushed (each atomically) ONLY if `fn` resolves. If `fn` throws, nothing is
 * written and the error propagates. withLocks resolves to whatever `fn` returned.
 *
 * Example (invoice finalize: decrement stock + record SALE movements + mark invoice FINAL):
 *
 *   const result = await withLocks([InventoryModel, StockMovementModel, InvoiceModel], async (tx) => {
 *     const inventory = await tx.read(InventoryModel);
 *     const movements = await tx.read(StockMovementModel);
 *     const invoices  = await tx.read(InvoiceModel);
 *     // ...validate, throw badRequest(...) to abort with no writes...
 *     tx.write(InventoryModel, inventory);
 *     tx.write(StockMovementModel, movements);
 *     tx.write(InvoiceModel, invoices);
 *     return finalizedInvoice;
 *   });
 *
 * RULES:
 *  - Only tx.read / tx.write the repos you listed; using any other repo through tx throws.
 *  - Do NOT call plain methods (findAll, insert, mutate, ...) of a repo that this transaction
 *    holds from inside `fn` — it would deadlock, so it throws an Error immediately instead.
 *    Plain methods of repos NOT in the list are fine (e.g. logging a metric).
 *  - Do not nest withLocks over the same repos (also detected and rejected).
 *  - Plain repo methods called outside withLocks simply queue behind the transaction.
 *  - Staged writes are flushed in the order tx.write() was first called for each repo. Write
 *    child tables (invoice_items) before their parent (invoices) so a lock-free reader that sees
 *    the parent row always finds its lines.
 *  - Flushing several files is not atomic across files: if the disk fails mid-flush some files
 *    may be written. Acceptable for this JSON-file store.
 */
export async function withLocks(repos, fn) {
  const unique = [...new Set(repos)];
  for (const repo of unique) {
    if (!(repo instanceof JsonRepository)) throw new TypeError('withLocks: every entry must be a JsonRepository');
  }
  const held = heldLocks.getStore();
  if (held && unique.some((r) => held.has(r))) {
    throw new Error('withLocks: nested transaction over a repository that is already locked');
  }
  unique.sort((a, b) => a.name.localeCompare(b.name) || a.filePath.localeCompare(b.filePath));

  const releases = [];
  try {
    for (const repo of unique) releases.push(await repo._acquire());

    const lockedSet = new Set([...(held ?? []), ...unique]);
    const staged = new Map();
    const assertLocked = (repo) => {
      if (!unique.includes(repo)) {
        throw new Error(`withLocks: ${repo?.name ?? 'repository'} was not included in this transaction`);
      }
    };

    const tx = {
      async read(repo) {
        assertLocked(repo);
        if (staged.has(repo)) return clone(staged.get(repo));
        return clone(await repo._load());
      },
      write(repo, items) {
        assertLocked(repo);
        if (!Array.isArray(items)) throw new TypeError(`withLocks: tx.write(${repo.name}) needs an array`);
        staged.set(repo, clone(items));
      },
    };

    const result = await heldLocks.run(lockedSet, () => fn(tx));

    for (const [repo, items] of staged) await repo._save(items);
    return result;
  } finally {
    for (const release of releases.reverse()) release();
  }
}

export default JsonRepository;
