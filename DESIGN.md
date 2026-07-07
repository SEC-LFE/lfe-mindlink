---
name: LFE Mindlink
description: Instrument-panel interface for an AI-assisted, self-linking knowledge vault
colors:
  # Paper & ink (reference: aicodingdictionary.com). Paper is the default
  # theme; "ink" is the same page inverted. Hairlines are the ink at low
  # alpha, never a third gray.
  paper-bg: "#F2F2F0"
  paper-panel: "#F2F2F0"
  paper-panel-raised: "#EAEAE8"
  paper-border: "rgba(26,26,25,0.16)"
  paper-border-soft: "rgba(26,26,25,0.10)"
  paper-text: "#1A1A19"
  paper-text-dim: "#4A4A48"
  paper-text-faint: "#6B6B68"
  paper-accent: "#0A0A0A"
  paper-accent-dim: "#454543"
  paper-warn: "#856234"
  ink-bg: "#1A1A19"
  ink-panel: "#201F1E"
  ink-panel-raised: "#262524"
  ink-border: "rgba(242,242,240,0.16)"
  ink-border-soft: "rgba(242,242,240,0.10)"
  ink-text: "#F2F2F0"
  ink-text-dim: "#ACACA8"
  ink-text-faint: "#8C8C88"
  ink-accent: "#F2F2F0"
  ink-accent-dim: "#C6C6C2"
  ink-warn: "#FFD23F"
  badge-ink: "#1A1508"
  shadow-veil: "rgba(0,0,0,0.45)"
  shadow-veil-soft: "rgba(0,0,0,0.35)"
  # Section colors (graph nodes by top-level folder + accent presets),
  # the reference dictionary's seven, in original order.
  section-1: "#4500B3"
  section-2: "#EB4347"
  section-3: "#9DD395"
  section-4: "#D3C2FE"
  section-5: "#0F7A6B"
  section-6: "#FFD23F"
  section-7: "#2D3DCF"
  deep-bg: "#070A10"
  deep-panel: "#0C1119"
  deep-panel-raised: "#131B28"
  deep-border: "#1E2A3A"
  deep-text: "#E9EFF6"
  deep-text-dim: "#96A5B8"
  deep-text-faint: "#7689A2"
  deep-accent-aurora: "#6FE3D2"
  deep-accent-dim: "#3E9C8E"
  deep-warn: "#D9A661"
  deep-drift-tint: "rgba(76,111,175,0.06)"
typography:
  title:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "0.8125rem"
    fontWeight: 600
    letterSpacing: "0.02em"
  body:
    fontFamily: "Helvetica Neue, Helvetica, Arial, Inter, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
  data:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "0.71875rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "0.625rem"
    fontWeight: 400
    letterSpacing: "0.06em"
rounded:
  micro: "2px"
  tiny: "4px"
  sm: "5px"
  md: "6px"
  lg: "8px"
  chip: "9px"
  panel: "10px"
  panel-deep: "12px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
components:
  button-action:
    backgroundColor: "transparent"
    textColor: "{colors.accent-teal}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
    typography: "{typography.data}"
  button-action-hover:
    backgroundColor: "rgba(95,191,179,0.14)"
    textColor: "{colors.accent-teal}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
  input-field:
    backgroundColor: "{colors.panel-raised}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "6px 8px"
    typography: "{typography.data}"
  chip-tag:
    backgroundColor: "transparent"
    textColor: "{colors.text-faint}"
    rounded: "{rounded.chip}"
    padding: "1px 8px"
  graph-node:
    backgroundColor: "{colors.panel-raised}"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.md}"
    padding: "6px 11px"
  graph-node-center:
    backgroundColor: "rgba(95,191,179,0.14)"
    textColor: "{colors.accent-teal}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
---

# Design System: LFE Mindlink

## 1. Overview

**Creative North Star: "The Instrument Panel"**

LFE Mindlink's interface is a precise, quiet cockpit for a personal knowledge vault: every readout is monospace, every light means something, nothing is decorative. It sits next to a terminal and a log viewer and belongs there (plan.md §8.2). The app has **two faces, one keystroke (`w`) apart**, sharing all DOM and state:

- **The cloud (immersive home, default)**: the vault as a 3D field, aicodingdictionary-style — depth-faded dots and threads drawn by a hand-rolled perspective renderer on one `<canvas>` (no libraries), tracked-uppercase DOM labels above it, drag-to-rotate / scroll-to-zoom / click-a-note, a slow idle drift (paused on interaction and focus, disabled under `prefers-reduced-motion`). Chrome floats in the corners: circular search / pending / chat / workbench buttons, brand + counts bottom-left, a hint pill bottom-center. Clicking a dot glides the camera to it and opens the **note card** — a definition-style panel anchored beside the dot (title, group/tag chips, rendered excerpt, linked to/from rows that refocus the cloud, `open in reader` / `ai edit` actions). Chat and approvals appear as a floating dock overlay (`c` / `a`).
- **The workbench** (`w`): topbar, a collapsible explorer sidebar (search, folder tree, tag chips), a center stage that switches between graph / reader / settings tabs, a chat/approvals dock, and a status bar. The graph stage hosts the *same* 3D cloud.

A command palette (`⌘K`) is the universal entry point in both faces; single-key shortcuts (`w g r s c a / e ?`) when not typing. The previous graph-first layout is preserved at `interface/classic.html`. The interface is honest about the disk: file paths, sync state, and pending-vs-applied status are always visible.

The system explicitly rejects consumer note-taking-app friendliness, SaaS dashboard chrome, magic-AI theatrics, and over-decorated dark modes (purple gradients, neon, glassmorphism-as-wallpaper). Controls are quiet and precise: near-invisible until needed, state carried by hairlines and accent tints, never heavy fills.

The identity ships in three switchable modes (Settings → theme, localStorage-persisted): **Dark** (canonical, near-black, desaturated teal), **Deep Field** (the evolved expression — richer blue-black depth, luminous aurora-teal, glow-as-state on the graph), and **Paper** (the printed expression — warm-gray paper #EAEAE8, near-black ink, hairlines mixed from the ink itself, pill geometry on interactive controls, 0.12em-tracked micro-labels, dot-grid canvas; inspired by aicodingdictionary.com's spec-sheet-on-paper look; stored as `light` in localStorage for compatibility). Plus four accent presets (teal / amber / violet / blue) that swap only the accent family. New UI must be built against the CSS custom properties (`--bg`, `--panel`, `--accent`, …), never hard-coded colors, so it works in all modes automatically.

**Key Characteristics:**
- Dense, small-type instrument readouts (10–13px) on tonal dark layers
- Monospace for every fact; Inter only for prose
- One accent, spent on state, links, and the AI's own turns
- Amber = pending/warning, exclusively
- Flat surfaces; the single floating panel and Deep Field's state-glow are the only depth

## 2. Colors

A restrained tonal ramp of cool near-blacks with one desaturated teal voice; amber is reserved for anything awaiting the user's judgment.

### Primary
- **Desaturated Teal** (#5FBFB3): the single accent. Active rail icons, selected nodes, wikilinks, the user's chat turns, primary action buttons (as text/border, never fill). Its dim sibling (#3A7A72) draws hover borders and "hot" graph edges; its 14%-alpha glow (`rgba(95,191,179,0.14)`) is the only accent background allowed.
- **Aurora Teal** (#6FE3D2, Deep Field only): the same voice, more luminous, paired with soft box-shadow halos on active nodes — glow conveys state, never decoration.

### Secondary
- **Pending Amber** (#C99A5B): exclusively signals "awaiting approval" (dashed node borders, queue badges) and offline/warning states. Never decorative. (#D9A661 in Deep Field.)

### Neutral
- **Void** (#0B0D0E): body/canvas background. Deep Field: #070A10 with faint aurora radial gradients.
- **Panel** (#14171A) / **Panel Raised** (#1A1E22): the two tonal layers above void — chrome (topbar, rail, side) and interactive surfaces (inputs, nodes, cards). Deep Field: #0C1119 / #131B28.
- **Border** (#262B2F) / **Border Soft** (#1E2225): 1px hairlines everywhere; soft for structure, regular for interactive edges. Deep Field: #1E2A3A / #15202E.
- **Text ramp**: primary #E7EBEC → dim #8A9298 (secondary copy, ~6:1) → faint #7E8790 (hints, placeholders, footnotes — AA-passing ≥4.5:1 on every layer, but still never body copy). Deep Field: #E9EFF6 / #96A5B8 / #7689A2. Paper: ink #1A1A19 / #4A4E4C / #5D615F.
- **Paper neutrals**: bg #EAEAE8 (paper) → panel #F2F2F0 → panel-raised #FBFBFA, with hairlines mixed from the ink (#C9C9C6 border, #DBDBD8 soft) rather than a cool gray — the surface reads as one printed material.
- **Paper accent family**: paper surfaces get their own AA-driven accent set — teal #2B7568 (dim #2F6A60), warn #856234, and per-preset overrides (amber #856234, violet #5F44BE, blue #2B639F); all ≥4.5:1 on every paper layer. A theme block must override the full accent family or none; the dark themes' luminous values sit at ~2:1 on light surfaces.

### Named Rules
**The One Lamp Rule.** The accent appears on at most ~10% of any screen. It marks state (active, selected, linked, AI-authored) and nothing else. If an element is accent-colored and not a state, it is wrong.

**The Amber Means Pending Rule.** Amber is a verdict light: pending approval, offline, violation. It is forbidden as a decorative warm tone. Pending is always dashed + amber — never color alone.

## 3. Typography

**Body Font:** Helvetica Neue (reference-site type; Helvetica → Arial → self-hosted Inter as offline fallbacks)
**Label/Mono Font:** JetBrains Mono (with monospace fallback)

All sizes are authored in rem (root 16px), so browser font-size preferences scale the whole UI; px equivalents below are at the default root.

**Character:** A hard functional boundary, not a decorative pairing: JetBrains Mono renders every fact (paths, names, states, labels, buttons, chat metadata), Inter renders running prose (chat bodies, note paragraphs). The contrast axis is mono-vs-grotesk, deliberately tight in size.

### Hierarchy
- **Title** (Mono 600, 13px, 0.02em): brand mark, center graph node, panel identity.
- **Body** (Inter 400, 13px, 1.5): chat messages and rendered note prose. Prose columns stay under ~70ch (the 340px/520px panels enforce this naturally).
- **Data** (Mono 400, 11.5–12.5px, 1.55): file cards, inputs, note rows, editors — the workhorse tier.
- **Label** (Mono 400, 10–11px, +0.06em, UPPERCASE): section labels (`THEME`, `AI PROVIDER`), message attribution, panel heads.

### Named Rules
**The Mono Boundary Rule.** If it names a file, a state, or a number, it is JetBrains Mono. If it is a sentence meant to be read, it is Inter. No third font, ever.

**The Tight Scale Rule.** The scale is deliberately compressed (10→15px); hierarchy is carried by case, weight, color tier, and the mono/sans boundary — not by size jumps. Do not introduce large display sizes inside the tool.

## 4. Elevation

Flat by default, depth by tone: the three-step neutral ramp (void → panel → panel-raised) does the layering work, separated by 1px hairlines. Exactly one class of surface floats — the slide-over panel (Notes/Search/Settings/Reader) over the graph canvas — and it alone casts a shadow. In Deep Field the floating panel additionally goes translucent with a 14px backdrop blur (purposeful: legibility over a busy canvas), and accent glows appear as box-shadows on *active* graph nodes only.

### Shadow Vocabulary
- **Panel float** (`box-shadow: 0 8px 30px rgba(0,0,0,0.45)`): the slide-over panel. Deep Field: `0 12px 40px rgba(2,6,12,0.6)` + `backdrop-filter: blur(14px)`.
- **Popover** (`box-shadow: 0 4px 14px rgba(0,0,0,0.35)`): tag-suggest dropdown and equivalents.
- **State glow** (Deep Field only, `0 0 14–18px var(--accent-glow)`): hovered/selected graph nodes and the brand dot. Glow is a state lamp, not ambience.

### Named Rules
**The Flat Cockpit Rule.** Resting surfaces never cast shadows. Depth appears only when something floats above the canvas or (in Deep Field) when a node is live under the cursor.

## 5. Components

Quiet and precise: controls are near-invisible until needed; state is shown by hairlines and accent tints, never heavy fills.

### Buttons
- **Shape:** compact, gently rounded (5px radius), mono 11px, 6px × 12px padding.
- **Primary ("action"/"approve"):** transparent background, 1px accent-dim border, accent text. Hover: accent-glow tint fill. Never a solid fill.
- **Quiet (secondary):** same geometry with neutral border and dim text; hover brightens text to primary.
- **Disabled:** 0.5–0.55 opacity, cursor default.

### Chips
- **Style:** pill (9px radius), transparent, 1px neutral border, mono 10.5px, faint text.
- **State:** hover/active → accent text + accent-dim border + accent-glow background (tag filters); group chips in warn color for `private`/`hidden`; dashed border = "add" affordance.

### Cards / Containers
- **Corner Style:** 8px (file cards), 10px (floating panel; 12px in Deep Field).
- **Background:** panel-raised on panel; previews recess to void.
- **Shadow Strategy:** none at rest (see Elevation); only the floating panel casts.
- **Border:** always 1px `border`; internal dividers 1px `border-soft`.
- **Internal Padding:** 10–12px.

### Inputs / Fields
- **Style:** panel-raised fill, 1px neutral border, 6px radius, mono 11.5–12px, text-primary.
- **Focus:** pointer focus shifts the border to accent-dim; keyboard focus (`:focus-visible`) additionally draws a 1px accent outline at 2px offset — the one universal focus treatment for every control in the app.
- **Placeholder:** text-faint (hints only — real guidance lives in visible hint lines below).

### Navigation
- **Stage tabs** (graph / reader / settings): mono lowercase with a Unicode glyph (◈ ▤ ⚙ — no icon font), 6px radius; active = accent-glow fill + accent text; single-key shortcuts mirror them.
- **Explorer tree**: roving-tabindex `role="tree"` with ▸/▾ disclosure, per-folder note counts, arrow-key navigation; active note takes the accent-glow row treatment.
- **Side tabs** (CHAT / APPROVALS): mono uppercase, 2px accent underline on active; amber count badge for pending items.
- **Command palette** (`⌘K`, native `<dialog>`): fuzzy note jump + every action, grouped under mono uppercase labels, ↑↓ + Enter; in Deep Field it takes the one sanctioned blur treatment.
- **Status bar** (30px): counts (pending turns amber when non-zero and jumps to approvals), active vault-root chip, key hints.
- **Zen chrome** (immersive face only): 36px circular hairline buttons floating in the corners (⌕ search top-left; pending count / › chat / ◧ workbench top-right — pending goes amber when non-zero), brand + live counts bottom-left, a pill hint bottom-center. All on translucent panel (`color-mix` 78%), no blur.

### Cloud Node (signature component)
The vault made visible, now in depth. Every note is a dot in 3D space, projected by the canvas renderer; size and ink scale with link degree (hubs read bigger and darker), opacity fades with camera distance. Labels are DOM `<button>`s in 0.08em-tracked uppercase mono (10px; hubs 11px; note titles, so folder indexes read as their folder) that follow their dot, scale gently with perspective, and cull entirely when too far (hubs, center, pending, hovered, and focused labels never cull); vaults past ~320 notes label only the strongest nodes. **Colors come from the live theme tokens**: paper draws ink dots over grain; dark/deep draw pale luminous points over void; Deep Field alone adds an aurora radial-gradient glow — on hover/center/focus only, glow is a state lamp. **Center/selected:** accent dot + accent 600 label. **Pending:** dashed amber ring + amber-tint fill + amber label — the approval queue rendered spatially; clicking one opens approvals. Edges are 1px threads (ink at 10–15% alpha by depth) until they touch the hovered/focused/center node, then accent-dim; pending edges are dashed amber. Keyboard: the cloud is one tab stop (roving tabindex on the center label), arrows move spatially in projected space, Enter opens the note card, Esc closes it and returns focus to the dot's label.

### Note Card
The dictionary "definition" panel: opens beside a clicked dot and follows it as the camera glides (ease-out-quart, 480ms; instant under reduced motion). Panel bg, 1px border, 10px radius (12px + the sanctioned blur in Deep Field; 12px + ink shadow and pill action buttons in Paper). Contents top-to-bottom: mono 600 title, faint path, group/tag chips, scrollable rendered excerpt (0.75rem prose), a `linked` section of →/← rows that refocus the cloud without leaving it, and an action row (`▤ open in reader` accent-bordered, `✦ ai edit` quiet). Wikilinks inside the excerpt refocus the cloud too — reading stays spatial until the user explicitly opens the reader.

## 6. Do's and Don'ts

### Do:
- **Do** build every new element on the CSS custom properties and verify it in all three modes (dark, deep field, paper) plus at least one non-teal accent preset. Paper additionally rounds interactive controls (inputs, buttons, mode chips, graph nodes) to the `pill` radius and tracks micro-labels at 0.12em — theme-scoped overrides at the end of the stylesheet, same pattern as Deep Field's atmosphere block.
- **Do** keep pending state dashed + amber everywhere (nodes, edges, badges) — shape and color together, never color alone.
- **Do** keep controls transparent with 1px borders; hover feedback is an accent-glow tint (`rgba(accent, 0.14)`), full stop.
- **Do** put every file path, state word, and count in JetBrains Mono; keep Inter for sentences.
- **Do** give any new animation a `prefers-reduced-motion: reduce` alternative (see the Deep Field sync pulse for the pattern).

### Don't:
- **Don't** style toward "consumer note-taking apps" (PRODUCT.md's anti-reference): no pastel rounded cards, no emoji-forward empty states, no onboarding confetti.
- **Don't** add "generic SaaS dashboard chrome": no hero metrics, no gradient CTAs, no marketing tone in the tool.
- **Don't** indulge "magic-AI theatrics": no sparkle iconography, no unexplained auto-effects; every AI action on disk stays inspectable in the queue or chat log.
- **Don't** build "over-decorated dark modes": no purple gradients, no neon, no glassmorphism-as-default. Blur exists in exactly one place (Deep Field's floating panel) and glow only on active states.
- **Don't** fill buttons solid, add colored side-stripe borders, use gradient text, or introduce a third typeface.
- **Don't** use `--text-faint` for body copy — it now passes AA (≥4.5:1) but it is the hint tier, for 10–11px labels, placeholders, and footnotes only. Body copy is `--text` or `--text-dim`.
- **Don't** override only part of a theme's token set. Dark accent values on light surfaces read at ~2:1; every theme block carries its full accent family (`--accent`, `--accent-dim`, `--accent-glow`, `--warn`).
