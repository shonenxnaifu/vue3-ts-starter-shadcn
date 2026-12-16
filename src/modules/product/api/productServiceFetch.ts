import type { ListProduct } from '../types'
import { fetchBase } from '@/libs/fetch'

export function getListProduct(
  params?: {
    skip?: number
    limit?: number
    q?: string
  },
): Promise<ListProduct> {
  return fetchBase
    .get<ListProduct>(
      `/products/search`,
      {
        params,
      },
    )
    .then(resp => resp.data)
    .catch((e) => {
      throw new Error(e.message || 'Unknown error occurred')
    })
}
