// The card on the reader's Plugins web page. The server says what it shows, and without an answer it's hidden.
// Scripts here reach the whole SD card, so put text in with textContent, never innerHTML.
CrossPoint.registerPlugin((container, api) => {
  const SERVER = 'https://almanac.im'
  const ASK = `${SERVER}/api/card?build=500`
  const PICTURE = 'https://img.almanac.im/sleep.bmp?auto=1&build=500'

  // CrossPoint 2.0 can't run the rest.
  if ('_pending' in CrossPoint) {
    container.remove()
    return
  }

  /** @type {Card} */
  let card
  // The reader's model, such as X3.
  let device = ''

  // An error with a text for the person.
  class Notice extends Error {}

  /** @param {string} path */
  const download = (path) => fetch(`/download?path=${encodeURIComponent(path)}`, { cache: 'no-store' })

  /** Null when the file isn't there. @param {string} path */
  async function read(path) {
    const res = await download(path)
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`${path}: ${res.status}`)
    return res.text()
  }

  /** @param {string} path */
  const remove = (path) => fetch('/delete', { method: 'POST', body: new URLSearchParams({ path }) })

  // The reader's key from sign-in.
  async function readKey() {
    const file = await read(`${api.dir}/token.json`)
    const key = file && JSON.parse(file).token
    if (!key) throw new Notice(card.signIn)
    return key
  }

  // --- Stats on the sleep screen ---
  // A second plugin folder downloads the picture, so one that fails never holds back the sessions.
  const HELPER = '/.plugins/almanac-sleep'
  const SLEEP_BMP = '/sleep.bmp'
  // The sleep screens that show it, the second one only outside a book.
  const CUSTOM = 2
  const COVER_CUSTOM = 4

  async function sleepScreen() {
    /** @type {{ key: string, value: number }[]} */
    const settings = await (await fetch('/api/settings?keys=sleepScreen')).json()
    const setting = settings.find(({ key }) => key === 'sleepScreen')
    if (!setting) throw new Error('No sleepScreen setting')
    return setting.value
  }

  /** @param {number} value */
  async function setSleepScreen(value) {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sleepScreen: value })
    })
    if (!res.ok) throw new Error(`sleepScreen: ${res.status}`)
  }

  /** Whether the picture shows only outside a book. @param {string} description */
  async function turnOn(description) {
    const headers = { Authorization: `Bearer ${await readKey()}` }
    const url = `${PICTURE}&device=${encodeURIComponent(device)}`
    // The picture first: when it can't be had, nothing else changes.
    await api.fetchToSd(url, SLEEP_BMP, headers).catch((error) => {
      const status = error.result?.status
      throw status === 401 ? new Notice(card.signIn) : status < 0 ? new Notice(card.offline) : error
    })
    const before = await sleepScreen()
    const change = before !== CUSTOM && before !== COVER_CUSTOM
    const helper = {
      title: 'Almanac: Sleep Screen',
      description,
      author: 'BART!',
      token: { file: `${api.dir}/token.json`, path: 'token' },
      events: {
        // No `connect`, so it never turns Wi-Fi on by itself.
        'reader.session': {
          download: { url, headers: { Authorization: 'Bearer {token}' }, dest: SLEEP_BMP }
        }
      },
      // The sleep screen to go back to.
      ...(change && { sleepScreen: before })
    }
    const bytes = new TextEncoder().encode(JSON.stringify(helper, null, 2))
    await api.writeFile(`${HELPER}/device.json`, btoa(String.fromCharCode(...bytes)))
    if (change) await setSleepScreen(CUSTOM)
    return before === COVER_CUSTOM
  }

  async function turnOff() {
    const file = await read(`${HELPER}/device.json`)
    // Already uninstalled on the reader.
    if (file === null) return
    const { sleepScreen: before } = JSON.parse(file)
    const res = await remove(`${HELPER}/device.json`)
    if (!res.ok) throw new Error(`${HELPER}/device.json: ${res.status}`)
    // The folder goes only once it's empty.
    await remove(`${HELPER}/events.jsonl`)
    await remove(HELPER)
    if (await isOurs()) await remove(SLEEP_BMP)
    if (before !== undefined && (await sleepScreen()) === CUSTOM) await setSleepScreen(before)
  }

  // Our picture is a BMP with 1 bit per pixel and its rows from the top down.
  async function isOurs() {
    const res = await download(SLEEP_BMP)
    if (!res.ok) return false
    const file = new DataView(await res.arrayBuffer())
    return file.byteLength > 30 && file.getInt32(22, true) < 0 && file.getUint16(28, true) === 1
  }

  // --- Reading history ---
  // CrossPoint 2.1 and later log every session. The server skips the ones it has.
  const LOG = '/.crosspoint/reading_sessions.jsonl'
  // The server takes so many sessions at once, and answers 429 when they come too fast.
  const BATCH = 200
  const RETRY_MS = 15_000
  const ATTEMPTS = 5

  /** @param {string} empty */
  async function readSessions(empty) {
    const log = (await read(LOG)) ?? ''
    const sessions = log.split('\n').flatMap((line) => {
      try {
        const { doc, start, secs, from, to, path } = JSON.parse(line)
        if (!path) return []
        return [{ start_time: start, duration_s: secs, document: doc, book: path, from_bp: from, to_bp: to }]
      } catch {
        // A line cut short by a power loss.
        return []
      }
    })
    if (!sessions.length) throw new Notice(empty)
    return sessions
  }

  /** How many of the sessions were new. @param {string} key @param {object[]} sessions */
  async function sendBatch(key, sessions) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${SERVER}/api/import`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessions })
      }).catch(() => {
        throw new Notice(card.offline)
      })
      if (res.ok) return (await res.json()).added
      if (res.status === 401) throw new Notice(card.signIn)
      if (res.status !== 429 || attempt === ATTEMPTS) throw new Error(`import: ${res.status}`)
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }

  /** @param {string} empty */
  async function sendHistory(empty) {
    const key = await readKey()
    const sessions = await readSessions(empty)
    let added = 0
    for (let i = 0; i < sessions.length; i += BATCH) added += await sendBatch(key, sessions.slice(i, i + BATCH))
    return added
  }

  // --- The card ---

  /** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string} text @param {string} [className] */
  const element = (tag, text, className = '') =>
    Object.assign(document.createElement(tag), { textContent: text, className })

  /** @param {CardRow} row @param {HTMLElement} line @param {HTMLInputElement | HTMLButtonElement} control @param {() => Promise<(string | Node)[]>} action */
  function addRow(row, line, control, action) {
    const status = element('p', '')
    status.setAttribute('role', 'status')
    /** @param {(string | Node)[]} message */
    const say = (...message) => {
      status.replaceChildren(...message)
      status.style.margin = message.length ? '0 0 12px' : '0'
    }
    say()
    container.append(line, status)

    control.addEventListener('click', async () => {
      control.disabled = true
      say(row.busy)
      try {
        say(...(await action()))
      } catch (error) {
        if (!(error instanceof Notice)) console.error('Almanac:', error)
        say(error instanceof Notice ? error.message : row.failed)
      } finally {
        control.disabled = false
      }
    })
  }

  async function show() {
    const { locale, sleep, history } = card
    if (!sleep && !history) return
    const on = sleep !== undefined && (await read(`${HELPER}/device.json`)) !== null
    shown = true
    container.replaceChildren(element('h2', 'Almanac: Reading Stats'))

    if (sleep) {
      // The classes are CrossPoint's own, and the switch is the one on its Settings page.
      const toggle = Object.assign(element('input', ''), { type: 'checkbox', checked: on })
      toggle.setAttribute('aria-label', sleep.title)
      const control = element('label', '', 'toggle-switch')
      control.append(toggle, element('span', '', 'toggle-slider'))
      const text = element('p', sleep.text)
      text.style.cssText = 'margin: 4px 0 0; font-weight: 400'
      const note = element('p', sleep.note)
      note.style.cssText = 'margin: 4px 0 0; font-weight: 400; font-size: 0.85em; color: var(--muted-color)'
      const name = element('div', sleep.title, 'setting-name')
      name.style.flex = '1'
      name.append(text, note)
      const line = element('div', '', 'setting-row')
      line.style.cssText = 'display: flex; align-items: flex-start; border-bottom: none'
      line.append(name, control)
      addRow(sleep, line, toggle, async () => {
        try {
          if (toggle.checked) return [(await turnOn(sleep.plugin)) ? sleep.doneOutside : sleep.done]
          await turnOff()
          return [sleep.stopped]
        } catch (error) {
          toggle.checked = !toggle.checked
          throw error
        }
      })
    }

    if (history) {
      // A button that looks like a link.
      const button = element('button', history.send)
      button.style.cssText =
        'padding: 0; border: 0; background: none; color: var(--accent-color); font: inherit; font-weight: 600; text-align: left; text-decoration: underline'
      const line = element('p', `${history.text} `)
      line.style.cssText = 'margin: 16px 0 8px; color: var(--label-color)'
      line.append(button)
      addRow(history, line, button, async () => {
        const added = await sendHistory(history.empty)
        const form = history.added[new Intl.PluralRules(locale).select(added)] ?? history.added.other
        const result = added ? form.replace('{n}', new Intl.NumberFormat(locale).format(added)) : history.nothing
        const link = Object.assign(element('a', history.open), { href: SERVER, target: '_blank', rel: 'noopener' })
        link.style.color = 'var(--accent-color)'
        return [`${result} `, link]
      })
    }
  }

  let shown = false

  // What the page writes for a plugin without a card.
  async function showNothing() {
    const { title, version, author } = await (await fetch(api.pluginFile('manifest.json'))).json()
    if (shown) return
    container.replaceChildren(
      element('h2', title),
      element('p', `Version: ${version}`),
      element('p', `Author: ${author}`),
      element('p', 'No browser settings for this plugin.')
    )
  }

  async function ask() {
    const status = await (await fetch('/api/status')).json()
    device = status.device ?? ''
    const lang = navigator.languages.join()
    const query = new URLSearchParams({ family: status.firmwareFamily, firmware: status.version, device, lang })
    // /plugins?almanac=preview also shows what isn't launched yet.
    if (new URLSearchParams(location.search).get('almanac') === 'preview') query.set('preview', '1')
    const res = await fetch(`${ASK}&${query}`)
    if (!res.ok) return
    card = await res.json()
    await show()
  }

  showNothing().catch(() => {})
  // Without an answer the page stays as it is.
  ask().catch(() => {})
})
