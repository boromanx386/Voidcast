import type { Components } from 'react-markdown'
import { memo, isValidElement, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

function flattenNodeText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => flattenNodeText(n)).join('')
  if (isValidElement(node)) {
    return flattenNodeText((node.props as { children?: ReactNode }).children)
  }
  return ''
}

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false)

  const onCopy = async () => {
    const text = flattenNodeText(children).replace(/\n$/, '')
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    } catch {
      /* clipboard may be blocked; no-op */
    }
  }

  return (
    <div className="relative mb-3 last:mb-0">
      <button
        type="button"
        onClick={() => void onCopy()}
        className="absolute right-2 top-2 z-10 rounded border border-void-dim/50 bg-void-black/90 px-2 py-0.5 text-[10px] font-mono text-void-dim hover:border-neon-cyan/50 hover:text-neon-cyan transition-colors"
        aria-label="Copy code block"
      >
        {copied ? 'COPIED' : 'COPY'}
      </button>
      <pre className="overflow-x-auto rounded bg-void-black border border-void-dim/30 p-4 pr-16 text-xs leading-relaxed">
        {children}
      </pre>
    </div>
  )
}

const components: Components = {
  p: ({ children }) => <p className="mb-3 last:mb-0 min-w-0 break-words">{children}</p>,
  // Body text stays monochrome — emphasis comes from weight, not accent hue.
  strong: ({ children }) => <strong className="font-semibold text-void-white">{children}</strong>,
  em: ({ children }) => <em className="italic text-void-light">{children}</em>,
  hr: () => <hr className="my-4 border-void-muted/50" />,
  ul: ({ children }) => <ul className="mb-3 list-none space-y-1.5 last:mb-0 pl-0">{children}</ul>,
  // `li` draws its own ▸ in a flex row, which drops the native marker. Direct children of
  // an ordered list go back to list-item so the browser numbers them, nested lists included.
  ol: ({ children, start }) => (
    <ol
      start={start}
      className="mb-3 list-decimal space-y-1.5 pl-7 last:mb-0 marker:tabular-nums marker:text-neon-cyan [&>li]:list-item [&>li>span:first-child]:hidden [&>li>span:last-child]:block"
    >
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-relaxed flex items-start gap-2 min-w-0">
      <span className="text-neon-cyan mt-1 shrink-0">▸</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </li>
  ),
  h1: ({ children }) => (
    <h1 className="mb-3 mt-4 text-xl font-body font-semibold tracking-tight text-void-white first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-3 mt-4 text-lg font-body font-semibold tracking-tight text-void-white first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-2 mt-3 text-base font-body font-semibold tracking-tight text-void-light first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-2 mt-2 text-sm font-body font-medium uppercase tracking-wider text-void-text first:mt-0">
      {children}
    </h4>
  ),
  blockquote: ({ children }) => (
    <blockquote className="mb-3 border-l-2 border-neon-magenta/50 pl-4 py-1 bg-neon-magenta/5 italic text-void-light last:mb-0">
      {children}
    </blockquote>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      className="break-all text-neon-cyan underline decoration-neon-cyan/30 underline-offset-2 hover:text-neon-magenta hover:decoration-neon-magenta/50 transition-colors"
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children, ...props }) => {
    const isBlock = Boolean(className?.includes('language-'))
    if (isBlock) {
      return (
        <code className={`font-mono text-neon-green ${className ?? ''}`} {...props}>
          {children}
        </code>
      )
    }
    return (
      <code
        className="rounded bg-void-mid/80 px-1.5 py-0.5 font-mono text-[0.88em] text-void-light"
        {...props}
      >
        {children}
      </code>
    )
  },
  table: ({ children }) => (
    <div className="mb-3 overflow-x-auto last:mb-0 rounded border border-void-dim/30">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-void-mid/50">{children}</thead>,
  th: ({ children }) => (
    <th className="border-b border-void-dim/30 px-3 py-2 font-mono font-semibold text-void-light uppercase tracking-wider text-xs">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-t border-void-dim/20 px-3 py-2 text-void-light break-words">
      {children}
    </td>
  ),
  tr: ({ children }) => (
    <tr className="border-t border-void-dim/20 hover:bg-void-mid/20 transition-colors">
      {children}
    </tr>
  ),
  // Checkbox/task list support
  input: ({ type, checked, ...props }) => {
    if (type === 'checkbox') {
      return (
        <input
          type="checkbox"
          checked={checked}
          readOnly
          className="mr-2 accent-neon-cyan"
          {...props}
        />
      )
    }
    return <input type={type} {...props} />
  },
  del: ({ children }) => <del className="text-void-dim line-through">{children}</del>,
}

type Props = {
  content: string
  className?: string
}

export const ChatMarkdown = memo(function ChatMarkdown({ content, className }: Props) {
  return (
    <div
      className={`min-w-0 max-w-full break-words text-[15px] leading-[1.7] text-void-light font-body ${className ?? ''}`}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  )
})
