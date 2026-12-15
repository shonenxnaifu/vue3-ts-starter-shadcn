<script setup lang="ts">
import { Calendar } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RangeMonthCalendar } from '@/components/ui/range-month-calendar'
import type { DateRange } from 'reka-ui'
import type { Ref } from 'vue'
import { getLocalTimeZone, today } from '@internationalized/date'
import { h, ref } from 'vue'

const startTest = today(getLocalTimeZone())
const endTest = startTest.add({ days: 7 })
const monthRangeTest = ref({
  start: startTest,
  end: endTest,
}) as Ref<DateRange>

</script>

<template>
  <section class="mb-7" aria-labelledby="judul-monitoring">
    <h1 id="judul-monitoring" class="text-4xl font-semibold">
      Calendar
    </h1>
    <p class="text-muted-foreground">
    Example Calendar Components
    </p>
  </section>
  <div class="grid grid-cols-2 gap-5">
    <Card class="mt-4">
      <CardHeader>
        <CardTitle class="flex items-center gap-2">
          <span>Calendar</span>
        </CardTitle>
      </CardHeader>
      <CardContent class="grid grid-cols-1 gap-5">
      </CardContent>
    </Card>
    <Card class="mt-4">
      <CardHeader>
        <CardTitle class="flex items-center gap-2">
          <span>Range Calendar</span>
        </CardTitle>
      </CardHeader>
      <CardContent class="grid grid-cols-1 gap-5">
        <div>
          <Popover v-slot="{ close }">
            <PopoverTrigger as-child>
              <Button variant="outline" class="">
                Test Month <Calendar />
              </Button>
            </PopoverTrigger>
            <PopoverContent class="w-auto p-0" align="start">
              <RangeMonthCalendar
                v-model="monthRangeTest"
                class="rounded-md border shadow-sm"
                :number-of-months="1"
                disable-days-outside-current-view
                @update:model-value="((rangeVal: DateRange) => {
                  if (rangeVal.end) {
                    close()
                  }
                })"
              />
            </PopoverContent>
          </Popover>
        </div>
      </CardContent>
    </Card>
  </div>
</template>
