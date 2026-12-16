import type { FetchClient, HttpResponse, RequestConfig } from './core'
import type { ResponseApi } from '@/types'
import { useAuthStore } from '@/stores'
import { createClient, HttpError } from './core'

interface CreateFetchOptions {
  baseURL: string
}

export function createFetchInstanceCookies(option: CreateFetchOptions): FetchClient {
  const retriedRequests = new WeakMap<RequestConfig, boolean>()
  const { baseURL } = option

  const client = createClient({
    baseURL,
    headers: {
      'Content-Type': 'application/json',
    },
  })

  function setBearer(config: RequestConfig, token: string): void {
    config.headers = config.headers ?? {}
    config.headers.Authorization = `Bearer ${token}`
  }

  async function responseHandler(response: HttpResponse): Promise<HttpResponse> {
    const contentType = response.headers.get('content-type')

    if (contentType && contentType.includes('application/json')) {
      const data = response.data as ResponseApi

      if (!response.data && response.status !== 200) {
        console.error('API operation failed:', data.message)
        throw new Error(data.message || 'Unknown error occurred')
      }
    }

    return response
  }

  function errorHandler(error: unknown): Promise<HttpResponse> {
    const authStore = useAuthStore()

    if (!(error instanceof HttpError) || !error.response) {
      console.error('Error jaringan:', error instanceof Error ? error.message : error)
      return Promise.reject(new Error('Error jaringan. Silakan coba lagi nanti.'))
    }

    const config = error.response.config
    const responseData = error.response.data
    const status: number = error.response.status

    if (
      typeof responseData === 'object'
      && responseData !== null
      && 'message' in responseData
      && typeof responseData.message === 'string'
    ) {
      if (status === 401 && responseData.message.includes('Token Expired') && !retriedRequests.has(config)) {
        return new Promise<HttpResponse>((resolve) => {
          if (!authStore._isRefreshing) {
            retriedRequests.set(config, true)

            authStore.refreshAccessToken()
              .then(() => {
                const user = authStore.getUser()
                if (user) {
                  setBearer(config, user.accessToken)
                  resolve(client.request(config))
                }
              })
              .catch(() => {
                authStore.resetUser()
                if (typeof window !== 'undefined') {
                  window.location.href = '/login'
                }
                resolve(Promise.reject(error))
              })
          }
          else {
            authStore.addFailedRequest(() => {
              const user = authStore.getUser()
              if (user) {
                setBearer(config, user.accessToken)
                resolve(client.request(config))
              }
            })
          }
        })
      }

      switch (status) {
        case 400:
          console.error('Permintaan tidak valid:', responseData.message)
          return Promise.reject(new Error(`${responseData.message}`))
        case 401:
          if (retriedRequests.has(config)) {
            authStore.resetUser()
            if (typeof window !== 'undefined') {
              window.location.href = '/login'
            }
          }
          console.error('Auth error:', responseData.message)
          return Promise.reject(new Error(`Kesalahan autentikasi: ${responseData.message}`))
        case 409:
          console.error('Session error:', responseData.message)
          return Promise.reject(new Error(`Kesalahan autentikasi: ${responseData.message}`))
        case 500:
          console.error('Kesalahan server:', responseData.message)
          return Promise.reject(new Error(`Kesalahan server: ${responseData.message}`))
        default:
          console.error('Kesalahan server:', responseData.message)
          return Promise.reject(new Error('Kesalahan server. Silakan coba lagi nanti.'))
      }
    }
    else {
      console.error('Respon error tidak sesuai dengan struktur yang diharapkan:', responseData)
      return Promise.reject(new Error('Kesalahan dalam memproses respons server.'))
    }
  }

  client.interceptors.request.use((config) => {
    const authStore = useAuthStore()

    const userCred = authStore.getUser()
    const accessToken = userCred?.accessToken

    if (accessToken) {
      setBearer(config, accessToken)
    }

    return config
  })

  client.interceptors.response.use(responseHandler, errorHandler)

  return client
}
