const repo = 'https://github.com/patrickhere/keysmith'
const raw = 'https://raw.githubusercontent.com/patrickhere/keysmith/main'
const install = 'https://keysmith.hartforge.dev/install'
const text = 'text/plain; charset=utf-8'
const description = 'programs yubikey otp slots so a touch types a login. one command to install on windows, macOS and linux.'
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><g fill="#c9a227"><path fill-rule="evenodd" d="M72 16 H184 A24 24 0 0 1 208 40 V104 A24 24 0 0 1 184 128 H72 A24 24 0 0 1 48 104 V40 A24 24 0 0 1 72 16 Z M88 44 V100 H168 V44 Z"/><path d="M108 120 H148 V184 H190 A6 6 0 0 1 196 190 V238 A6 6 0 0 1 190 244 H114 A6 6 0 0 1 108 238 Z"/></g><path fill="#2a2a2e" d="M88 44 V100 H168 V44 Z"/><path fill="#c9a227" d="M94 50 H120 L142 72 L120 94 H94 L116 72 Z"/></svg>`

export default {
  async fetch(request) {
    if (request.method === 'HEAD') {
      const response = await get(request)
      response.body?.cancel().catch(() => {})
      return new Response(null, response)
    }
    return request.method === 'GET' ? get(request) : notFound()
  },
}

async function get(request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/') {
    return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  if (pathname === '/favicon.svg') {
    return new Response(favicon, {
      headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' },
    })
  }

  let file
  const headers = { 'Content-Type': text, 'X-Content-Type-Options': 'nosniff' }
  switch (pathname) {
    case '/install':
      file = /powershell/i.test(request.headers.get('User-Agent') || '') ? 'install.ps1' : 'install.sh'
      headers.Vary = 'User-Agent'
      break
    case '/install.ps1':
    case '/install.sh':
      file = pathname.slice(1)
      break
    default:
      return notFound()
  }

  const upstream = await fetch(`${raw}/${file}`).catch(() => null)
  if (upstream?.ok) {
    headers['Cache-Control'] = 'public, max-age=300'
    return new Response(upstream.body, { headers })
  }
  return new Response('# installer unavailable\n', { status: 502, headers })
}

function notFound() {
  return new Response('not found\n', { status: 404, headers: { 'Content-Type': text } })
}

function command(line) {
  return `<div class="command"><code>${line.split(' ').map(word => `<span>${word}</span>`).join(' ')}</code></div>`
}

const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>keysmith</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <meta name="theme-color" content="#0d1117">
  <meta name="description" content="${description}">
  <meta property="og:title" content="keysmith">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="https://keysmith.hartforge.dev/">
  <style>
    :root {
      --ground: #0d1117;
      --cream: #ece6d6;
      --brass: #c9a227;
      --iron: #2a2a2e;
      color-scheme: dark;
      background: var(--ground);
      color: var(--cream);
      font: 1rem/1.5 system-ui, sans-serif;
    }
    body { margin: 0; }
    main { max-width: 58rem; margin: clamp(2rem, 8vw, 7rem) auto; padding: 0 clamp(.75rem, 2vw, 1.25rem); }
    h1 { display: flex; align-items: center; gap: .375rem; margin: 0; font-size: 1.125rem; }
    header p { margin: .5rem 0 0; }
    .phone { margin: 1.5rem 0 0; color: var(--brass); }
    #commands { margin-top: clamp(1.5rem, 5vh, 3rem); }
    section + section { margin-top: 1.25rem; }
    h2 { margin: 0 0 .375rem; font-size: .875rem; font-weight: 600; }
    .command {
      box-sizing: border-box;
      display: block;
      width: 100%;
      min-height: 44px;
      padding: .875rem clamp(.25rem, 1.5vw, 1.25rem);
      background: var(--iron);
      color: inherit;
      border: 0;
      border-inline-start: 3px solid var(--brass);
      font: inherit;
      text-align: start;
    }
    code { font: clamp(.675rem, 2.85vw, 1.625rem)/1.4 ui-monospace, monospace; }
    code span { white-space: nowrap; }
    button.command { cursor: pointer; }
    .copy { display: block; margin-top: .375rem; color: var(--brass); font-size: .75rem; }
    button.command:hover .copy { text-decoration: underline; }
    .compact { display: flex; flex-wrap: wrap; align-items: center; column-gap: .625rem; }
    .compact h2 { margin: 0; font-weight: 400; }
    .compact .command { width: auto; max-width: 100%; padding: .375rem 0; background: none; border: 0; }
    .compact code { font-size: clamp(.625rem, 2.6vw, .8125rem); }
    .compact .copy { display: inline-block; margin: 0 0 0 .5rem; }
    #copy-status { min-height: 1.5em; color: var(--brass); font-size: .875rem; }
    footer { display: flex; gap: .75rem; margin-top: .75rem; border-top: 1px solid var(--iron); }
    footer a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 .25rem; color: var(--brass); }
    :focus-visible { outline: 2px solid var(--brass); outline-offset: 3px; }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="40" height="40" aria-hidden="true"><g fill="#c9a227"><path fill-rule="evenodd" d="M76 12 H180 A28 28 0 0 1 208 40 V104 A28 28 0 0 1 180 132 H76 A28 28 0 0 1 48 104 V40 A28 28 0 0 1 76 12 Z M84 36 A12 12 0 0 0 72 48 V96 A12 12 0 0 0 84 108 H172 A12 12 0 0 0 184 96 V48 A12 12 0 0 0 172 36 Z"/><path d="M111 124 H145 V190 H181 A8 8 0 0 1 189 198 V236 A8 8 0 0 1 181 244 H119 A8 8 0 0 1 111 236 Z"/></g><path fill="#2a2a2e" d="M84 36 A12 12 0 0 0 72 48 V96 A12 12 0 0 0 84 108 H172 A12 12 0 0 0 184 96 V48 A12 12 0 0 0 172 36 Z"/><path fill="#c9a227" d="M88 47 H113 L138 72 L113 97 H88 L113 72 Z"/></svg>
        keysmith
      </h1>
      <p>programs yubikey OTP slots so a touch types a login.</p>
    </header>
    <p class="phone" hidden>open this page on the laptop you're setting up</p>
    <div id="commands">
      <section id="windows">
        <h2>windows</h2>
        ${command(`irm ${install} | iex`)}
      </section>
      <section id="unix">
        <h2>mac or linux</h2>
        ${command(`curl -fsSL ${install} | sh`)}
      </section>
    </div>
    <div id="copy-status" role="status"></div>
    <footer><a href="${repo}">github</a><a href="${repo}/releases">releases</a></footer>
  </main>
  <script>
    const ua = navigator.userAgent
    const phone = /iPhone|Android/.test(ua)
    const tablet = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 0)
    const commands = document.getElementById('commands')
    const windows = document.getElementById('windows')
    const unix = document.getElementById('unix')
    if (phone) document.querySelector('.phone').hidden = false
    if (!phone && !tablet) {
      const primary = /Windows/.test(ua) ? windows : /Macintosh|X11|Linux/.test(ua) ? unix : null
      if (primary) {
        const other = primary === windows ? unix : windows
        commands.prepend(primary)
        other.classList.add('compact')
        const label = other.querySelector('h2')
        label.textContent = 'on ' + label.textContent + ' instead:'
      }
    }
    if (navigator.clipboard?.writeText) {
      const status = document.getElementById('copy-status')
      for (const section of commands.children) {
        const line = section.querySelector('.command')
        const code = line.querySelector('code')
        const os = section === windows ? 'windows' : 'mac or linux'
        const button = document.createElement('button')
        button.type = 'button'
        button.className = line.className
        button.setAttribute('aria-label', 'copy the ' + os + ' command')
        code.id = section.id + '-command'
        button.setAttribute('aria-describedby', code.id)
        const hint = document.createElement('span')
        hint.className = 'copy'
        hint.textContent = 'copy'
        hint.setAttribute('aria-hidden', 'true')
        line.replaceWith(button)
        button.append(code, hint)
        button.addEventListener('click', async () => {
          status.textContent = ''
          try {
            await navigator.clipboard.writeText(code.textContent)
            status.textContent = 'copied'
          } catch {
            line.append(code)
            button.replaceWith(line)
            line.tabIndex = -1
            line.focus()
            status.textContent = 'select and copy the command.'
          }
        })
      }
    }
  </script>
</body>
</html>
`
