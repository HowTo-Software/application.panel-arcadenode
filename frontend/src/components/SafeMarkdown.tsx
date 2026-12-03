import { useState, type ReactNode } from 'react'
import { useI18n } from '@/i18n'

function toSafeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

/**
 * Renders the small subset of Markdown a support answer needs: paragraphs, headings, bullet and numbered lists,
 * quotes, fenced code with a copy button, **bold**, *italic*, `code` and http(s) links. Everything becomes React
 * elements, never HTML, so model output cannot inject markup or scripts.
 */
type Block =
  | { kind: 'code'; text: string; language: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'paragraph'; text: string }

function parse(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line)
    if (fence) {
      const code: string[] = []
      index += 1
      // An unfinished fence (the answer is still streaming) renders what has arrived so far.
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) { code.push(lines[index]); index += 1 }
      index += 1
      blocks.push({ kind: 'code', text: code.join('\n'), language: fence[1] })
      continue
    }
    if (!line.trim()) { index += 1; continue }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    if (heading) { blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] }); index += 1; continue }
    const bullet = /^\s*[-*+]\s+/
    const numbered = /^\s*\d+[.)]\s+/
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line)
      const pattern = ordered ? numbered : bullet
      const items: string[] = []
      while (index < lines.length && pattern.test(lines[index])) { items.push(lines[index].replace(pattern, '')); index += 1 }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) { quote.push(lines[index].replace(/^\s*>\s?/, '')); index += 1 }
      blocks.push({ kind: 'quote', text: quote.join(' ') })
      continue
    }
    const paragraph: string[] = []
    while (index < lines.length && lines[index].trim() && !/^\s*```/.test(lines[index]) && !/^(#{1,4})\s+/.test(lines[index]) &&
      !bullet.test(lines[index]) && !numbered.test(lines[index]) && !/^\s*>\s?/.test(lines[index])) {
      paragraph.push(lines[index]); index += 1
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
  }
  return blocks
}

const inline = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(inline)) {
    const start = match.index ?? 0
    if (start > last) nodes.push(text.slice(last, start))
    const token = match[0]
    if (match[1]) nodes.push(<code key={key++} className="rounded border border-panel-border bg-panel-dark px-1 py-0.5 text-[0.85em] text-primary-300">{token.slice(1, -1)}</code>)
    else if (match[2]) nodes.push(<strong key={key++} className="font-semibold text-gray-100">{token.slice(2, -2)}</strong>)
    else if (match[3]) nodes.push(<em key={key++}>{token.slice(1, -1)}</em>)
    else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token)
      if (link) {
        const safeHref = toSafeHttpUrl(link[2])
        if (safeHref) nodes.push(<a key={key++} href={safeHref} target="_blank" rel="noreferrer noopener" className="text-primary-300 underline">{link[1]}</a>)
        else nodes.push(token)
      }
    }
    last = start + token.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

function CodeBlock({ text, language }: { text: string; language: string }) {
  const [copied, setCopied] = useState(false)
  const { t } = useI18n()
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-panel-border bg-black/40">
      <div className="flex items-center justify-between border-b border-panel-border px-3 py-1 text-xs text-gray-400">
        <span>{language || t('texto')}</span>
        <button type="button" className="hover:text-gray-100" onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          }).catch(() => undefined)
        }}>{copied ? t('Copiado') : t('Copiar')}</button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed text-gray-200"><code>{text}</code></pre>
    </div>
  )
}

export function SafeMarkdown({ content }: { content: string }) {
  return (
    <div className="space-y-3 break-words text-sm leading-relaxed text-gray-200">
      {parse(content).map((block, position) => {
        switch (block.kind) {
          case 'code': return <CodeBlock key={position} text={block.text} language={block.language} />
          case 'heading': return <p key={position} className="font-semibold text-gray-100">{renderInline(block.text)}</p>
          case 'quote': return <blockquote key={position} className="border-l-2 border-panel-border pl-3 text-gray-400">{renderInline(block.text)}</blockquote>
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul'
            return (
              <Tag key={position} className={`${block.ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-5`}>
                {block.items.map((item, itemPosition) => <li key={itemPosition}>{renderInline(item)}</li>)}
              </Tag>
            )
          }
          default: return <p key={position}>{renderInline(block.text)}</p>
        }
      })}
    </div>
  )
}
