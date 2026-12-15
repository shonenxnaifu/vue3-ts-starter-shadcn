
import type { RouteRecordRaw } from 'vue-router'
import AppLayout from '@/layouts/AppLayout.vue'

const Calendar: () => Promise<typeof import('@/modules/calendars/pages/MainPage.vue')> = () => import('@/modules/calendars/pages/MainPage.vue')

export const calendarsRoutes: Array<RouteRecordRaw> = [
  {
    path: '/calendars',
    meta: {
      layout: AppLayout,
      pageName: 'Calendar',
    },
    children: [
      {
        name: 'calendar',
        path: '',
        component: Calendar,
      },
    ],
  },
]
