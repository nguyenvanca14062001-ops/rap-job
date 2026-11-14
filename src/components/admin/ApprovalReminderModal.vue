<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { APPROVAL_REMINDER_INTERVAL_MS } from '@/composables/useApprovalReminder'
import type { PendingCheckResult } from '@/composables/useApprovalReminder'

// Popup NHẮC DUYỆT ĐƠN JOB KHÁC (trang Admin) — chỉ hiển thị; hẹn giờ / đếm đơn do useApprovalReminder + AdminView lo.
// Không âm thanh, không thông báo hệ điều hành. Bấm ra ngoài KHÔNG đóng (cú bấm để focus lại cửa sổ trình duyệt không làm lỡ
// lời nhắc); đóng bằng X / Esc / NHẮC LẠI = hoãn 1 chu kỳ.
const props = defineProps<{
  show: boolean
  result: PendingCheckResult | null
  // Thời gian từ lần DUYỆT TẤT CẢ gần nhất
  elapsedMs: number
}>()
const emit = defineEmits<{ (e: 'view'): void; (e: 'snooze'): void }>()

const intervalMin = APPROVAL_REMINDER_INTERVAL_MS / 60000
const open = computed(() => props.show && !!props.result)
const fmt = (n: number) => n.toLocaleString('vi-VN')
const elapsedText = computed(() => {
  const min = Math.max(1, Math.round(props.elapsedMs / 60000))
  if (min < 60) return `${min} phút`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} giờ ${m} phút` : `${h} giờ`
})

const viewBtn = ref<HTMLButtonElement | null>(null)
let lastFocus: HTMLElement | null = null
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') { e.preventDefault(); emit('snooze') }
}
watch(open, async (isOpen) => {
  if (isOpen) {
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.addEventListener('keydown', onKey)
    await nextTick()
    viewBtn.value?.focus({ preventScroll: true })
  } else {
    window.removeEventListener('keydown', onKey)
    lastFocus?.focus({ preventScroll: true })
    lastFocus = null
  }
}, { immediate: true })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="approval-reminder">
      <div v-if="open && result" data-approval-reminder class="fixed inset-0 z-[9000] flex items-center justify-center p-4 font-sans">
        <div class="absolute inset-0 bg-black/45" aria-hidden="true"></div>

        <div role="alertdialog" aria-modal="true" aria-labelledby="approval-reminder-title" aria-describedby="approval-reminder-desc"
             class="relative w-full max-w-[380px] rounded-2xl border border-[#F0566A]/40 bg-[#1A171D] px-6 pt-7 pb-6 text-center shadow-[0_24px_64px_rgba(0,0,0,0.5)]">
          <button type="button" @click="emit('snooze')" :aria-label="`Đóng, nhắc lại sau ${intervalMin} phút`" :title="`Đóng — nhắc lại sau ${intervalMin} phút`"
                  class="absolute top-3 right-3 w-8 h-8 rounded-lg flex items-center justify-center text-[#9C95A2] hover:text-white hover:bg-white/10 transition-colors">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>

          <!-- Icon tam giác cảnh báo đỏ — pulse nhẹ ~5 giây đầu rồi đứng yên -->
          <div class="approval-reminder-pulse mx-auto w-16 h-16 rounded-full flex items-center justify-center bg-[#F0566A]/15 ring-1 ring-[#F0566A]/40 text-[#FF5C70]" aria-hidden="true">
            <svg class="w-9 h-9" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" /></svg>
          </div>

          <h2 id="approval-reminder-title" class="mt-4 text-[#FF5C70] text-[20px] font-black tracking-tight leading-tight text-balance">
            {{ result.ok ? 'CÓ ĐƠN MỚI CẦN DUYỆT!' : 'CHƯA KIỂM TRA ĐƯỢC ĐƠN CHỜ DUYỆT' }}
          </h2>
          <p id="approval-reminder-desc" class="mt-1.5 text-[#CFC9D4] text-[13.5px] font-medium">Đã {{ elapsedText }} kể từ lần duyệt gần nhất.</p>

          <!-- Số đơn JOB KHÁC đang chờ duyệt (dữ liệu thật: listener + số đếm server của tab, hoặc 1 lượt đếm trên server) -->
          <div v-if="result.ok" class="mt-4 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3">
            <p class="text-white text-[34px] font-black leading-none tabular-nums">{{ fmt(result.count) }}{{ result.exact ? '' : '+' }}</p>
            <p class="mt-1.5 text-[#BBB4C1] text-[12.5px] font-semibold">đơn JOB KHÁC đang chờ duyệt{{ result.exact ? '' : ' (có thể còn nhiều hơn)' }}</p>
          </div>
          <!-- Đếm lỗi: báo lỗi riêng, không bao giờ hiện "0 đơn" -->
          <div v-else class="mt-4 rounded-xl border border-[#F0566A]/30 bg-[#F0566A]/10 px-4 py-3 text-left">
            <p class="text-[#FFC7CE] text-[12.5px] font-semibold leading-snug">Không đếm được số đơn JOB KHÁC đang chờ duyệt — hãy mở danh sách để kiểm tra.</p>
            <p v-if="result.atLeast > 0" class="mt-1 text-[#FFC7CE] text-[12.5px] font-semibold leading-snug">Danh sách đang tải có ít nhất {{ fmt(result.atLeast) }} đơn chờ duyệt.</p>
            <p class="mt-1.5 text-[#B5AEBB] text-[11px] leading-snug break-words">Lỗi: {{ result.error }}</p>
          </div>

          <div class="mt-5 flex flex-col gap-2">
            <button ref="viewBtn" type="button" @click="emit('view')"
                    class="h-11 rounded-xl bg-[#E5394F] hover:bg-[#F04A60] text-white text-[13px] font-extrabold tracking-wide transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8A98] focus-visible:ring-offset-2 focus-visible:ring-offset-[#1A171D]">
              XEM ĐƠN NGAY
            </button>
            <button type="button" @click="emit('snooze')"
                    class="h-11 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-[#E8E3EC] text-[13px] font-bold tracking-wide transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
              NHẮC LẠI SAU {{ intervalMin }} PHÚT
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.approval-reminder-pulse {
  animation: approval-reminder-pulse 1.2s ease-out 0s 4;
}
@keyframes approval-reminder-pulse {
  0% { box-shadow: 0 0 0 0 rgba(255, 92, 112, 0.5); transform: scale(1); }
  35% { transform: scale(1.07); }
  70% { box-shadow: 0 0 0 16px rgba(255, 92, 112, 0); transform: scale(1); }
  100% { box-shadow: 0 0 0 0 rgba(255, 92, 112, 0); transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .approval-reminder-pulse { animation: none; }
}
.approval-reminder-enter-active,
.approval-reminder-leave-active {
  transition: opacity 0.18s ease;
}
.approval-reminder-enter-from,
.approval-reminder-leave-to {
  opacity: 0;
}
</style>
