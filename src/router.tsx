import { createBrowserHistory, createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

// A plain browser-history SPA: the Bun server answers every extension-less path with index.html (static.ts).
export const router = createRouter({ routeTree, history: createBrowserHistory() })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
