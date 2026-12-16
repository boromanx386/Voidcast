import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NVIDIA_MAX_IMAGES,
  sanitizeMessagesForNvidia,
  streamOpenRouterChat,
  type OpenRouterMessage,
} from '../src/lib/openrouter'

const call = {
  id: 'call_1',
  type: 'function' as const,
  function: { name: 'scrape_url', arguments: '{"url":"https://example.com"}' },
}

const messages: OpenRouterMessage[] = [
  { role: 'user', content: 'read it' },
  { role: 'assistant', content: '', reasoning: 'I should read the page.', tool_calls: [call] },
  { role: 'tool', tool_call_id: 'call_1', name: 'scrape_url', content: 'Example Domain' },
]

async function sentMessages(baseUrl: string, model: string) {
  const fetchMock = vi.fn(
    async () => new Response('data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n'),
  )
  vi.stubGlobal('fetch', fetchMock)
  await streamOpenRouterChat({
    baseUrl,
    apiKey: 'test-key',
    model,
    messages,
    onDelta: () => undefined,
  })
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
  return JSON.parse(init.body).messages
}

describe('NVIDIA message format', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(['https://integrate.api.nvidia.com/v1', 'http://127.0.0.1:8765/api/nvidia/v1'])(
    'sends only schema keys after a tool round (%s)',
    async (baseUrl) => {
      expect(await sentMessages(baseUrl, 'qwen/qwen4-35b-a3b')).toEqual([
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [call],
          reasoning_content: 'I should read the page.',
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'Example Domain' },
      ])
    },
  )

  it('leaves OpenRouter messages as they were', async () => {
    expect(await sentMessages('https://openrouter.ai/api/v1', 'qwen/qwen4')).toEqual(messages)
  })

  it('keeps only the newest images and leaves the history untouched', () => {
    const history: OpenRouterMessage[] = Array.from({ length: 6 }, (_, i) => ({
      role: 'tool',
      tool_call_id: `call_${i}`,
      content: [
        { type: 'text', text: `image ${i}` },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${i}` } },
      ],
    }))
    const before = structuredClone(history)
    const out = sanitizeMessagesForNvidia(history)
    const hasImage = out.map((m) => JSON.stringify(m.content).includes('"image_url"'))
    expect(hasImage).toEqual([false, false, true, true, true, true])
    expect(hasImage.filter(Boolean)).toHaveLength(NVIDIA_MAX_IMAGES)
    expect(JSON.stringify(out[0].content)).toContain('image_recall')
    expect(history).toEqual(before)
  })
})
