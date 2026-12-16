import type { Ai } from '@cloudflare/workers-types'
import { withTimeLimit } from '../ai/workers-ai'

const MAX_TEXT_LENGTH = 8000
const EMBEDDING_MODEL = '@cf/baai/bge-large-en-v1.5'

export async function generateEmbedding(ai: Ai, text: string): Promise<number[] | null> {
  if (!text || text.trim().length < 10) return null

  const truncated = text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text

  const result = await withTimeLimit(ai.run(EMBEDDING_MODEL, { text: truncated }), `Workers AI model ${EMBEDDING_MODEL}`) as {
    data: number[][]
    shape: number[]
  }

  return result.data[0]
}
