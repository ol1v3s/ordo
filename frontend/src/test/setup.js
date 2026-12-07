import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { clearAll } from '../shared/api/readCache'

afterEach(() => {
  cleanup()
  clearAll()
})
