// What plugin.js uses of the browser API for plugins (CrossPoint's src/network/html/js/plugin-host.js).
interface PluginApi {
  dir: string
  pluginFile(file: string): string
  writeFile(path: string, base64: string): Promise<unknown>
  fetchToSd(url: string, dest: string, headers: Record<string, string>): Promise<unknown>
}

declare const CrossPoint: {
  registerPlugin(render: (container: HTMLElement, api: PluginApi) => void): void
}

// The server's answer to what the card shows. A row it leaves out isn't there.
interface CardRow {
  title: string
  text: string
  busy: string
  failed: string
}

interface Card {
  locale: string
  signIn: string
  offline: string
  sleep?: CardRow & { on: string; off: string; done: string; doneOutside: string; stopped: string; plugin: string }
  history?: CardRow & {
    send: string
    added: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }
    nothing: string
    open: string
    empty: string
  }
}
