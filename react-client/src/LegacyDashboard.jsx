import { useEffect, useState } from 'react'

function extractPage(source) {
  const bodyMatch = source.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)
  if (!bodyMatch) {
    throw new Error('Could not find the dashboard page body.')
  }

  const scripts = Array.from(source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi))
    .map(([, attributes, code]) => {
      const src = attributes.match(/\bsrc=["']([^"']+)["']/i)?.[1]
      return src ? { src } : { code }
    })
  const styles = Array.from(source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi))
    .map(([, css]) => css)
  const stylesheets = Array.from(source.matchAll(/<link\b([^>]*\brel=["']stylesheet["'][^>]*)>/gi))
    .map(([, attributes]) => attributes.match(/\bhref=["']([^"']+)["']/i)?.[1])
    .filter((href) => href && href !== '/style.css')

  return {
    markup: bodyMatch[1].replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ''),
    scripts,
    styles,
    stylesheets,
  }
}

function loadStylesheet(href) {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.onload = resolve
    link.onerror = () => reject(new Error(`Could not load stylesheet: ${href}`))
    document.head.append(link)
  })
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = resolve
    script.onerror = () => reject(new Error(`Could not load dashboard dependency: ${src}`))
    document.body.append(script)
  })
}

function LegacyDashboard({ page, source, bodyClassName, title, onBeforeScripts }) {
  const [pageData] = useState(() => extractPage(source))
  const [startupError, setStartupError] = useState('')

  useEffect(() => {
    let active = true
    const injectedStyles = []
    let cleanupScriptBridge = () => {}
    document.title = title
    document.body.classList.add(bodyClassName)

    async function initialize() {
      try {
        for (const css of pageData.styles) {
          const style = document.createElement('style')
          style.textContent = css
          document.head.append(style)
          injectedStyles.push(style)
        }
        for (const href of pageData.stylesheets) {
          await loadStylesheet(href)
          const link = document.head.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`)
          if (link) injectedStyles.push(link)
        }
        if (!active) return
        cleanupScriptBridge = onBeforeScripts?.() || (() => {})
        for (const script of pageData.scripts) {
          if (!active) return
          if (script.src) {
            await loadScript(script.src)
          } else {
            new Function(script.code)()
          }
        }
      } catch (error) {
        console.error(`${page} dashboard initialization failed:`, error)
        if (active) setStartupError(error.message)
      }
    }

    initialize()
    return () => {
      active = false
      cleanupScriptBridge()
      document.body.classList.remove(bodyClassName)
      injectedStyles.forEach((element) => element.remove())
    }
  }, [bodyClassName, onBeforeScripts, page, pageData, title])

  return (
    <>
      {startupError && (
        <p className="status-text" role="alert">
          Could not initialize the {page} dashboard: {startupError}
        </p>
      )}
      <div dangerouslySetInnerHTML={{ __html: pageData.markup }} />
    </>
  )
}

export default LegacyDashboard
