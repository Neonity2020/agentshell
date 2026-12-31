import { createContext, useContext } from 'react'
import type { Locale } from '../shared/protocol'
import { messages } from './messages'

export const Language = createContext<Locale>('en')

export function useMessages() {
  return messages[useContext(Language)]
}
