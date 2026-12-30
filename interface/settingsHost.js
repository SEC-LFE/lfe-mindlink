// settingsHost.js — owns the Settings page's sections so each one can redraw
// on its own. Before this, any change (hide a folder, save groups …) re-ran
// the whole page, wiping unsaved typing in every other section.
//
// No DOM knowledge beyond what a container and its children already offer:
//   body.appendChild(el), body.innerHTML = "", el.replaceWith(newEl)
// so it is testable in Node with small fakes (settingsHost.test.js).
//
//   const host = createSettingsHost(bodyEl);
//   const token = host.begin();                 // clears the page; a newer
//   await host.add(token, "provider", build);   //   begin() drops older adds
//   await host.reload("provider");              // rebuild just that section
//
// build({ fresh }) returns an Element (or null = "can't build right now").
// `fresh` is false during a full render (builders may share fetched data) and
// true on a reload (builders must refetch).

export function createSettingsHost(body) {
  let gen = 0;
  const slots = new Map(); // id -> { el, build, v }

  return {
    /** Start a full render: clear the page, invalidate anything in flight. */
    begin() {
      gen += 1;
      body.innerHTML = "";
      slots.clear();
      return gen;
    },

    /** Append a section to the render `token` belongs to. false = superseded or unbuildable. */
    async add(token, id, build) {
      const el = await build({ fresh: false });
      if (token !== gen || !el) return false;
      body.appendChild(el);
      slots.set(id, { el, build, v: 0 });
      return true;
    },

    /** Rebuild one section in place. false = not mounted, unbuildable, or superseded. */
    async reload(id) {
      const slot = slots.get(id);
      if (!slot) return false;
      const version = ++slot.v;
      const el = await slot.build({ fresh: true });
      if (!el || slots.get(id) !== slot || slot.v !== version) return false;
      slot.el.replaceWith(el);
      slot.el = el;
      return true;
    },

    /** Reload several sections; they rebuild in parallel and don't touch the rest. */
    reloadAll(ids) {
      return Promise.all(ids.map((id) => this.reload(id)));
    },

    has: (id) => slots.has(id),
    ids: () => [...slots.keys()],
  };
}
