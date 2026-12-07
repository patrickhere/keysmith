const repo = 'https://github.com/patrickhere/keysmith'
const raw = 'https://raw.githubusercontent.com/patrickhere/keysmith/main'
const install = 'https://keysmith.hartforge.dev/install'
const text = 'text/plain; charset=utf-8'

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (request.method !== 'GET') return notFound()
    if (pathname === '/') {
      return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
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
  },
}

function notFound() {
  return new Response('not found\n', { status: 404, headers: { 'Content-Type': text } })
}

const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>keysmith</title>
  <style>
    :root { color-scheme: dark; background: #0d1117; color: #ece6d6; font: 1rem/1.5 system-ui, sans-serif; }
    main { max-width: 42rem; margin: clamp(2rem, 10vh, 6rem) auto; padding: 0 1.25rem; }
    h1 { font-size: 3rem; line-height: 1; margin: 0; }
    h2 { display: inline; font-size: 1rem; }
    section { margin-top: 1.5rem; }
    pre { border: 1px solid #414241; padding: .75rem; margin: .5rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    code { font-family: ui-monospace, monospace; }
    a, .selected h2 { color: #c9a227; }
    .selected pre { border-color: #c9a227; }
    button { margin-inline-start: .75rem; font: inherit; cursor: pointer; }
    footer { margin-top: 2rem; }
    footer a + a { margin-inline-start: 1rem; }
  </style>
</head>
<body>
  <main>
    <h1>keysmith</h1>
    <p>programs yubikey OTP slots so a touch types a login for you.</p>
    <section id="windows">
      <h2>windows</h2>
      <button type="button" hidden>copy</button>
      <pre><code>irm ${install} | iex</code></pre>
    </section>
    <section id="unix">
      <h2>mac and linux</h2>
      <button type="button" hidden>copy</button>
      <pre><code>curl -fsSL ${install} | sh</code></pre>
    </section>
    <footer><a href="${repo}">github</a><a href="${repo}/releases">releases</a></footer>
  </main>
  <script>
    const ua = navigator.userAgent
    const system = /Windows/.test(ua) ? 'windows' : /Macintosh|X11|Linux/.test(ua) ? 'unix' : ''
    if (system && !/Android|Mobile/.test(ua)) document.getElementById(system).classList.add('selected')
    if (navigator.clipboard) {
      for (const button of document.querySelectorAll('button')) {
        button.hidden = false
        button.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(button.parentElement.querySelector('code').textContent)
            button.textContent = 'copied'
          } catch {
            button.textContent = 'select and copy'
          }
        })
      }
    }
  </script>
</body>
</html>
`
