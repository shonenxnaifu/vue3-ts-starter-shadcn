
import type { RouteRecordRaw } from 'vue-router'
import AppLayout from '@/layouts/AppLayout.vue'

const Calendar: () => Promise<typeof import('@/modules/calendars/calendar/pages/MainPage.vue')> = () => import('@/modules/calendars/calendar/pages/MainPage.vue')

export const calendarsRoutes: Array<RouteRecordRaw> = [
  {
    path: '',
    meta: {
      layout: AppLayout,
      pageName: 'Calendar',
    },
    children: [
      {
        path: '/calendars/calendar',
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
    ],
  },
]
