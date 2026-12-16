import { createFetchInstance } from './fetch-factory'
import { createFetchInstanceCookies } from './fetch-factory-cookies'

export const fetchMock = createFetchInstance({
  baseURL: import.meta.env.VITE_APP_API_MOCK_BASE_URL,
})

export const fetchInternal = createFetchInstance({
  baseURL: import.meta.env.VITE_APP_API_BASE_URL_INTERNAL,
})

export const fetchMitra = createFetchInstance({
  baseURL: import.meta.env.VITE_APP_API_BASE_URL_MITRA,
})

export const fetchBase = createFetchInstanceCookies({
  baseURL: import.meta.env.VITE_APP_BASE_URL,
})
