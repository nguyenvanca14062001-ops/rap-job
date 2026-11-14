import { ref } from 'vue'

// ============================================================================
// NHẮC DUYỆT ĐƠN (trang Admin) — CHỈ nhắc: không duyệt, không cộng xu, không ghi Firestore, không âm thanh / thông báo hệ điều hành.
// - Chu kỳ bắt đầu khi Admin bấm DUYỆT TẤT CẢ xong (start). Đến hạn (mặc định 2 phút) thì kiểm tra số đơn chờ MỘT lần:
//   có đơn → hiện popup; không có → không hiện, hẹn kiểm tra lại sau 1 chu kỳ. Đóng popup (X / NHẮC LẠI / XEM ĐƠN NGAY) → hẹn lại
//   sau 1 chu kỳ tính từ lúc đóng.
// - Chỉ hiện khi tab trình duyệt đang hiển thị và trang đã "yên" QUIET_MS (không có hộp thoại xác nhận / thao tác duyệt nào đang
//   mở — isBusy) → không bao giờ chen lên trên hộp thoại. Tab đang ẩn thì chờ tab hiện lại mới đếm (số đơn đúng lúc Admin nhìn thấy,
//   không tốn lượt đọc khi không ai xem).
// - Đúng 1 bộ hẹn giờ; mốc là giờ thật (Date.now) → tab chạy nền bị trình duyệt trì hoãn timer thì lúc hiện lại (visibilitychange /
//   focus / pageshow) kiểm tra ngay theo giờ thật. Snapshot realtime hay đổi tab trong trang Admin không làm tính lại mốc.
// - Mốc lưu ở sessionStorage: F5 vẫn giữ chu kỳ, đóng tab là hết, mỗi tab trình duyệt một chu kỳ riêng.
// ============================================================================

export const APPROVAL_REMINDER_INTERVAL_MS = 2 * 60 * 1000

export type PendingCheckResult =
  | { ok: true; count: number; exact: boolean }
  | { ok: false; error: string; atLeast: number }

// Trang phải không có hộp thoại / thao tác duyệt liên tục chừng này mới hiện popup (khoảng hở giữa lúc đóng hộp thoại nhập số xu
// và lúc hiện hộp thoại kết quả của một lượt duyệt cũng được tính là "chưa yên")
const QUIET_MS = 4000
const POLL_MS = 1000
// F5 / mở lại trang khi đã quá hạn: chờ chút cho listener của trang tải xong rồi mới đếm
const RESUME_DELAY_MS = 5000

interface StoredCycle { dueAt: number; lastApprovedAt: number }

export function useApprovalReminder(opts: {
  storageKey: string
  intervalMs?: number
  isBusy: () => boolean
  check: () => Promise<PendingCheckResult>
}) {
  const intervalMs = opts.intervalMs ?? APPROVAL_REMINDER_INTERVAL_MS
  const visible = ref(false)
  const result = ref<PendingCheckResult | null>(null)
  // Thời gian từ lần DUYỆT TẤT CẢ gần nhất tới lúc hiện popup
  const elapsedMs = ref(0)

  let dueAt: number | null = null
  let lastApprovedAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  // Thời điểm bộ hẹn giờ hiện tại lẽ ra phải chạy (để nhận ra hẹn giờ bị trình duyệt trì hoãn khi tab chạy nền)
  let timerAt = 0
  let quietSince = 0
  let checking = false
  // Tăng mỗi lần đặt lại chu kỳ — kết quả đếm của lượt cũ (đang chờ server) bị bỏ qua
  let cycle = 0
  let listening = false
  let disposed = false

  const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

  const storage = (): Storage | null => {
    try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
  }
  const save = () => {
    try {
      const s = storage()
      if (!s) return
      if (dueAt == null) s.removeItem(opts.storageKey)
      else s.setItem(opts.storageKey, JSON.stringify({ dueAt, lastApprovedAt }))
    } catch { /* storage bị chặn: chu kỳ vẫn chạy trong trang, chỉ không giữ được qua F5 */ }
  }
  const load = (): StoredCycle | null => {
    try {
      const raw = storage()?.getItem(opts.storageKey)
      if (!raw) return null
      const v = JSON.parse(raw)
      return Number.isFinite(v?.dueAt) && Number.isFinite(v?.lastApprovedAt) ? { dueAt: v.dueAt, lastApprovedAt: v.lastApprovedAt } : null
    } catch { return null }
  }

  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null } }
  const wakeAfter = (ms: number) => {
    clearTimer()
    const wait = Math.max(0, ms)
    timerAt = Date.now() + wait
    timer = setTimeout(() => { void tick() }, wait)
  }

  const scheduleNext = () => {
    cycle++
    dueAt = Date.now() + intervalMs
    quietSince = 0
    save()
    wakeAfter(intervalMs)
  }

  async function tick() {
    timer = null
    if (disposed || dueAt == null || visible.value || checking) return
    const now = Date.now()
    if (now < dueAt) { wakeAfter(dueAt - now); return }
    if (isHidden()) { quietSince = 0; return }
    if (opts.isBusy()) { quietSince = 0; wakeAfter(POLL_MS); return }
    if (!quietSince) quietSince = now
    if (now - quietSince < QUIET_MS) { wakeAfter(POLL_MS); return }

    const myCycle = cycle
    checking = true
    let res: PendingCheckResult
    try {
      res = await opts.check()
    } catch (e: any) {
      res = { ok: false, error: String(e?.message || e), atLeast: 0 }
    } finally {
      checking = false
    }
    if (disposed || dueAt == null || myCycle !== cycle || visible.value) return
    // Không còn đơn chờ → không hiện; hẹn kiểm tra lại sau 1 chu kỳ
    if (res.ok && res.count <= 0) { scheduleNext(); return }
    // Trong lúc đếm, Admin vừa mở hộp thoại / chuyển tab trình duyệt → chưa hiện; yên lại thì đếm lại
    if (opts.isBusy() || isHidden()) {
      quietSince = 0
      if (!isHidden()) wakeAfter(POLL_MS)
      return
    }
    result.value = res
    elapsedMs.value = lastApprovedAt ? Math.max(0, Date.now() - lastApprovedAt) : intervalMs
    visible.value = true
  }

  // Tab trình duyệt hiện lại / cửa sổ được focus: tính lại theo giờ thật
  const onWake = () => {
    if (disposed || dueAt == null || visible.value || checking || isHidden()) return
    const now = Date.now()
    // Không có hẹn giờ (đang chờ tab hiện lại) → hẹn đúng mốc (đã quá hạn thì chạy ngay)
    if (!timer) wakeAfter(dueAt - now)
    // Hẹn giờ lẽ ra đã chạy mà chưa chạy (trình duyệt trì hoãn khi tab chạy nền) → chạy ngay
    else if (timerAt <= now) wakeAfter(0)
  }
  const listen = () => {
    if (listening || typeof window === 'undefined') return
    listening = true
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    window.addEventListener('pageshow', onWake)
  }
  const unlisten = () => {
    if (!listening) return
    listening = false
    document.removeEventListener('visibilitychange', onWake)
    window.removeEventListener('focus', onWake)
    window.removeEventListener('pageshow', onWake)
  }

  // DUYỆT TẤT CẢ vừa xong → bắt đầu (lại) chu kỳ từ bây giờ
  const start = () => {
    if (disposed) return
    lastApprovedAt = Date.now()
    visible.value = false
    result.value = null
    listen()
    scheduleNext()
  }

  // Đóng popup (nút X, NHẮC LẠI SAU 2 PHÚT, Esc, bấm ra ngoài, hoặc XEM ĐƠN NGAY) → nhắc lại sau 1 chu kỳ nếu vẫn còn đơn chờ
  const snooze = () => {
    if (disposed || dueAt == null) return
    visible.value = false
    scheduleNext()
  }

  // Admin đăng nhập xong (kể cả sau F5): khôi phục chu kỳ đã lưu của tab này
  const resume = () => {
    if (disposed || dueAt != null) return
    const saved = load()
    if (!saved) return
    lastApprovedAt = saved.lastApprovedAt
    dueAt = saved.dueAt
    cycle++
    quietSince = 0
    listen()
    wakeAfter(Math.max(saved.dueAt - Date.now(), RESUME_DELAY_MS))
  }

  // Đăng xuất: bỏ hẳn chu kỳ (xoá mốc đã lưu)
  const reset = () => {
    cycle++
    clearTimer()
    dueAt = null
    lastApprovedAt = 0
    quietSince = 0
    visible.value = false
    result.value = null
    save()
    unlisten()
  }

  // Rời trang Admin / đóng trang: dừng bộ hẹn giờ + gỡ listener — không còn tác vụ chạy nền (mốc đã lưu giữ cho lần mở lại / F5)
  const dispose = () => {
    disposed = true
    cycle++
    clearTimer()
    unlisten()
  }

  return { visible, result, elapsedMs, start, snooze, resume, reset, dispose }
}
