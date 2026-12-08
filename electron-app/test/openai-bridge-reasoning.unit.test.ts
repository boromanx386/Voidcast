import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {}, app: { getPath: () => '' }, safeStorage: {} }))

const { responseRequest } = await import('../electron/main/openaiSubscriptionBridge')
const { stripReasoningItems } = await import('../src/lib/openrouter')

describe('ChatGPT bridge request', () => {
  it('passes a reasoning item through by its encrypted payload, without its id', () => {
    const out = responseRequest({
      model: 'gpt',
      include: ['reasoning.encrypted_content'],
      input: [
        { type: 'message', role: 'user', content: 'go' },
        { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
      ],
    })
    expect(out.include).toEqual(['reasoning.encrypted_content'])
    expect(out.input[1]).toEqual({ type: 'reasoning', summary: [], encrypted_content: 'ENC' })
  })

  it('asks for nothing extra when the caller did not', () => {
    const out = responseRequest({ model: 'gpt', input: [] })
    expect(out.include).toBeUndefined()
  })
})

describe('stripReasoningItems', () => {
  it('keeps provider reasoning off a Chat Completions body', () => {
    const [m] = stripReasoningItems([
      {
        role: 'assistant',
        content: 'x',
        reasoning_items: [
          { format: 'responses', item: { type: 'reasoning', encrypted_content: 'E' } },
        ],
      },
    ])
    expect(m).not.toHaveProperty('reasoning_items')
    expect(m).toMatchObject({ role: 'assistant', content: 'x' })
  })
})
