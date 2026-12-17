// The `background_tabs` setting (`keystand settings set background_tabs on`; docs/settings.md#background_tabs): whether a
// Playwright run works in background tabs. Off unless the global ~/.keystand/config.json says true: by default a run works
// in the foreground, because hidden tabs made runs about 4x slower and many steps fail. It approves nothing.
const home = () => Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")}/.keystand`;

export function backgroundTabs(dir: string = home()): boolean {
  try {
    return JSON.parse(Deno.readTextFileSync(`${dir}/config.json`))?.background_tabs === true;
  } catch {
    return false;
  }
}
