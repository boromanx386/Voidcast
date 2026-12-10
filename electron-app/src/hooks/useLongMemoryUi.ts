import { useCallback, useEffect, useState } from 'react'
import { deleteMemory, listMemories, updateMemoryText } from '@/lib/longMemoryStorage'
import type { LongMemoryItem } from '@/types/longMemory'
import type { OptionsTab, Screen } from '@/types/voidcast'

export type UseLongMemoryUiParams = {
  screen: Screen
  optionsTab: OptionsTab
}

export type UseLongMemoryUiResult = {
  longMemories: LongMemoryItem[]
  refreshLongMemories: () => Promise<void>
  deleteLongMemoryById: (id: string) => Promise<void>
  updateLongMemoryById: (id: string, text: string) => Promise<void>
}

export function useLongMemoryUi({
  screen,
  optionsTab,
}: UseLongMemoryUiParams): UseLongMemoryUiResult {
  const [longMemories, setLongMemories] = useState<LongMemoryItem[]>([])

  const refreshLongMemories = useCallback(async () => {
    try {
      setLongMemories(await listMemories(100))
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    void refreshLongMemories()
  }, [refreshLongMemories])

  const deleteLongMemoryById = useCallback(
    async (id: string) => {
      await deleteMemory(id)
      await refreshLongMemories()
    },
    [refreshLongMemories],
  )

  const updateLongMemoryById = useCallback(
    async (id: string, text: string) => {
      await updateMemoryText(id, text)
      await refreshLongMemories()
    },
    [refreshLongMemories],
  )

  useEffect(() => {
    if (screen === 'options' && optionsTab === 'general') {
      void refreshLongMemories()
    }
  }, [optionsTab, screen, refreshLongMemories])

  return {
    longMemories,
    refreshLongMemories,
    deleteLongMemoryById,
    updateLongMemoryById,
  }
}
