// CodeMirror 6 editor for Mindlink notes (issue #60).
// Exposed as window.MindlinkCM.create(options). Themed through the interface's
// CSS custom properties so dark / deep field / paper all work.
import { EditorView, ViewPlugin, Decoration, MatchDecorator } from "@codemirror/view";
import { EditorState, Compartment, Prec } from "@codemirror/state";
import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { vim } from "@replit/codemirror-vim";

const WIKI = /\[\[([^\]\n|#\\]+)(?:#[^\]|\n]*)?(?:\\?\|[^\]\n]*)?\]\]/g;
const wikiMatcher = new MatchDecorator({
  regexp: WIKI,
  decoration: (m) => Decoration.mark({ class: "cm-wikilink", attributes: { "data-target": m[1].trim(), title: "Ctrl/Cmd+click to open" } }),
});
const wikiPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) { this.deco = wikiMatcher.createDeco(view); }
    update(u) { this.deco = wikiMatcher.updateDeco(u, this.deco); }
  },
  { decorations: (v) => v.deco }
);

const highlight = HighlightStyle.define([
  { tag: t.heading, color: "var(--accent)", fontWeight: "700" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.link, color: "var(--accent)" },
  { tag: t.url, color: "var(--text-dim)" },
  { tag: [t.monospace, t.processingInstruction], color: "var(--text-dim)" },
  { tag: t.quote, color: "var(--text-dim)", fontStyle: "italic" },
  { tag: t.propertyName, color: "var(--accent)" },
  { tag: [t.string, t.number, t.bool, t.atom], color: "var(--text-dim)" },
  { tag: t.comment, color: "var(--text-faint)" },
  { tag: t.contentSeparator, color: "var(--text-faint)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--ink)", backgroundColor: "var(--panel2)", fontSize: "0.8125rem" },
  ".cm-scroller": { fontFamily: "'JetBrains Mono', monospace", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-faint)", border: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--accent-glow)" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused": { outline: "1px solid var(--accent-dim, var(--accent))" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { backgroundColor: "var(--accent-glow)" },
  ".cm-wikilink": { color: "var(--accent)", borderBottom: "1px dotted var(--accent)", cursor: "pointer" },
  ".cm-panels": { backgroundColor: "var(--panel2)", color: "var(--ink)" },
  ".cm-vim-panel": { fontFamily: "'JetBrains Mono', monospace", padding: "2px 8px" },
});

/**
 * @param {{parent: HTMLElement, doc: string, vim?: boolean,
 *          onWikilink?: (target: string) => void,
 *          onFiles?: (files: File[]) => void, onChange?: () => void}} o
 */
function create(o) {
  const vimSlot = new Compartment();
  const view = new EditorView({
    parent: o.parent,
    state: EditorState.create({
      doc: o.doc,
      extensions: [
        vimSlot.of(o.vim ? vim() : []),
        basicSetup, // line numbers, history, search/replace (Ctrl+F / Ctrl+H), brackets, ...
        yamlFrontmatter({ content: markdown() }), // YAML highlighted inside the --- fence
        EditorView.lineWrapping,
        wikiPlugin,
        Prec.high(syntaxHighlighting(highlight)),
        theme,
        EditorView.domEventHandlers({
          mousedown(e) {
            const el = e.target.closest?.(".cm-wikilink");
            if (el && (e.ctrlKey || e.metaKey) && o.onWikilink) { e.preventDefault(); o.onWikilink(el.dataset.target); return true; }
            return false;
          },
          dragover(e) { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); return true; } return false; },
          drop(e) {
            if (e.dataTransfer?.files?.length && o.onFiles) { e.preventDefault(); o.onFiles([...e.dataTransfer.files]); return true; }
            return false;
          },
          paste(e) {
            const files = [...(e.clipboardData?.files ?? [])];
            if (files.length && o.onFiles) { e.preventDefault(); o.onFiles(files); return true; }
            return false;
          },
        }),
        EditorView.updateListener.of((u) => { if (u.docChanged) o.onChange?.(); }),
      ],
    }),
  });
  return {
    view,
    getValue: () => view.state.doc.toString(),
    insertAtCursor(text) {
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true });
    },
    setVim(on) { view.dispatch({ effects: vimSlot.reconfigure(on ? vim() : []) }); },
    focus: () => view.focus(),
    scroller: view.scrollDOM,
    destroy: () => view.destroy(),
  };
}

export { create };
