// watcher.js — Chokidar-based filesystem watcher for auto-sync.
//
// Watches the vault directory recursively, batches rapid changes into a
// single sync() call, and ignores engine-internal paths (same skip list
// as vault/walk.js).
import chokidar from "chokidar";
import path from "node:path";
import { HARD_SKIP_DIRS } from "./vault/walk.js";

const DEBOUNCE_MS = 500;

export class Watcher {
  #vaultPath;
  #syncFn;
  #timer = null;
  #pending = new Set();
  #watcher = null;
  #running = false;

  /**
   * @param {string} vaultPath
   * @param {() => Promise<void>} syncFn — called with debounced batch
   */
  constructor(vaultPath, syncFn) {
    this.#vaultPath = vaultPath;
    this.#syncFn = syncFn;
  }

  get running() { return this.#running; }

  /** Build chokidar ignore rules from HARD_SKIP_DIRS plus dotfiles. */
  #ignored() {
    return [
      // Absolute paths for each hard-skip directory
      ...Array.from(HARD_SKIP_DIRS, (d) => path.join(this.#vaultPath, d, "**")),
      // Dotfiles/dotdirs at any depth (internal engine files, .trash, etc)
      /(^|[/\\])\..+/,
    ];
  }

  /**
   * Start the watcher. Returns this for chaining.
   * Idempotent — safe to call multiple times.
   */
  start() {
    if (this.#running) return this;
    this.#running = true;

    this.#watcher = chokidar.watch(this.#vaultPath, {
      ignored: this.#ignored(),
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
    });

    this.#watcher.on("all", (_event, filePath) => {
      if (!this.#running) return;
      this.#pending.add(filePath);
      this.#debouncedSync();
    });

    return this;
  }

  /** Stop the watcher. Safe to call multiple times. */
  stop() {
    this.#running = false;
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending.clear();
    if (this.#watcher) {
      this.#watcher.close();
      this.#watcher = null;
    }
  }

  /** Debounce: collect pending paths for DEBOUNCE_MS, then sync once. */
  #debouncedSync() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(async () => {
      this.#timer = null;
      if (!this.#running) return;
      try {
        await this.#syncFn();
      } catch (err) {
        console.error("[watcher] sync failed:", err.message);
      }
    }, DEBOUNCE_MS);
  }
}
