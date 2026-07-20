// groupsController.js — the link-groups controller (issue #8).
//
// Owns every groups.md concern: the parsed-config cache + re-read, the raw
// file read/serialize, link-violation reporting, and per-note/folder group
// resolution + mutation. Engine delegates; no group policy lives in Engine.
import fs from "node:fs";
import path from "node:path";
import { GROUPS_FILE, parseGroups, resolveGroup, canLink, serializeGroups, groupsTemplate, buildGroupsMarkdown } from "./groups.js";
import { parseNote } from "./vault/noteIO.js";
import { listMarkdownFiles } from "./vault/walk.js";
import { setFrontmatterField } from "./vault/frontmatter.js";
import { appendBacklink } from "./vault/noteIO.js";
import { LINKMAP_FILE } from "./indexer.js";
import { absInsideVault, mutateExisting } from "./noteMutation.js";
export class Groups {
  constructor(ctx) {
    this.ctx = ctx;
    this._groupsCache = null; // { cfg, mtimeMs } | null
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /**
   * Parsed groups.md (built-in public/private/hidden defaults when the file
   * doesn't exist). Files are the source of truth, so this re-reads on every
   * call — but only when the file actually changed (mtime), else the cached
   * parse is returned. saveGroups() also clears the cache on write, so a
   * single sync()/operation parses groups.md at most once.
   */
  groupsConfig() {
    const abs = path.join(this.vaultPath, GROUPS_FILE);
    let mtimeMs = -1;
    try { mtimeMs = fs.statSync(abs).mtimeMs; } catch {}
    if (this._groupsCache && this._groupsCache.mtimeMs === mtimeMs) {
      return this._groupsCache.cfg;
    }
    let raw = "";
    try { raw = fs.readFileSync(abs, "utf-8"); } catch {}
    const cfg = parseGroups(raw);
    this._groupsCache = { cfg, mtimeMs };
    return cfg;
  }

  /** Config for the interface: raw file (template when missing) + parsed view. */
  getGroups() {
    const abs = path.join(this.vaultPath, GROUPS_FILE);
    const exists = fs.existsSync(abs);
    const raw = exists ? fs.readFileSync(abs, "utf-8") : groupsTemplate();
    return { file: GROUPS_FILE, exists, raw, ...serializeGroups(parseGroups(raw)) };
  }

  saveGroups(content) {
    if (typeof content !== "string" || !content.trim()) throw new Error("groups.md content must be a non-empty string");
    fs.writeFileSync(
      path.join(this.vaultPath, GROUPS_FILE),
      content.endsWith("\n") ? content : content + "\n",
      "utf-8"
    );
    // Drop the parsed cache so the next groupsConfig() re-reads the new file
    // (mtime validation would catch it too, but this is immediate + race-free).
    this._groupsCache = null;
    this.ctx.sync();
    return this.getGroups();
  }

  /**
   * Write groups.md from the structured form the interface's visual editor
   * sends ({groups, folderDefaults, rules} — same shape getGroups returns).
   * The file stays the source of truth; this just serializes the form to it.
   */
  saveGroupsConfig(structured) {
    return this.saveGroups(buildGroupsMarkdown(structured));
  }

  /**
   * Existing links (as indexed from the actual files) that the CURRENT rules
   * would forbid creating — e.g. a note linked while public, later moved to
   * a private group. Report-only: rules gate creation, they never strip
   * links from files, so cleaning these up is the user's call.
   */
  linkViolations() {
    this.ctx.sync(); // report against what's really in the files right now
    const cfg = this.groupsConfig();
    return this.db
      .prepare(
        `SELECT s.path AS source, COALESCE(s.grp, 'public') AS sourceGroup,
                t.path AS target, COALESCE(t.grp, 'public') AS targetGroup
           FROM links l
           JOIN notes s ON s.id = l.source_note_id
           JOIN notes t ON t.id = l.target_note_id
          WHERE s.path NOT IN (?, ?)
          ORDER BY s.path, t.path`
      )
      // linkmap.md/groups.md are config, not content — a rule that NAMES a
      // private target isn't a leak-carrying link. The master index is NOT
      // exempt: a listing there is a real link worth surfacing.
      .all(LINKMAP_FILE, GROUPS_FILE)
      .filter((r) => !canLink(cfg, r.sourceGroup, r.targetGroup));
  }

  /** A note's group, straight from its file + groups.md (index not needed). */
  noteGroup(relPath, config = this.groupsConfig()) {
    let fmGroup = null;
    try {
      ({ fmGroup } = parseNote(this.vaultPath, relPath));
    } catch {}
    return resolveGroup(config, relPath, fmGroup);
  }

  /**
   * Set (or clear) the link group of an EXISTING note. Like setTags, only the
   * `group:` frontmatter entry is rewritten — the rest of the block is kept
   * verbatim. An empty/null group removes the entry, so the note falls back
   * to its folder default from groups.md (else public).
   */
  setGroup(relPath, group) {
    return mutateExisting(this.ctx, relPath, () => {
      const clean = typeof group === "string" ? group.trim().toLowerCase() : "";
      if (clean && !/^[a-z0-9][\w-]*$/.test(clean)) {
        throw new Error(`Invalid group name: ${group} (letters/digits/dashes/underscores, starting with a letter or digit)`);
      }
      const { changed } = setFrontmatterField(this.vaultPath, relPath, "group", clean);
      return { path: relPath, group: this.noteGroup(relPath), fmGroup: clean || null, changed };
    });
  }

  /**
   * Point a whole folder (and everything under it) at one group by upserting
   * its folder default in groups.md; an empty group removes the default so
   * the folder falls back to parent defaults / public. Subfolders inherit
   * automatically (deepest match wins). Per-note `group:` frontmatter still
   * beats the default, so notes carrying a different override are returned;
   * pass clearOverrides to strip those lines and make the subtree uniform.
   */
  setFolderGroup(folder, group, { clearOverrides = false } = {}) {
    const rel = String(folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    if (!rel) throw new Error("folder is required");
    if (!fs.existsSync(path.join(this.vaultPath, rel))) throw new Error(`No such folder in vault: ${rel}`);
    const clean = typeof group === "string" ? group.trim().toLowerCase() : "";
    if (clean && !/^[a-z0-9][\w-]*$/.test(clean)) {
      throw new Error(`Invalid group name: ${group} (letters/digits/dashes/underscores, starting with a letter or digit)`);
    }

    const structured = serializeGroups(this.groupsConfig());
    structured.folderDefaults = structured.folderDefaults.filter((d) => d.folder !== rel);
    if (clean) {
      structured.folderDefaults.push({ folder: rel, group: clean });
      if (!structured.groups[clean]) structured.groups[clean] = []; // new names come into existence traitless
    }
    this.saveGroupsConfig(structured);

    // Notes beneath whose own frontmatter overrides the new default.
    const overrides = [];
    for (const p of listMarkdownFiles(this.vaultPath)) {
      if (!p.startsWith(rel + "/")) continue;
      try {
        const { fmGroup } = parseNote(this.vaultPath, p);
        if (fmGroup && fmGroup !== clean) overrides.push({ path: p, group: fmGroup });
      } catch {}
    }
    if (clearOverrides) for (const o of overrides) this.setGroup(o.path, "");
    return { folder: rel, group: clean || null, overrides, cleared: clearOverrides && overrides.length > 0 };
  }
  /**
   * Manually link two EXISTING notes, both directions ([[wikilink]] appended
   * to each file's Related line). An edit to existing content, so it applies
   * immediately — no queue (plan Section 4.3: "updating an existing link").
   * Link-group rules (groups.md) are checked per direction independently —
   * e.g. private -> public may be allowed while public -> private is not, in
   * which case only the allowed direction is written.
   */
  linkNotes(sourceRel, targetRel) {
    if (!absInsideVault(this.vaultPath, sourceRel)) throw new Error(`Path escapes the vault: ${sourceRel}`);
    if (!absInsideVault(this.vaultPath, targetRel)) throw new Error(`Path escapes the vault: ${targetRel}`);
    for (const p of [sourceRel, targetRel]) {
      if (!fs.existsSync(path.join(this.vaultPath, p))) throw new Error(`No such note in vault: ${p}`);
    }
    const cfg = this.groupsConfig();
    const sourceGroup = this.noteGroup(sourceRel, cfg);
    const targetGroup = this.noteGroup(targetRel, cfg);
    const forward = canLink(cfg, sourceGroup, targetGroup);
    const backward = canLink(cfg, targetGroup, sourceGroup);
    if (!forward && !backward) {
      throw new Error(
        `Link rules forbid ${sourceGroup} ↔ ${targetGroup} (${sourceRel} is ${sourceGroup}, ${targetRel} is ${targetGroup} — edit ${GROUPS_FILE} to allow it)`
      );
    }
    if (forward) appendBacklink(this.vaultPath, sourceRel, targetRel);
    if (backward) appendBacklink(this.vaultPath, targetRel, sourceRel);
    this.ctx.sync(); // picks the new wikilinks up into the links table
    return {
      source: sourceRel,
      target: targetRel,
      sourceGroup,
      targetGroup,
      directions: { forward, backward },
      partial: forward !== backward,
    };
  }

}
