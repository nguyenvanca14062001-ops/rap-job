<script setup lang="ts">
import { ref, onMounted, computed, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { auth, db, storage } from '@/firebase'
import { collection, doc, setDoc, getDoc, serverTimestamp } from "firebase/firestore"
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage"
import Swal from 'sweetalert2'
import { compressImage, MAX_UPLOAD_BYTES } from '@/utils/imageCompress'

const router = useRouter()

const props = defineProps<{
  userBalance: number
  myReports: any[]
  myWithdrawals: any[]
  username?: string
  userFullName?: string
  userPhone?: string
  vipCompletedCount?: number
  withdraw150kUsed?: boolean
}>()
// CTA "Khám phá công việc VIP" — App.vue mở danh sách Công việc VIP (bottom sheet mobile / khu VIP trang chủ desktop)
const emit = defineEmits<{ (e: 'openVipJobs'): void }>()

const amount = ref<number | null>(null)
const isLoading = ref(false)

const qrPreview = ref<string | null>(null)
const qrBlob = ref<Blob | null>(null)
const qrError = ref('')
const qrFileInput = ref<HTMLInputElement | null>(null)

const selectedImage = ref<string | null>(null)
const openImage = (img: string) => { selectedImage.value = img }
const closeImage = () => { selectedImage.value = null }

const historySectionRef = ref<HTMLElement | null>(null)

const hasPendingWithdraw = computed(() => props.myWithdrawals.some(w => w.status === 'pending'))
// Điều kiện rút tiền: dùng đúng field users/{uid}.vipCompletedCount — nguồn sự thật duy nhất, khớp với
// Firestore Rules (allow create withdrawals yêu cầu users/{uid}.vipCompletedCount >= 3). KHÔNG tự đếm
// từ myReports/VIP_JOB_IDS ở client nữa vì có thể lệch với field thật trên server → tạo đơn vẫn bị
// permission-denied dù UI tưởng đã đủ điều kiện.
const vipCompletedCount = computed(() => Number(props.vipCompletedCount) || 0)
const showConfirmModal = ref(false)
const confirmStep = ref(1) // 1: xem thông tin quy đổi, 2: xác nhận cuối cùng

const withdrawOptions = [150000, 250000, 500000, 650000, 800000, 1000000, 2000000]
const withdraw150kUsed = computed(() => props.withdraw150kUsed === true)
const WITHDRAW_150K_USED_MESSAGE = 'Mốc 150.000 xu chỉ được rút 1 lần. Vui lòng chọn mốc rút khác.'

const requiredJobs = computed(() => 3)
const tasksUnlocked = computed(() => vipCompletedCount.value >= requiredJobs.value)
// Chỉ đổi text hiển thị (gọi đúng tên "Công việc VIP" như tab Công việc VIP) — không đổi field/logic vipCompletedCount/requiredJobs.
const vipRequirementHtml = (completed: number) => `Bạn cần hoàn thành tối thiểu ${requiredJobs.value} Công việc VIP để rút tiền. Hiện tại bạn đã hoàn thành: <span style="color:#fbbf24;font-weight:900">${completed}/${requiredJobs.value} Công việc VIP</span>.`

// Popup chưa đủ điều kiện rút tiền, kèm nút CTA mở thẳng danh sách Công việc VIP
const showVipRequirementPopup = (completed: number) => {
  Swal.fire({
    title: 'CHƯA ĐỦ ĐIỀU KIỆN RÚT TIỀN!',
    html: vipRequirementHtml(completed),
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: '<span style="color:#1a1208;font-weight:900">Khám phá công việc VIP</span>',
    confirmButtonColor: '#f59e0b',
    cancelButtonText: 'Để sau',
    customClass: { popup: 'rounded-[30px]' }
  }).then(({ isConfirmed }) => { if (isConfirmed) emit('openVipJobs') })
}

const formatNumber = (num: number) => {
  return Math.floor(num).toLocaleString('vi-VN')
}

const selectAmount = (val: number) => {
  if (val === 150000 && withdraw150kUsed.value) {
    Swal.fire({
      toast: true,
      position: 'top',
      icon: 'warning',
      title: WITHDRAW_150K_USED_MESSAGE,
      showConfirmButton: false,
      timer: 3000,
      timerProgressBar: true
    })
    return
  }
  amount.value = val
}

onMounted(() => {
  if (!auth.currentUser) { router.push('/login'); return }
})

const formatDate = (ts: any) => {
  if (!ts) return ''
  const d = ts.toDate ? ts.toDate() : new Date(ts)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} - ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`
}

const statusLabel = (status: string) => {
  if (status === 'approved' || status === 'paid') return 'Đã thanh toán'
  if (status === 'rejected') return 'Bị từ chối'
  return 'Đang chờ xử lý'
}

const statusBadgeClass = (status: string) => {
  if (status === 'approved' || status === 'paid') return 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
  if (status === 'rejected') return 'bg-red-500/10 text-red-500 border border-red-500/20'
  return 'bg-yellow-500/10 text-yellow-500 border border-yellow-500/20'
}

const scrollToHistory = () => {
  nextTick(() => historySectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}

const triggerQrFileInput = () => { qrFileInput.value?.click() }

const handleQrFileChange = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return

  if (!file.type.startsWith('image/')) {
    qrError.value = 'Vui lòng chọn ảnh QR ngân hàng hợp lệ.'
    target.value = ''
    return
  }

  try {
    const compressed = await compressImage(file)
    console.log("Image compressed:", {
      originalSizeKB: Math.round(file.size / 1024),
      compressedSizeKB: Math.round(compressed.blob.size / 1024),
      type: compressed.blob.type
    })
    if (compressed.blob.size >= MAX_UPLOAD_BYTES) {
      qrError.value = 'Ảnh QR quá lớn, vui lòng chọn ảnh khác.'
      target.value = ''
      return
    }
    qrPreview.value = compressed.dataUrl
    qrBlob.value = compressed.blob
    qrError.value = ''
  } catch (err: any) {
    qrError.value = err?.message || 'Vui lòng chọn ảnh QR ngân hàng hợp lệ.'
  }
  target.value = ''
}

const removeQr = () => {
  qrPreview.value = null
  qrBlob.value = null
  qrError.value = ''
  if (qrFileInput.value) qrFileInput.value.value = ''
}

const triggerWithdraw = () => {
  if (!tasksUnlocked.value) {
    showVipRequirementPopup(vipCompletedCount.value)
    return
  }

  if (hasPendingWithdraw.value) {
    Swal.fire({
      title: 'LỆNH ĐANG CHỜ XỬ LÝ!',
      text: 'Bạn đang có lệnh rút tiền chờ xử lý. Vui lòng đợi Admin duyệt trước khi tạo lệnh mới!',
      icon: 'warning',
      confirmButtonColor: '#eab308',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  if (!amount.value) {
    Swal.fire({
      title: 'CHƯA CHỌN SỐ TIỀN!',
      text: 'Vui lòng chọn số xu muốn rút.',
      icon: 'warning',
      confirmButtonColor: '#eab308',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  if (amount.value === 150000 && withdraw150kUsed.value) {
    Swal.fire({
      title: 'KHÔNG THỂ RÚT MỐC NÀY!',
      text: WITHDRAW_150K_USED_MESSAGE,
      icon: 'warning',
      confirmButtonColor: '#eab308',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  if (!qrBlob.value) {
    qrError.value = 'Vui lòng tải ảnh QR ngân hàng.'
    return
  }
  qrError.value = ''

  if (amount.value > props.userBalance) {
    Swal.fire({
      title: 'SỐ DƯ KHÔNG ĐỦ!',
      text: 'Số dư của bạn không đủ để rút mốc này.',
      icon: 'error',
      confirmButtonColor: '#ef4444',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  confirmStep.value = 1
  showConfirmModal.value = true
}

const handleConfirmWithdraw = async () => {
  const user = auth.currentUser
  if (isLoading.value || !user || !amount.value) return

  if (!qrBlob.value) {
    qrError.value = 'Vui lòng tải ảnh QR ngân hàng.'
    showConfirmModal.value = false
    return
  }

  // Chặn cứng lần cuối trước khi tạo withdrawal — đọc lại users/{uid} MỚI NHẤT từ Firestore (không
  // dùng props có thể chưa kịp đồng bộ), vì Rules thật sự kiểm tra field vipCompletedCount tại thời
  // điểm ghi. Log ra để soát lỗi permission-denied khi field này bị lệch/0/null trên tài khoản user.
  let liveUserData: Record<string, any> = {}
  try {
    const userSnap = await getDoc(doc(db, 'users', user.uid))
    liveUserData = userSnap.exists() ? userSnap.data() : {}
  } catch (e) {
    console.error('[Withdraw user check] Lỗi đọc user doc:', e)
  }
  console.log('[Withdraw user check]', {
    uid: auth.currentUser?.uid,
    balance: liveUserData.balance,
    coins: liveUserData.coins,
    vipCompletedCount: liveUserData.vipCompletedCount,
    withdraw150kUsed: liveUserData.withdraw150kUsed,
    selectedAmount: amount.value
  })

  // Chặn cứng mốc 150k đã dùng — dựa trên dữ liệu Firestore mới đọc lại, không dùng props/cache.
  if (amount.value === 150000 && liveUserData.withdraw150kUsed === true) {
    showConfirmModal.value = false
    Swal.fire({
      title: 'KHÔNG THỂ RÚT MỐC NÀY!',
      text: WITHDRAW_150K_USED_MESSAGE,
      icon: 'warning',
      confirmButtonColor: '#eab308',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  const liveVipCompletedCount = Number(liveUserData.vipCompletedCount) || 0
  if (liveVipCompletedCount < requiredJobs.value) {
    showConfirmModal.value = false
    showVipRequirementPopup(liveVipCompletedCount)
    return
  }

  // Chặn cứng amount — phải là số dương hợp lệ và đúng 1 trong các mốc rút tiền được hỗ trợ.
  // amount chỉ có thể đến từ selectAmount() (nút bấm cố định) nên về lý thuyết luôn hợp lệ,
  // nhưng vẫn validate tường minh ở đây để không phụ thuộc hoàn toàn vào state UI phía trên.
  if (!Number.isFinite(amount.value) || amount.value <= 0 || !withdrawOptions.includes(amount.value)) {
    showConfirmModal.value = false
    Swal.fire({
      title: 'SỐ TIỀN KHÔNG HỢP LỆ!',
      text: 'Vui lòng chọn đúng 1 trong các mốc rút tiền được hỗ trợ.',
      icon: 'error',
      confirmButtonColor: '#ef4444',
      customClass: { popup: 'rounded-[30px]' }
    })
    return
  }

  isLoading.value = true

  // Tạo trước withdrawalId để dùng làm path Storage
  const withdrawalRef = doc(collection(db, "withdrawals"))
  const withdrawalId = withdrawalRef.id
  const withdrawAmount = amount.value

  let qrImage: { url: string; path: string }
  try {
    const path = `withdrawal_qr/${user.uid}/${withdrawalId}/qr.jpg`
    console.log("Withdrawal QR upload debug:", {
      authUid: auth.currentUser?.uid,
      path,
      fileSize: qrBlob.value.size,
      fileType: qrBlob.value.type
    })
    const imgRef = storageRef(storage, path)
    await uploadBytes(imgRef, qrBlob.value, { contentType: 'image/jpeg' })
    const url = await getDownloadURL(imgRef)
    qrImage = { url, path: imgRef.fullPath }
  } catch (uploadError) {
    console.error("Lỗi upload QR: ", uploadError)
    Swal.fire({
      title: 'LỖI TẢI ẢNH QR!',
      text: 'Không thể tải ảnh QR lên, vui lòng thử lại.',
      icon: 'error',
      confirmButtonColor: '#ef4444',
      customClass: { popup: 'rounded-[30px]' }
    })
    isLoading.value = false
    return
  }
  console.log("Uploaded withdrawal QR:", qrImage)

  // Chỉ tạo document withdrawals (status: pending) — KHÔNG đụng users/{uid}.balance ở đây.
  // Trừ tiền thật sự chỉ xảy ra khi Admin duyệt (AdminView.approveWithdrawal, transaction,
  // check số dư ngay tại thời điểm duyệt). Số dư hiển thị ở đây (props.userBalance) và
  // hasPendingWithdraw (tính từ props.myWithdrawals) chỉ để hiện cảnh báo UI, không phải
  // nguồn sự thật cho việc trừ tiền.
  const withdrawalPayload = {
    uid: user.uid,
    username: props.username || '',
    fullName: props.userFullName || '',
    phoneRef: props.userPhone || '',
    // Ép kiểu number tường minh — amount.value vốn đã là number (withdrawOptions: number[],
    // selectAmount(val: number)), nhưng vẫn Number(...) ở đây để payload gửi Firestore chắc chắn
    // không bao giờ là string (Rules dùng `amount is number` + `amount in [...]`, string sẽ luôn fail).
    amount: Number(withdrawAmount),
    realMoney: Math.floor(withdrawAmount / 12),
    bankInfo: '',
    status: 'pending',
    qrImage,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    note: '',
    rejectReason: '',
    paidAt: null,
    paidBy: null
  }

  console.log("[Withdraw submit debug]", {
    uid: auth.currentUser?.uid,
    selectedAmount: withdrawAmount,
    selectedAmountType: typeof withdrawAmount,
    userBalance: liveUserData.balance,
    userCoins: liveUserData.coins,
    vipCompletedCount: liveUserData.vipCompletedCount,
    withdraw150kUsed: liveUserData.withdraw150kUsed,
    payload: withdrawalPayload
  })

  try {
    await setDoc(withdrawalRef, withdrawalPayload)
  } catch (txError: any) {
    console.error("[Withdraw submit error]", {
      code: txError?.code,
      message: txError?.message,
      selectedAmount: withdrawAmount,
      withdraw150kUsed: liveUserData.withdraw150kUsed,
      uid: user.uid
    })

    // permission-denied nghĩa là Rules từ chối ghi (không phải lỗi mạng/server) — không được hiện
    // "Không thể kết nối tới máy chủ" (sai bản chất, làm user nhầm tưởng lỗi hạ tầng). Suy ra đúng lý do
    // từ chính dữ liệu đã đọc/kiểm tra ở trên (liveUserData/liveVipCompletedCount) để báo chính xác.
    let errorTitle = 'LỖI HỆ THỐNG!'
    let errorText = 'Không thể kết nối tới máy chủ, vui lòng thử lại sau ít phút.'

    if (txError?.code === 'permission-denied') {
      if (withdrawAmount === 150000 && liveUserData.withdraw150kUsed === true) {
        errorTitle = 'KHÔNG THỂ RÚT MỐC NÀY!'
        errorText = WITHDRAW_150K_USED_MESSAGE
      } else if (withdrawAmount === 150000) {
        // Đã qua hết các kiểm tra phía client (đủ VIP, đúng mốc, chưa dùng 150k) nhưng Rules vẫn từ chối
        // → khả năng cao nhất là bản Rules trên Firebase Console chưa được publish đúng (còn sót điều kiện
        // amount >= 250000 cũ, hoặc validWithdrawAmount() chưa có 150000), KHÔNG phải lỗi mạng/server.
        errorTitle = 'MỐC 150.000 CHƯA ĐƯỢC HỖ TRỢ!'
        errorText = 'Rules chưa cho phép mốc 150.000 hoặc amount gửi lên chưa đúng kiểu number.'
      } else if (liveVipCompletedCount < requiredJobs.value) {
        errorTitle = 'CHƯA ĐỦ ĐIỀU KIỆN RÚT TIỀN!'
        errorText = `Bạn cần hoàn thành tối thiểu ${requiredJobs.value} Công việc VIP để rút tiền.`
      } else if (!withdrawOptions.includes(withdrawAmount)) {
        errorTitle = 'MỐC RÚT KHÔNG HỢP LỆ!'
        errorText = 'Mốc rút không hợp lệ.'
      } else {
        errorTitle = 'KHÔNG ĐỦ ĐIỀU KIỆN!'
        errorText = 'Không đủ điều kiện rút tiền hoặc dữ liệu chưa khớp Rules.'
      }
    }

    Swal.fire({
      title: errorTitle,
      text: errorText,
      icon: 'error',
      confirmButtonColor: '#ef4444',
      customClass: { popup: 'rounded-[30px]' }
    })
    isLoading.value = false
    showConfirmModal.value = false
    return
  }

  amount.value = null
  qrPreview.value = null
  qrBlob.value = null
  isLoading.value = false
  showConfirmModal.value = false

  Swal.fire({
    title: '✅ Đã gửi yêu cầu rút tiền',
    html: `Yêu cầu rút <b>${formatNumber(withdrawAmount)} XU</b> của bạn đã được gửi.<br/>Vui lòng chờ admin kiểm tra và chuyển khoản.`,
    icon: 'success',
    showCancelButton: true,
    confirmButtonText: 'XEM LỊCH SỬ RÚT TIỀN',
    cancelButtonText: 'ĐÓNG',
    confirmButtonColor: '#2563eb',
    cancelButtonColor: '#334155',
    customClass: { popup: 'rounded-[30px]' }
  }).then((result) => {
    if (result.isConfirmed) scrollToHistory()
  })
}
</script>

<template>
  <div class="min-h-screen bg-transparent text-[#CFC9D4] font-sans pb-6 md:p-10">
    <!-- Trang RÚT TIỀN — chỉ giao diện (đen – vàng kim #F6B829 – xám đậm, xanh ngọc #49DCA9 cho trạng thái). Toàn bộ logic ở <script>
         giữ nguyên: số dư (props.userBalance), selectAmount, ảnh QR (triggerQrFileInput / handleQrFileChange / removeQr),
         triggerWithdraw → popup xác nhận 2 bước → handleConfirmWithdraw. Lề ngang lấy theo <main> của App.vue (p-4) như trang chủ;
         khoảng trống dưới cùng cho thanh điều hướng + safe-area đã có ở <main> (pb 96px + env(safe-area-inset-bottom)).
         Comment phải nằm TRONG thẻ gốc: comment ở cấp gốc làm component thành fragment ở bản dev (Transition + fallthrough attrs). -->

    <button @click="router.back()" class="flex items-center gap-1.5 h-9 -ml-1 px-1 mb-1 md:mb-6 text-[#A9A2B0] hover:text-white transition-colors group">
      <svg class="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" /></svg>
      <span class="text-[11px] font-black uppercase tracking-[0.16em]">QUAY LẠI</span>
    </button>

    <div class="max-w-xl mx-auto space-y-3">

      <!-- Card số dư gọn: [icon ví] RÚT TIỀN / SỐ DƯ KHẢ DỤNG / số dư vàng — nền nâu đen, viền vàng mảnh -->
      <div class="rounded-[20px] border border-[#F6B829]/30 bg-[#1D1710] px-4 py-3.5">
        <div class="flex items-center gap-2.5">
          <span class="w-9 h-9 rounded-xl bg-[#F6B829]/15 border border-[#F6B829]/30 flex items-center justify-center shrink-0">
            <svg class="w-5 h-5 text-[#F6B829]" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21 12a2.25 2.25 0 0 0-2.25-2.25H15a3 3 0 1 1-6 0H5.25A2.25 2.25 0 0 0 3 12m18 0v6a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 18v-6m18 0V9M3 12V9m18 0a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 9m18 0V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v3" /></svg>
          </span>
          <h1 class="text-[18px] leading-none tracking-tight">RÚT TIỀN</h1>
        </div>
        <p class="mt-3 text-[#B3ACB9] text-[10.5px] font-bold uppercase tracking-[0.14em]">SỐ DƯ KHẢ DỤNG</p>
        <p class="mt-1 text-[#F6B829] text-[28px] leading-none font-black tracking-tight tabular-nums">{{ formatNumber(userBalance) }} <span class="text-[15px] font-extrabold">xu</span></p>
      </div>

      <div class="rounded-[22px] border border-white/[0.07] bg-[#111017] p-3 md:p-6">
        <!-- Mốc rút: 7 mốc + selectAmount() như cũ. Mốc 150k đã dùng vẫn bấm được (hiện cảnh báo như trước), chỉ trông mờ.
             Nhãn PHỔ BIẾN / ĐÃ DÙNG nằm ở góc trong nút (không đè viền, không làm nút cao thêm). -->
        <div class="flex items-center gap-2 px-0.5">
          <span class="w-1 h-3.5 rounded-full bg-[#F6B829]"></span>
          <p class="text-[#ECE8EF] text-[11px] font-black uppercase tracking-[0.14em]">CHỌN SỐ XU MUỐN RÚT</p>
        </div>
        <div class="mt-2.5 grid grid-cols-2 gap-2">
          <button
            v-for="opt in withdrawOptions"
            :key="opt"
            type="button"
            @click="selectAmount(opt)"
            :aria-disabled="opt === 150000 && withdraw150kUsed"
            :aria-pressed="amount === opt"
            :class="[
              'relative overflow-hidden h-12 rounded-[14px] border px-2 flex items-center justify-center gap-1 transition-colors active:scale-[0.98]',
              opt === 150000 && withdraw150kUsed
                ? 'bg-[#19161C] border-white/[0.05] text-[#6F6876] cursor-not-allowed!'
                : amount === opt
                  ? 'bg-[#F6B829]/[0.12] border-[#F6B829] text-[#F6B829]'
                  : 'bg-[#252028] border-[#3A3341] text-[#F2EEF5] hover:border-[#5A5163]'
            ]"
          >
            <svg v-if="amount === opt" data-check class="w-3.5 h-3.5 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z" clip-rule="evenodd" /></svg>
            <span class="text-[14px] min-[360px]:text-[15px] font-extrabold tracking-tight tabular-nums whitespace-nowrap">{{ formatNumber(opt) }} <span class="text-[12px] font-bold">xu</span></span>
            <span v-if="opt === 500000" class="absolute top-0 right-0 rounded-bl-[10px] bg-[#49DCA9]/15 text-[#49DCA9] text-[8px] font-extrabold tracking-wide leading-none px-1.5 py-[2px]">PHỔ BIẾN</span>
            <span v-if="opt === 150000 && withdraw150kUsed" class="absolute top-0 right-0 rounded-bl-[10px] bg-white/[0.08] text-[#A9A2B0] text-[8px] font-extrabold tracking-wide leading-none px-1.5 py-[2px]">ĐÃ DÙNG</span>
          </button>
        </div>

        <!-- Ảnh QR: khung tải nét đứt → triggerQrFileInput; chọn xong → xem trước gọn (chạm ảnh = openImage, Xóa = removeQr).
             Định dạng ghi theo đúng accept của input (JPG, PNG, WEBP); nén + giới hạn dung lượng vẫn do handleQrFileChange xử lý. -->
        <div class="mt-4 flex items-center gap-2 px-0.5">
          <span class="w-1 h-3.5 rounded-full bg-[#F6B829]"></span>
          <p class="text-[#ECE8EF] text-[11px] font-black uppercase tracking-[0.14em]">TẢI ẢNH QR NGÂN HÀNG</p>
        </div>
        <p class="mt-1.5 px-0.5 text-[#A9A2B0] text-[12px] font-medium leading-normal">
          Vui lòng tải ảnh QR ngân hàng chính chủ để nhận tiền. Ảnh QR cần rõ số tài khoản, ngân hàng và tên người nhận.
        </p>

        <button
          v-if="!qrPreview"
          type="button"
          @click="triggerQrFileInput"
          class="mt-2.5 w-full rounded-[16px] border-[1.5px] border-dashed border-[#F6B829]/40 hover:border-[#F6B829]/70 bg-[#252028] active:bg-[#2B2530] px-3.5 py-3 flex items-center gap-3 text-left transition-colors"
        >
          <span class="w-11 h-11 rounded-xl bg-[#F6B829]/[0.12] border border-[#F6B829]/25 flex items-center justify-center shrink-0">
            <svg class="w-[22px] h-[22px] text-[#F6B829]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" /></svg>
          </span>
          <span class="min-w-0">
            <span class="block text-white text-[14px] font-bold">Chạm để tải ảnh QR</span>
            <span class="block mt-0.5 text-[#958E9C] text-[11.5px] font-medium">Hỗ trợ ảnh JPG, PNG, WEBP</span>
          </span>
        </button>

        <div v-else class="mt-2.5 flex items-center gap-3 rounded-[16px] border border-[#F6B829]/40 bg-[#252028] p-2.5">
          <button type="button" @click="openImage(qrPreview)" class="w-16 h-16 rounded-xl overflow-hidden border border-white/10 bg-white shrink-0 cursor-zoom-in" aria-label="Xem ảnh QR">
            <img :src="qrPreview" class="w-full h-full object-contain" />
          </button>
          <div class="flex-1 min-w-0">
            <p class="flex items-center gap-1.5 text-white text-[13.5px] font-bold">
              <svg class="w-4 h-4 shrink-0 text-[#49DCA9]" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z" clip-rule="evenodd" /></svg>
              Đã chọn ảnh QR
            </p>
            <p class="mt-0.5 text-[#958E9C] text-[11.5px] font-medium">Chạm vào ảnh để xem lớn</p>
          </div>
          <button type="button" @click.stop="removeQr" class="shrink-0 h-9 px-3 rounded-xl border border-rose-400/30 bg-rose-500/10 active:bg-rose-500/20 text-rose-300 text-[12px] font-bold">✕ Xóa</button>
        </div>

        <input type="file" ref="qrFileInput" @change="handleQrFileChange" accept="image/jpeg, image/png, image/jpg, image/webp" class="hidden" />

        <p v-if="qrError" class="mt-2 px-0.5 text-rose-300 text-[12px] font-semibold leading-relaxed">
          ⚠️ {{ qrError }}
        </p>

        <!-- Nút gửi: vẫn là triggerWithdraw (kiểm tra → popup xác nhận 2 bước → handleConfirmWithdraw). Chỉ khoá đúng như cũ
             (đang gửi / đang có lệnh chờ duyệt); chưa chọn mốc, chưa có QR, chưa đủ VIP vẫn bấm được để hiện lý do như trước. -->
        <button
          @click="triggerWithdraw"
          :disabled="isLoading || hasPendingWithdraw"
          :class="[
            'mt-5 w-full h-[52px] rounded-[14px] flex items-center justify-center gap-2 text-[14px] font-black uppercase tracking-[0.08em] transition-colors',
            hasPendingWithdraw
              ? 'bg-[#2A2530] border border-white/[0.06] text-[#8E8795] cursor-not-allowed!'
              : isLoading
                ? 'bg-[#F6B829]/70 text-[#1A1206] cursor-wait!'
                : 'bg-[#F6B829] hover:bg-[#FFC43D] active:bg-[#E5AA1F] text-[#1A1206]'
          ]"
        >
          <svg v-if="isLoading" class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" /><path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" /></svg>
          <svg v-else-if="hasPendingWithdraw" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
          {{ isLoading ? 'ĐANG GỬI YÊU CẦU...' : (hasPendingWithdraw ? 'ĐANG CÓ LỆNH CHỜ DUYỆT' : 'GỬI YÊU CẦU RÚT TIỀN') }}
        </button>
      </div>

      <div ref="historySectionRef" class="rounded-[22px] border border-white/[0.07] bg-[#111017] p-3 md:p-6">
        <div class="flex items-center gap-2 mb-3 px-0.5">
          <span class="w-1 h-4 rounded-full bg-[#49DCA9]"></span>
          <h2 class="text-[15px] uppercase tracking-tight">LỊCH SỬ RÚT TIỀN CỦA BẠN</h2>
        </div>

        <div v-if="!myWithdrawals.length" class="py-8 text-center text-[#8E8795] text-[12.5px] font-medium">
          Bạn chưa có yêu cầu rút tiền nào.
        </div>

        <div v-else class="space-y-2">
          <div v-for="w in myWithdrawals" :key="w.id" class="p-3 bg-[#252028] border border-white/[0.06] rounded-2xl">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div v-if="w.qrImage?.url" @click="openImage(w.qrImage.url)" class="w-11 h-11 rounded-lg overflow-hidden border border-white/10 bg-white cursor-zoom-in flex-shrink-0">
                  <img :src="w.qrImage.url" class="w-full h-full object-contain" />
                </div>
                <div v-else class="w-11 h-11 rounded-lg border border-white/10 flex items-center justify-center text-[#6F6876] text-[8px] font-semibold text-center leading-tight flex-shrink-0 p-1">
                  Chưa có QR
                </div>
                <div class="min-w-0">
                  <p class="text-white text-[15px] font-extrabold tracking-tight tabular-nums">{{ formatNumber(w.amount || 0) }} <span class="text-[12px] font-bold text-[#B3ACB9]">xu</span></p>
                  <p class="text-[#958E9C] text-[11px] font-medium mt-0.5">{{ formatDate(w.createdAt) }}</p>
                </div>
              </div>
              <span :class="['text-[10.5px] font-bold px-2.5 py-1 rounded-full whitespace-nowrap', statusBadgeClass(w.status)]">{{ statusLabel(w.status) }}</span>
            </div>
            <p v-if="w.status === 'rejected' && (w.adminNote || w.rejectReason)" class="mt-2.5 text-rose-300 text-[12px] font-semibold leading-relaxed">
              Lý do từ chối: {{ w.adminNote || w.rejectReason }}
            </p>
            <p v-if="(w.status === 'approved' || w.status === 'paid') && w.paidAt" class="mt-2.5 text-[#49DCA9] text-[12px] font-semibold">
              Đã thanh toán lúc: {{ formatDate(w.paidAt) }}
            </p>
          </div>
        </div>
      </div>

    </div>

    <Transition name="fade">
      <div v-if="selectedImage" class="fixed inset-0 z-[6000] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md cursor-zoom-out" @click="closeImage">
        <button class="absolute top-6 right-6 w-12 h-12 bg-[#252028] border border-white/10 hover:bg-red-600 rounded-full flex items-center justify-center text-white z-[6010]" @click.stop="closeImage">✕</button>
        <img class="max-w-full max-h-[90vh] rounded-2xl object-contain z-[6005] cursor-default bg-white" :src="selectedImage" @click.stop />
      </div>
    </Transition>

    <Transition name="fade">
      <div v-if="showConfirmModal" class="fixed inset-0 z-[6000] flex items-center justify-center px-4">
        <div class="absolute inset-0 bg-black/90 backdrop-blur-md" @click="showConfirmModal = false"></div>

        <!-- Popup xác nhận 2 bước: giữ nguyên nội dung + nút + handler, chỉ đổi màu sang bảng màu mới (bỏ nền navy, glow, shimmer) -->
        <div class="relative w-full max-w-md bg-[#17141B] border border-white/10 rounded-[28px] p-7 md:p-10 text-center shadow-2xl">

          <!-- STEP 1: Thông tin quy đổi -->
          <template v-if="confirmStep === 1">
            <div class="absolute -top-10 left-1/2 -translate-x-1/2">
              <div class="w-20 h-20 bg-[#111017] rounded-full p-2 border-2 border-white/10">
                <div class="w-full h-full bg-[#F6B829] rounded-full flex items-center justify-center text-2xl">
                  🔄
                </div>
              </div>
            </div>

            <h3 class="text-2xl text-white mt-8 mb-2">QUY ĐỔI TIỀN THẬT</h3>
            <p class="text-[#A9A2B0] text-[12px] font-medium mb-5 px-4 text-balance">Hệ thống áp dụng tỉ giá tự động quy đổi: XU&nbsp;÷&nbsp;12</p>

            <div class="bg-[#111017] rounded-2xl py-5 px-4 border border-white/[0.07] mb-6">
              <p class="text-[#F6B829] text-2xl font-black tabular-nums mb-1">{{ formatNumber(amount || 0) }} XU</p>
              <p class="text-[#8E8795] text-[11px] font-bold mb-2">=</p>
              <p class="text-[#49DCA9] text-3xl font-black tabular-nums">{{ formatNumber((amount || 0) / 12) }} VNĐ</p>
            </div>

            <p class="text-[#E9E4EC] text-[13px] leading-relaxed mb-6 font-medium">
              Xác nhận quy đổi XU để chuyển thẳng vào tài khoản ngân hàng của bạn?
            </p>

            <div class="flex gap-3">
              <button @click="showConfirmModal = false" class="flex-1 py-3.5 bg-[#252028] border border-[#3A3341] text-[#CFC9D4] rounded-xl hover:bg-[#2D2731] active:scale-[0.98] transition-all text-xs font-black tracking-widest">
                HỦY
              </button>
              <button @click="confirmStep = 2" class="flex-1 py-3.5 bg-[#F6B829] text-[#1A1206] rounded-xl hover:bg-[#FFC43D] active:scale-[0.98] transition-all text-xs font-black tracking-widest">
                XÁC NHẬN
              </button>
            </div>
          </template>

          <!-- STEP 2: Xác nhận lần cuối -->
          <template v-else>
            <!-- Icon cảnh báo (z-10: nằm trên vạch đỏ ở mép trên popup) -->
            <div class="absolute -top-10 left-1/2 -translate-x-1/2 z-10">
              <div class="w-20 h-20 bg-[#111017] rounded-full p-2 border-2 border-rose-500/40">
                <div class="w-full h-full bg-rose-600 rounded-full flex items-center justify-center text-2xl">
                  ⚠️
                </div>
              </div>
            </div>

            <div class="absolute top-0 left-6 right-6 h-[2px] bg-rose-500/70 rounded-b-full"></div>

            <h3 class="text-xl text-white mt-8 mb-1 uppercase font-black tracking-tight">BẠN CÓ CHẮC KHÔNG?</h3>
            <p class="text-[#A9A2B0] text-[12px] font-medium mb-5 px-2 leading-relaxed">
              Hành động này không thể hoàn tác. Hệ thống sẽ trừ XU và gửi tiền về ngân hàng của bạn.
            </p>

            <!-- Tóm tắt giao dịch -->
            <div class="bg-[#111017] rounded-2xl py-4 px-5 border border-rose-500/20 mb-6 text-left space-y-2.5">
              <div class="flex items-center justify-between">
                <span class="text-[#958E9C] text-[10px] uppercase tracking-widest font-black">Trừ ví</span>
                <span class="text-rose-400 font-black text-sm tabular-nums">-{{ formatNumber(amount || 0) }} XU</span>
              </div>
              <div class="border-t border-white/[0.07]"></div>
              <div class="flex items-center justify-between">
                <span class="text-[#958E9C] text-[10px] uppercase tracking-widest font-black">Nhận về</span>
                <span class="text-[#49DCA9] font-black text-sm tabular-nums">+{{ formatNumber((amount || 0) / 12) }} VNĐ</span>
              </div>
              <div class="border-t border-white/[0.07]" v-if="qrPreview"></div>
              <div class="flex items-center justify-between gap-2" v-if="qrPreview">
                <span class="text-[#958E9C] text-[10px] uppercase tracking-widest font-black flex-shrink-0">Mã QR</span>
                <div class="w-12 h-12 rounded-lg overflow-hidden border border-white/10 bg-white">
                  <img :src="qrPreview" class="w-full h-full object-contain" />
                </div>
              </div>
            </div>

            <div class="flex gap-3">
              <button @click="confirmStep = 1"
                      class="flex-1 py-3.5 bg-[#252028] border border-[#3A3341] text-[#CFC9D4] rounded-xl hover:bg-[#2D2731] active:scale-[0.98] transition-all text-xs font-black tracking-widest">
                QUAY LẠI
              </button>
              <button @click="handleConfirmWithdraw" :disabled="isLoading"
                      class="flex-1 py-3.5 bg-rose-600 text-white rounded-xl hover:bg-rose-500 active:scale-[0.98] transition-all text-xs font-black tracking-widest disabled:opacity-70 disabled:cursor-wait! flex items-center justify-center gap-1.5">
                <svg v-if="isLoading" class="w-3.5 h-3.5 animate-spin shrink-0" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" /><path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" /></svg>
                {{ isLoading ? 'ĐANG GỬI YÊU CẦU...' : 'XÁC NHẬN RÚT TIỀN 🔐' }}
              </button>
            </div>
          </template>

        </div>
      </div>
    </Transition>

  </div>
</template>

<style scoped>
.fade-enter-active, .fade-leave-active { transition: opacity 0.3s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
