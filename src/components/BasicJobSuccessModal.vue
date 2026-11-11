<script setup lang="ts">
// Popup "GỬI ĐƠN THÀNH CÔNG!" cho job cơ bản (giới hạn chỉ làm 1 lần) — cùng kiểu popup thành công cũ của SubmitReportView
// (nền navy, viền xanh mảnh, bo góc lớn, ✅ trong vòng tròn xanh lá) + nút CTA 👑 KHÁM PHÁ CÔNG VIỆC VIP.
// Dùng ở: SubmitReportView (chỉ khi đơn vừa lưu thuộc BASIC_JOB_IDS — job VIP dùng chung form giữ popup cũ) và SurveyView (khảo sát phim).
// Job Threads / VIP có luồng nộp riêng nên không dùng file này.
// Chỉ hiển thị: trang cha bật `show` SAU KHI Firestore lưu đơn thành công; không ghi Firestore, không đổi trạng thái đơn (vẫn pending),
// không dùng localStorage — lần gửi thành công nào cũng hiện.
// - 👑 KHÁM PHÁ CÔNG VIỆC VIP → emit 'exploreVip': trang cha đóng popup rồi emit 'openVipJobs' lên App.vue → openVipJobs() có sẵn
//   (mobile mở danh sách Công việc VIP trong bottom sheet, desktop về trang chủ và cuộn tới khu VIP).
// - ĐÃ HIỂU → emit 'close': chỉ đóng popup, không chuyển trang.
// Teleport ra <body>, z-[4100]: phủ cả header (z-1100) và thanh điều hướng dưới (z-4000) nên không bấm nhầm mở popup khác chồng lên;
// vẫn thấp hơn SweetAlert (10000) và popup thông báo Admin của App.vue.
defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'exploreVip'): void }>()
</script>

<template>
  <Teleport to="body">
    <Transition name="basic-success">
      <div v-if="show" class="fixed inset-0 z-[4100] overflow-y-auto overscroll-contain" role="dialog" aria-modal="true" aria-labelledby="basic-success-title">
        <!-- Lớp overlay tối (bấm ra ngoài không đóng — giống popup thành công cũ) -->
        <div class="fixed inset-0 bg-black/80 backdrop-blur-sm"></div>

        <!-- Căn giữa màn hình, chừa safe-area iPhone; màn quá thấp thì cuộn dọc trong lớp này, không cắt nút -->
        <div class="relative min-h-full flex items-center justify-center pl-[max(6vw,env(safe-area-inset-left))] pr-[max(6vw,env(safe-area-inset-right))] pt-[max(16px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))]">
          <!-- Màn rất thấp (≤ 500px, VD điện thoại xoay ngang) thu nhỏ icon / khoảng cách để vừa màn hình không phải cuộn -->
          <div class="basic-success-card relative w-full max-w-[380px] rounded-[36px] border border-blue-500/30 bg-[#111726] px-4 min-[360px]:px-6 pt-7 pb-6 [@media(max-height:500px)]:pt-5 [@media(max-height:500px)]:pb-5 text-center shadow-[0_0_50px_rgba(37,99,235,0.2)]">
            <div class="mx-auto w-[72px] h-[72px] [@media(max-height:500px)]:w-14 [@media(max-height:500px)]:h-14 rounded-full bg-emerald-500/20 border border-emerald-500/30 shadow-[0_0_20px_rgba(16,185,129,0.2)] flex items-center justify-center">
              <span class="text-[34px] [@media(max-height:500px)]:text-[28px] leading-none">✅</span>
            </div>

            <h2 id="basic-success-title" class="mt-5 [@media(max-height:500px)]:mt-3 text-white text-[22px] min-[360px]:text-[24px] font-black italic uppercase tracking-tighter leading-tight">
              Gửi đơn thành công!
            </h2>
            <!-- &nbsp; giữ các từ ghép tiếng Việt chung dòng, text-pretty tránh 1 chữ lẻ ở dòng cuối -->
            <p class="mt-3 text-slate-300 text-[12px] font-bold italic uppercase leading-relaxed text-pretty">
              Hệ thống đã nhận được bằng&nbsp;chứng.
            </p>
            <p class="mt-1 text-slate-400 text-[12px] font-bold italic uppercase leading-relaxed text-pretty">
              Đơn của bạn đang <span class="text-blue-400 font-black">chờ Admin xét&nbsp;duyệt</span> và cộng&nbsp;xu nếu hợp&nbsp;lệ.
            </p>

            <div class="mt-6 [@media(max-height:500px)]:mt-4 flex flex-col gap-2.5">
              <!-- CTA chính: vàng cam nổi bật (cùng kiểu nút ĐĂNG KÝ vàng của Rạp Job); màn < 360px bớt padding/giãn chữ để nhãn vẫn 1 dòng -->
              <button type="button" @click="emit('exploreVip')"
                class="w-full min-h-[52px] px-3 min-[360px]:px-4 py-3 rounded-2xl bg-gradient-to-r from-yellow-300 via-amber-400 to-orange-400 text-[#2a1600] text-[13px] min-[360px]:text-[14px] font-black italic uppercase tracking-normal min-[360px]:tracking-wide ring-1 ring-yellow-200/70 shadow-[0_6px_22px_rgba(251,191,36,0.4)] flex items-center justify-center gap-1.5 min-[360px]:gap-2 active:scale-[0.98] transition-transform">
                <span class="text-[18px] leading-none not-italic">👑</span>
                <span>Khám phá công việc VIP</span>
              </button>
              <!-- Nút phụ: viền xanh gọn — chỉ đóng popup -->
              <button type="button" @click="emit('close')"
                class="w-full min-h-[46px] px-4 py-2.5 rounded-2xl border border-blue-500/40 bg-blue-500/10 text-blue-200 text-[13px] font-black italic uppercase tracking-[2px] active:bg-blue-500/20 transition-colors">
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* Hiệu ứng nhẹ: overlay mờ dần + card phóng nhẹ (không pháo giấy / animation phức tạp) */
.basic-success-enter-active, .basic-success-leave-active { transition: opacity 0.2s ease; }
.basic-success-enter-from, .basic-success-leave-to { opacity: 0; }
.basic-success-enter-active .basic-success-card { transition: transform 0.2s ease; }
.basic-success-enter-from .basic-success-card { transform: scale(0.95); }
</style>
