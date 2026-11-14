<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { auth, db } from '@/firebase'
import { onAuthStateChanged, signOut, signInWithEmailAndPassword } from "firebase/auth"
import { collection, query, orderBy, onSnapshot, doc, updateDoc, deleteDoc, getDoc, setDoc, increment, limit, where, getDocs, addDoc, serverTimestamp, Timestamp, getCountFromServer, runTransaction } from "firebase/firestore"
import type { Query } from "firebase/firestore"
import Swal from 'sweetalert2'
import { jobsData } from '@/data/jobs'
import { getReportImages } from '@/utils/reportImages'
import { normalizePhone } from '@/utils/phone'
import { normalizeUsername } from '@/utils/username'
import { useAdminReportSources } from '@/composables/useAdminReportSources'
import type { ReportMode, ReportTab } from '@/composables/useAdminReportSources'
import { useApprovalReminder } from '@/composables/useApprovalReminder'
import type { PendingCheckResult } from '@/composables/useApprovalReminder'
import { ABBANK_REFERRAL_JOB_ID, ABBANK_REFERRAL_REWARD } from '@/utils/referralAbbank'
import { MOMO_REFERRAL_JOB_ID, MOMO_REFERRAL_REWARD } from '@/utils/referralMomo'
import { LPBANK_PLUS_REFERRAL_JOB_ID, LPBANK_PLUS_REFERRAL_REWARD } from '@/utils/referralLpbankPlus'
import { SHOPEE_PAY_REFERRAL_JOB_ID, SHOPEE_PAY_REFERRAL_REWARD } from '@/utils/referralShopeePay'
import { TPBANK_REFERRAL_JOB_ID, TPBANK_REFERRAL_REWARD } from '@/utils/referralTpbank'
import { TPBANK_NEW_REFERRAL_JOB_ID, TPBANK_NEW_REFERRAL_REWARD } from '@/utils/referralTpbankNew'
import { THREADS_COMMENT_JOB_ID, THREADS_COMMENT_REJECT_REASONS, threadsProfileUrl } from '@/utils/threadsComment'
import { THREADS_SEEDING_JOB_ID, THREADS_SEEDING_REJECT_REASONS, parseThreadsPostUrl } from '@/utils/threadsSeeding'
import DailyThreadReportsTab from '@/components/admin/DailyThreadReportsTab.vue'
import DailyThreadsGuideConfigTab from '@/components/admin/DailyThreadsGuideConfigTab.vue'
import StorageCleanupTab from '@/components/admin/StorageCleanupTab.vue'
import PostThreadsJobConfigTab from '@/components/admin/PostThreadsJobConfigTab.vue'
import ThreadsCountReportsTab from '@/components/admin/ThreadsCountReportsTab.vue'
import ApprovalReminderModal from '@/components/admin/ApprovalReminderModal.vue'

const dailyThreadReportsCount = ref(0)
// Số đơn chờ của tab DUYỆT THREADS – SEEDING (BÌNH LUẬN DẠO + ĐĂNG BÀI THREADS – SEEDING) — tab tự báo lên qua listener riêng
const threadsCountPendingCount = ref(0)

const reports = ref<any[]>([])
const withdrawals = ref<any[]>([])
const dailyNotes = ref<any[]>([])
const usersMap = ref<Record<string, any>>({})
const isLoading = ref(true)
const isCheckingAuth = ref(true)
const isLoggedIn = ref(false)
const loginEmail = ref('')
const loginPassword = ref('')
const loginError = ref('')
const isLoginLoading = ref(false)
const router = useRouter()

const loginAdmin = async () => {
  loginError.value = ''
  if (!loginEmail.value || !loginPassword.value) {
    loginError.value = 'Vui lòng nhập đầy đủ email và mật khẩu.'
    return
  }
  isLoginLoading.value = true
  try {
    await signInWithEmailAndPassword(auth, loginEmail.value, loginPassword.value)
  } catch (e: any) {
    const code = e.code || ''
    if (code === 'auth/user-not-found' || code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
      loginError.value = 'Email hoặc mật khẩu không đúng.'
    } else if (code === 'auth/too-many-requests') {
      loginError.value = 'Đăng nhập thất bại quá nhiều lần. Vui lòng thử lại sau.'
    } else {
      loginError.value = 'Đăng nhập thất bại: ' + e.message
    }
  } finally {
    isLoginLoading.value = false
  }
}

const activeTab = ref('app_jobs')
const siteFilter = ref('all')
const statusFilter = ref('pending')
// LỌC SITE: 'all' = mọi site kể cả chưa gắn; 'none' = đơn / yêu cầu không có field site (vd đơn VIP ngân hàng — form gửi
// đơn không ghi site)
const siteMatches = (item: any) => siteFilter.value === 'all' || (siteFilter.value === 'none' ? !item?.site : item?.site === siteFilter.value)

const selectedImage = ref<string | null>(null)
const openImage = (img: string) => { selectedImage.value = img }
const closeImage = () => { selectedImage.value = null }

const selectedReportId = ref<string | null>(null)
const showRejectPopup = ref(false)
const rejectReason = ref('')

// ============================================================================
// 1. DASHBOARD THỐNG KÊ
// ============================================================================
const statsTodayTotal = ref(0)
const statsTodayAppTotal = ref(0)
const isStatsLoading = ref(false)

const loadDashboardStats = async () => {
  isStatsLoading.value = true
  try {
    const now = new Date()
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    statsTodayTotal.value = 0
    statsTodayAppTotal.value = 0
    const qBase = query(collection(db, "reports"), where("createdAt", ">=", Timestamp.fromDate(startOfDay)), where("status", "in", ["approved", "collected"]))
    // Đếm đơn VIP trên TOÀN BỘ đơn hôm nay (trước đây chỉ trong 100 đơn đầu → thẻ APP NGÂN HÀNG HÔM NAY thiếu khi > 100 đơn)
    const [countSnap, detailSnap] = await Promise.all([
      getCountFromServer(qBase),
      getDocs(qBase)
    ])
    statsTodayTotal.value = countSnap.data().count
    detailSnap.forEach(doc => {
      const data = doc.data()
      if (isAppJob(data)) statsTodayAppTotal.value++
    })
  } catch (err) { console.error("Lỗi tải thống kê:", err) }
  finally { isStatsLoading.value = false }
}

const updateLocalStatsOnApprove = (report: Record<string, any>) => {
  statsTodayTotal.value++
  if (isAppJob(report)) statsTodayAppTotal.value++
}

// ============================================================================
// 2. SỔ TAY ĐỐI SOÁT
// ============================================================================
const saveDailyNote = async () => {
  const now = new Date()
  const dateStr = `Ngày ${now.getDate()}/${now.getMonth() + 1}`
  let detailArr: string[] = []
  for (const val of Object.values(statsAppBreakdown.value)) {
    if (val.today > 0) detailArr.push(`${val.today} ${val.title}`)
  }
  const finalContent = detailArr.length > 0 ? detailArr.join(' - ') : "Chưa có đơn app nào."
  const { isConfirmed } = await Swal.fire({ title: 'CHỐT SỔ HÔM NAY?', text: `${dateStr}: ${finalContent}`, icon: 'question', showCancelButton: true, confirmButtonText: 'LƯU VÀO SỔ TAY', confirmButtonColor: '#10b981' })
  if (isConfirmed) {
    try {
      await addDoc(collection(db, "admin_notes"), { dateLabel: dateStr, content: finalContent, totalToday: statsTodayTotal.value, createdAt: serverTimestamp() })
      Swal.fire('Đã Lưu!', 'Dữ liệu đã được cất vào sổ tay.', 'success')
    } catch (e) { alert("Lỗi lưu note: " + e) }
  }
}

const deleteNote = async (id: string) => {
  if (confirm("Xóa dòng note này?")) await deleteDoc(doc(db, "admin_notes", id))
}

// ============================================================================
// 3. TÌM KIẾM — tra thẳng Firestore, không chỉ trong các đơn đang tải: UID / mã đơn đầy đủ, tên đăng nhập (usernames/{tên chuẩn
// hóa}), username / họ tên khớp 1 phần trong hồ sơ đã tải, SĐT mọi dạng (0… / 84… / +84…) trên đơn (phoneRef, SĐT đăng ký ngân
// hàng, SĐT hồ sơ web, SĐT bạn bè được giới thiệu) và trên hồ sơ users. Kết quả realtime, mọi trạng thái, mỗi truy vấn tối đa
// SEARCH_LIMIT đơn (chạm giới hạn thì báo).
// ============================================================================
const searchQuery = ref('')
const SEARCH_LIMIT = 200
const searchInfo = ref<{ by: string[]; limitHit: boolean; error: string }>({ by: [], limitHit: false, error: '' })
let searchUnsubs: (() => void)[] = []
let searchToken = 0
// Listener rút tiền của kết quả tìm — chỉ mở lại khi danh sách uid đổi (trước đây mỗi lần đơn tìm được cập nhật lại mở thêm
// 1 listener mà không hủy listener cũ → tích lũy listener, dữ liệu tìm kiếm cũ ghi đè tab RÚT TIỀN)
let unsubSearchWithdrawals: (() => void) | null = null
let searchWithdrawalsKey: string | null = null

const stopSearchListeners = () => {
  searchToken++
  searchUnsubs.forEach(unsub => unsub())
  searchUnsubs = []
  if (unsubSearchWithdrawals) { unsubSearchWithdrawals(); unsubSearchWithdrawals = null }
  searchWithdrawalsKey = null
}

const isPhoneLike = (text: string) => /^[\d\s.+()-]+$/.test(text)
// SĐT về 1 dạng: chỉ chữ số, 84xxxxxxxxx → 0xxxxxxxxx, 9 số thiếu 0 đầu → thêm 0 (giống tab DUYỆT THREADS – SEEDING)
const canonicalPhone = (value: any) => {
  const digits = normalizePhone(value)
  if (digits.startsWith('84') && digits.length >= 11) return '0' + digits.slice(2)
  if (digits.length === 9 && !digits.startsWith('0')) return '0' + digits
  return digits
}
const phoneVariants = (text: string) => {
  const national = canonicalPhone(text).replace(/^0/, '')
  return [...new Set([text, normalizePhone(text), '0' + national, '84' + national, '+84' + national])].filter(Boolean)
}

// Hồ sơ users của các đơn đang hiển thị — mỗi uid chỉ tải 1 lần (danh sách đơn cập nhật liên tục)
const requestedUserUids = new Set<string>()
const fetchMissingUsers = async (list: any[]) => {
  const missing = [...new Set(list.flatMap((r: any) => [r.uid, r.repairedUserUid]))]
    .filter((uid: any) => uid && !usersMap.value[uid] && !requestedUserUids.has(uid)) as string[]
  if (!missing.length) return
  missing.forEach(uid => requestedUserUids.add(uid))
  const results = await Promise.all(missing.map(uid => getDoc(doc(db, "users", uid)).catch(() => { requestedUserUids.delete(uid); return null })))
  const updated = { ...usersMap.value }
  results.forEach(d => { if (d?.exists()) updated[d.id] = d.data() })
  usersMap.value = updated
}

const handleSearch = async () => {
  const text = searchQuery.value.trim()
  if (!text) { loadData(statusFilter.value); return }
  isLoading.value = true
  reportSources.stop()
  if (unsubWithdrawals) { unsubWithdrawals(); unsubWithdrawals = null }
  stopSearchListeners()
  const token = searchToken
  const by: string[] = []
  const getTime = (t: any) => t?.toDate ? t.toDate().getTime() : new Date(t || 0).getTime()
  const reportsCol = collection(db, "reports")

  // 1) UID ứng viên: hồ sơ đã tải khớp 1 phần + UID gõ thẳng + tên đăng nhập + SĐT trên hồ sơ users
  const uids = new Set<string>()
  const lowerText = text.toLowerCase()
  for (const uid in usersMap.value) {
    const user = usersMap.value[uid]
    const uname = user.username ? String(user.username).toLowerCase() : ''
    const fname = user.fullName ? String(user.fullName).toLowerCase() : ''
    if (uname.includes(lowerText) || fname.includes(lowerText)) uids.add(uid)
  }
  if (uids.size) by.push('username / họ tên')
  const looksLikeId = /^[A-Za-z0-9]{20,40}$/.test(text)
  if (looksLikeId) { uids.add(text); by.push('UID / mã đơn') }
  const digits = normalizePhone(text)
  const phones = isPhoneLike(text) && digits.length >= 6 ? phoneVariants(text) : []
  const userKey = normalizeUsername(text)
  const lookups: Promise<void>[] = []
  if (!isPhoneLike(text) && userKey.length >= 3 && userKey.length <= 60 && !userKey.includes('/')) {
    lookups.push(getDoc(doc(db, 'usernames', userKey)).then(snap => {
      const uid = snap.exists() ? String(snap.data()?.uid || '') : ''
      if (uid) { uids.add(uid); by.push('tên đăng nhập') }
    }).catch(e => console.warn('[Admin] Không tra được tên đăng nhập:', e)))
  }
  if (phones.length) {
    by.push('SĐT')
    lookups.push(Promise.all([
      getDocs(query(collection(db, 'users'), where('phone', 'in', phones), limit(5))),
      getDocs(query(collection(db, 'users'), where('phoneRef', 'in', phones), limit(5))),
    ]).then(snaps => {
      const found: Record<string, any> = {}
      snaps.forEach(s => s.docs.forEach(d => { found[d.id] = d.data(); uids.add(d.id) }))
      if (Object.keys(found).length) usersMap.value = { ...usersMap.value, ...found }
    }).catch(e => console.warn('[Admin] Không tra được hồ sơ theo SĐT:', e)))
  }
  searchInfo.value = { by, limitHit: false, error: '' }
  await Promise.all(lookups)
  if (token !== searchToken) return
  const uidList = [...uids].slice(0, 30)

  // 2) Listener realtime cho từng kiểu tra — gộp theo mã đơn
  const resultSets: Record<string, any[]> = {}
  const limitHits = new Set<string>()
  let waiting = 0
  const syncSearchWithdrawals = (data: any[]) => {
    const list = uidList.length ? uidList : (data[0]?.uid ? [data[0].uid] : [])
    const key = list.join(',')
    if (key === searchWithdrawalsKey) return
    searchWithdrawalsKey = key
    if (unsubSearchWithdrawals) { unsubSearchWithdrawals(); unsubSearchWithdrawals = null }
    if (!list.length) { withdrawals.value = []; return }
    unsubSearchWithdrawals = onSnapshot(query(collection(db, "withdrawals"), where("uid", "in", list)), (snapWith) => {
      if (token !== searchToken) return
      const wData = snapWith.docs.map(d => ({ id: d.id, ...d.data() })) as any[]
      wData.sort((a, b) => getTime(b.createdAt) - getTime(a.createdAt))
      withdrawals.value = wData
    }, (e) => {
      console.error('[Admin] Lỗi tìm rút tiền:', e)
      searchInfo.value = { ...searchInfo.value, error: `${e.code}: ${e.message}` }
    })
  }
  const merge = () => {
    if (token !== searchToken) return
    const map = new Map<string, any>()
    Object.values(resultSets).forEach(list => list.forEach(r => map.set(r.id, r)))
    const data = [...map.values()].sort((a, b) => getTime(b.createdAt) - getTime(a.createdAt))
    reports.value = data
    searchInfo.value = { ...searchInfo.value, limitHit: limitHits.size > 0 }
    if (waiting <= 0) isLoading.value = false
    syncSearchWithdrawals(data)
    fetchMissingUsers(data)
  }
  const watchSearch = (key: string, subscribe: (onList: (list: any[], full: boolean) => void, onErr: (e: any) => void) => () => void) => {
    waiting++
    let first = true
    const settle = () => { if (first) { first = false; waiting-- } }
    searchUnsubs.push(subscribe((list, full) => {
      if (token !== searchToken) return
      resultSets[key] = list
      if (full) limitHits.add(key); else limitHits.delete(key)
      settle()
      merge()
    }, (e) => {
      if (token !== searchToken) return
      console.error(`[Admin] Lỗi tìm kiếm (${key}):`, e)
      searchInfo.value = { ...searchInfo.value, error: `${e.code}: ${e.message}` }
      settle()
      merge()
    }))
  }
  const watchQuery = (key: string, q: Query, max: number) =>
    watchSearch(key, (onList, onErr) => onSnapshot(q, snap => onList(snap.docs.map(d => ({ id: d.id, ...d.data() })), snap.size >= max), onErr))

  if (uidList.length) {
    watchQuery('uid', query(reportsCol, where("uid", "in", uidList), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
    // Đơn Admin đã gắn sang hồ sơ ví này (GẮN HỒ SƠ VÍ THỦ CÔNG)
    watchQuery('repairedUid', query(reportsCol, where("repairedUserUid", "in", uidList), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
  }
  if (looksLikeId) {
    watchSearch('docId', (onList, onErr) => onSnapshot(doc(reportsCol, text), snap => onList(snap.exists() ? [{ id: snap.id, ...snap.data() }] : [], false), onErr))
  }
  if (phones.length) {
    watchQuery('phoneRef', query(reportsCol, where("phoneRef", "in", phones), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
    watchQuery('bankPhone', query(reportsCol, where("bankRegisteredPhone", "in", phones), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
    watchQuery('webPhone', query(reportsCol, where("userPhoneRef", "in", phones), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
    // Đơn giới thiệu bạn bè theo SĐT bạn bè được giới thiệu
    const friendPhones = [...new Set([digits, canonicalPhone(text), '84' + canonicalPhone(text).replace(/^0/, '')])].filter(Boolean)
    watchQuery('friendPhone', query(reportsCol, where("friendPhoneNormalized", "in", friendPhones), limit(50)), 50)
  } else if (!uidList.length && !looksLikeId) {
    // Giữ cách tìm cũ khi không khớp user nào: SĐT đúng nguyên chuỗi trên đơn
    watchQuery('phoneRefExact', query(reportsCol, where("phoneRef", "==", text), limit(SEARCH_LIMIT)), SEARCH_LIMIT)
  }
  if (!waiting) { reports.value = []; withdrawals.value = []; isLoading.value = false }
}

// ============================================================================
// 4. BULK APPROVE / REJECT
// ============================================================================
const selectedOtherJobs = ref<string[]>([])
const selectedAppJobs = ref<string[]>([])

watch(activeTab, () => { selectedOtherJobs.value = []; selectedAppJobs.value = [] })

// Job thưởng theo SỐ LƯỢNG (BÌNH LUẬN DẠO: số bình luận, ĐĂNG BÀI THREADS – SEEDING: số lượt trả lời) — Admin nhập số hợp lệ
// khi duyệt lẻ; đơn dùng chung field commentCount / verifiedCommentCount / rewardPerComment
const COUNT_REWARD_JOB_IDS = [THREADS_COMMENT_JOB_ID, THREADS_SEEDING_JOB_ID]
const isCountRewardJob = (jobId: any) => COUNT_REWARD_JOB_IDS.includes(jobId)
const countUnit = (jobId: any) => jobId === THREADS_SEEDING_JOB_ID ? 'lượt trả lời' : 'bình luận'

// Đơn chờ duyệt chọn được để duyệt hàng loạt — trừ đơn thưởng theo số lượng: phải duyệt lẻ bằng nút 💰 Cộng xu để nhập số
// hợp lệ (duyệt hàng loạt chỉ cộng đúng mức thưởng của 1 bình luận / 1 lượt trả lời)
const bulkSelectableOtherReports = computed(() => filteredOtherReports.value.filter(r => r.status === 'pending' && !isCountRewardJob(r.jobId)))
const isAllOtherJobsSelected = computed(() => {
  const pending = bulkSelectableOtherReports.value
  return pending.length > 0 && selectedOtherJobs.value.length === pending.length
})
const isAllAppJobsSelected = computed(() => {
  const pending = filteredAppReports.value.filter(r => r.status === 'pending')
  return pending.length > 0 && selectedAppJobs.value.length === pending.length
})

const toggleAllOtherJobs = (e: Event) => {
  const checked = (e.target as HTMLInputElement).checked
  selectedOtherJobs.value = checked ? bulkSelectableOtherReports.value.map(r => r.id) : []
}
const toggleAllAppJobs = (e: Event) => {
  const checked = (e.target as HTMLInputElement).checked
  selectedAppJobs.value = checked ? filteredAppReports.value.filter(r => r.status === 'pending').map(r => r.id) : []
}

const bulkRejectAppJobs = async () => {
  if (!selectedAppJobs.value.length) return
  const { value: reason, isConfirmed } = await Swal.fire({ title: `TỪ CHỐI ${selectedAppJobs.value.length} ĐƠN?`, input: 'text', inputPlaceholder: 'VD: Ảnh mờ, sai thông tin...', icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', cancelButtonText: 'HỦY', confirmButtonText: 'TỪ CHỐI TẤT CẢ ❌' })
  if (isConfirmed) {
    try {
      Swal.fire({ title: 'ĐANG XỬ LÝ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() })
      for (const id of selectedAppJobs.value) {
        const rp = reports.value.find(r => r.id === id)
        if (!rp || rp.status !== 'pending') continue
        await updateDoc(doc(db, "reports", id), { status: 'rejected', note: reason || 'Thông tin không chính xác' })
      }
      selectedAppJobs.value = []
      Swal.fire('HOÀN TẤT!', 'Đã từ chối tất cả đơn đã chọn!', 'success')
    } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
  }
}

const bulkApproveOtherJobs = async () => {
  if (!selectedOtherJobs.value.length) return
  const { isConfirmed } = await Swal.fire({ title: `DUYỆT ${selectedOtherJobs.value.length} ĐƠN?`, icon: 'warning', showCancelButton: true, confirmButtonColor: '#3b82f6', cancelButtonText: 'HỦY', confirmButtonText: 'DUYỆT LUÔN 🚀' })
  if (isConfirmed) {
    try {
      Swal.fire({ title: 'ĐANG XỬ LÝ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() })

      for (const id of selectedOtherJobs.value) {
        const rp = reports.value.find(r => r.id === id)
        if (!rp || rp.status !== 'pending') continue
        // Đơn thưởng theo số lượng không duyệt hàng loạt (xem bulkSelectableOtherReports) — chặn thêm lần nữa ở đây
        if (isCountRewardJob(rp.jobId)) continue
        // Lấy từ cấu hình job đáng tin cậy — không dùng rp.reward (client-submitted).
        const reward = getTrustedReward(rp.jobId)

        let committed = false
        await runTransaction(db, async (tx) => {
          const reportRef = doc(db, "reports", id)
          const reportSnap = await tx.get(reportRef)
          if (!reportSnap.exists() || reportSnap.data().status !== 'pending') return

          const userRef = doc(db, "users", rp.uid)
          tx.set(userRef, { balance: increment(reward) }, { merge: true })
          tx.update(reportRef, { status: 'approved', approvedAt: serverTimestamp() })
          committed = true
        })

        if (committed) updateLocalStatsOnApprove(rp)
      }
      selectedOtherJobs.value = []
      Swal.fire('THÀNH CÔNG!', 'Đã duyệt xong!', 'success')
    } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
  }
}

// ============================================================================
// 5. KÉO DỮ LIỆU FIREBASE
// ============================================================================
let unsubWithdrawals: any = null
let unsubAdminNotes: any = null
// Tab RÚT TIỀN: lỗi listener + đã chạm giới hạn số yêu cầu tải (có thể còn yêu cầu khác chưa hiện)
const withdrawalsError = ref('')
const withdrawalsLimit = ref(150)
const withdrawalsLimitHit = ref(false)

const loadData = (newStatus: string) => {
  if (searchQuery.value.trim() !== '') return
  isLoading.value = true
  stopSearchListeners()
  if (unsubWithdrawals) unsubWithdrawals()
  if (unsubAdminNotes) unsubAdminNotes()
  if (import.meta.env.DEV) console.log(`[Firestore] START admin listeners — reports theo nhóm jobId (useAdminReportSources), withdrawals limit(${newStatus === 'all' ? 100 : 150}), status: ${newStatus}`)
  const getTime = (t: any) => t?.toDate ? t.toDate().getTime() : (t ? new Date(t).getTime() : Date.now() + 15000)
  // Đơn 2 tab APP NGÂN HÀNG / JOB KHÁC: listener riêng theo nhóm jobId + trạng thái, đối chiếu số đếm trên server
  reportSources.start(newStatus as ReportMode)
  const withdrawLimit = newStatus === 'all' ? 100 : 150
  withdrawalsLimit.value = withdrawLimit
  withdrawalsLimitHit.value = false
  withdrawalsError.value = ''
  let qWith = newStatus === 'all'
    ? query(collection(db, "withdrawals"), orderBy("createdAt", "desc"), limit(withdrawLimit))
    : query(collection(db, "withdrawals"), where("status", "==", newStatus), limit(withdrawLimit))
  unsubWithdrawals = onSnapshot(qWith, async (snap) => {
    let data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    data.sort((a: any, b: any) => getTime(b.createdAt) - getTime(a.createdAt))
    withdrawals.value = data
    withdrawalsLimitHit.value = snap.size >= withdrawLimit
    withdrawalsError.value = ''
    const missingUids = [...new Set(data.map((w: any) => w.uid).filter((uid: string) => uid && !usersMap.value[uid]))]
    if (missingUids.length > 0) {
      const results = await Promise.all(missingUids.map((uid: string) => getDoc(doc(db, "users", uid))))
      const updated = { ...usersMap.value }
      results.forEach(d => { if (d.exists()) updated[d.id] = d.data() })
      usersMap.value = updated
    }
  }, (e) => { console.error('LỖI TẢI RÚT TIỀN:', e); withdrawalsError.value = `${e.code}: ${e.message}` })
  unsubAdminNotes = onSnapshot(query(collection(db, "admin_notes"), limit(50)), (snap) => {
    let notes = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    notes.sort((a: any, b: any) => getTime(b.createdAt) - getTime(a.createdAt))
    dailyNotes.value = notes
  })
}

watch(statusFilter, (val) => { if (!isCheckingAuth.value) { searchQuery.value = ''; loadData(val) } })

// ============================================================================
// 6. VIDEO TAB — Firebase Storage MP4
// ============================================================================
const videoReports = ref<any[]>([])
const videoStatusFilter = ref('pending')
const isVideoLoading = ref(false)
const playingVideoUrl = ref<string | null>(null)
let unsubVideos: any = null

const loadVideoReports = () => {
  isVideoLoading.value = true
  if (unsubVideos) unsubVideos()
  const q = videoStatusFilter.value === 'all'
    ? query(collection(db, "video_reports"), orderBy("createdAt", "desc"), limit(100))
    : query(collection(db, "video_reports"), where("status", "==", videoStatusFilter.value), orderBy("createdAt", "desc"), limit(100))
  unsubVideos = onSnapshot(q, (snap) => {
    videoReports.value = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    isVideoLoading.value = false
  }, (e) => { console.error("LỖI VIDEO:", e); isVideoLoading.value = false })
}

watch(videoStatusFilter, () => { if (activeTab.value === 'videos') loadVideoReports() })
watch(activeTab, (tab) => { if (tab === 'videos') loadVideoReports() })

const filteredVideoReports = computed(() =>
  videoReports.value.filter(v => siteMatches(v))
)

const approveVideoReport = async (vr: any) => {
  const reward = Number(String(vr.reward || '0').replace(/\D/g, '')) || 0
  const { isConfirmed } = await Swal.fire({
    title: 'DUYỆT VIDEO NÀY?',
    text: `Cộng ${reward.toLocaleString()} XU cho ${vr.fullName || 'khách hàng'}?`,
    icon: 'question', showCancelButton: true,
    confirmButtonColor: '#10b981', confirmButtonText: 'DUYỆT ✅', cancelButtonText: 'HỦY'
  })
  if (!isConfirmed) return
  try {
    await updateDoc(doc(db, "users", vr.uid), { balance: increment(reward) })
    await updateDoc(doc(db, "video_reports", vr.id), { status: 'approved', approvedAt: serverTimestamp() })
    Swal.fire('ĐÃ DUYỆT!', `Đã cộng ${reward.toLocaleString()} XU.`, 'success')
  } catch (e) { alert("LỖI: " + e) }
}

const rejectVideoReport = async (vr: any) => {
  const { value: reason, isConfirmed } = await Swal.fire({
    title: 'TỪ CHỐI VIDEO?', input: 'text', inputPlaceholder: 'Lý do từ chối...',
    icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: 'TỪ CHỐI ❌'
  })
  if (!isConfirmed) return
  try {
    await updateDoc(doc(db, "video_reports", vr.id), { status: 'rejected', note: reason || 'Video không hợp lệ' })
  } catch (e) { alert("LỖI: " + e) }
}

const deleteVideoReport = async (id: string) => {
  if (!confirm("XÓA VIDEO REPORT NÀY?")) return
  try { await deleteDoc(doc(db, "video_reports", id)) } catch (e) { alert("LỖI: " + e) }
}

// ============================================================================
// 7. VIP JOBS MANAGEMENT
// ============================================================================
const vipJobs = ref<any[]>([])
const isVipJobsLoading = ref(false)
const isSeedingVipJobs = ref(false)
const editingVipJob = ref<Record<string, any>>({})
const newVipJobId = ref('')
let unsubVipJobs: any = null

const VIP_JOB_IDS = ['referral-friends', 'referral-hub', 'liobank', 'app-chung-khoan-3', 'app-chung-khoan-4', 'msb-bank', 'vpbank', 'app-chung-khoan', 'app-chung-khoan-2', 'abbank', 'tpbank', 'tpbank-new', 'lpbank-plus', 'vietcombank', 'mbv-bank', 'shopee-pay', 'momo', MOMO_REFERRAL_JOB_ID, ABBANK_REFERRAL_JOB_ID, LPBANK_PLUS_REFERRAL_JOB_ID, SHOPEE_PAY_REFERRAL_JOB_ID, TPBANK_REFERRAL_JOB_ID, TPBANK_NEW_REFERRAL_JOB_ID]

// Các job VIP ngân hàng/chứng khoán không tự điền họ tên/SĐT từ hồ sơ web — report của các job này
// tách riêng "thông tin chủ tài khoản ngân hàng" (bankAccountHolderName/bankRegisteredPhone) khỏi
// "hồ sơ web thật" (userFullName/userPhoneRef) để admin đối soát rõ ràng.
const BANK_ACCOUNT_JOB_IDS = ['vietcombank', 'mbv-bank', 'shopee-pay', 'lpbank-plus', 'abbank', 'tpbank', 'tpbank-new']

// Doc ID cũ trùng tên hiển thị "GIỚI THIỆU BẠN BÈ ABBANK" với job referral_abbank chuẩn — popup/trang
// ABBANK ngoài user chỉ đọc doc này khi CHƯA có doc referral_abbank. Sửa ABBANK thì hãy sửa job có
// ID đúng là "referral_abbank" (không phải "referral-hub") để chắc chắn cập nhật ra ngoài user.
const LEGACY_VIP_JOB_IDS = ['referral-hub']

// Job thường (tab JOB KHÁC): mọi jobId đang / đã từng ghi vào `reports` — jobs.ts (kể cả follow-cgv, poster-design đã gỡ khỏi
// web nhưng còn đơn cũ) + job cũ không còn trong jobs.ts (google-map, zalo_kokomi). Đơn có jobId ngoài 3 danh sách (VIP / thường /
// Threads) hoặc thiếu jobId (đơn trước 20/05/2026) vẫn được tìm qua bước quét bổ sung của useAdminReportSources — thêm job mới vào
// đây để khỏi phải quét.
const OTHER_JOB_IDS = ['follow-cgv', 'review-cinema', 'checkin-cinema', 'survey-cinema', 'join-zalo', 'view-tiktok', 'view-youtube', 'music-vote', 'poster-design', 'story-choice', 'post-threads', 'daily_threads', 'seeding-vinfast', 'google-map', 'zalo_kokomi']

// Nguồn đơn 2 tab APP NGÂN HÀNG / JOB KHÁC — reports.value là danh sách gộp nên duyệt / từ chối / duyệt hàng loạt giữ nguyên
const reportSources = useAdminReportSources({
  db,
  appJobIds: VIP_JOB_IDS,
  otherJobIds: OTHER_JOB_IDS,
  hiddenJobIds: COUNT_REWARD_JOB_IDS,
  isAppJob: (r: any) => isAppJob(r),
  onDocs: (list, ready) => {
    reports.value = list
    if (ready) isLoading.value = false
    fetchMissingUsers(list)
  },
})
const reportSourceState = reportSources.state
const REPORT_STATUS_LABELS: Record<string, string> = { pending: 'đang chờ duyệt', all: 'trong lịch sử (mọi trạng thái)', approved: 'đã duyệt', rejected: 'bị hủy' }
const activeReportTab = computed<ReportTab | null>(() => activeTab.value === 'app_jobs' ? 'app' : activeTab.value === 'other_jobs' ? 'other' : null)
const activeTabSource = computed(() => activeReportTab.value ? reportSourceState.value.tabs[activeReportTab.value] : null)
const reportShownCount = (tab: ReportTab) => tab === 'app' ? filteredAppReports.value.length : filteredOtherReports.value.length
// Số trên nút tab: tổng thật (đã tải + còn trên server) khi đang xem mọi site; ⚠ = chưa tải / chưa đối chiếu đủ, ! = lỗi tải
const reportTabBadge = (tab: ReportTab) => {
  const shown = reportShownCount(tab)
  if (searchQuery.value.trim()) return String(shown)
  const st = reportSourceState.value
  const t = st.tabs[tab]
  if (t.errors.length) return '!'
  if (!st.active || !t.ready) return '…'
  if (t.complete) return String(shown)
  if (!t.checked) return `${shown} …`
  const n = siteFilter.value === 'all' && t.total != null ? t.total : shown
  const more = t.total == null || st.unknown == null || st.unknown > 0 || siteFilter.value !== 'all'
  return `${n}${more ? '+' : ''} ⚠`
}
const reportEmptyText = computed(() => {
  const t = activeTabSource.value
  if (searchQuery.value.trim() || !t) return 'KHÔNG CÓ DỮ LIỆU.'
  if (t.errors.length) return 'KHÔNG TẢI ĐƯỢC DỮ LIỆU — XEM LỖI PHÍA TRÊN, DANH SÁCH CÓ THỂ ĐANG THIẾU ĐƠN.'
  if (!t.complete) return 'CHƯA THẤY ĐƠN NÀO TRONG PHẦN ĐÃ TẢI — XEM CẢNH BÁO PHÍA TRÊN.'
  return 'KHÔNG CÓ DỮ LIỆU.'
})
const formatClock = (ms: number) => ms ? new Date(ms).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''
const reportSourceLabel = (key: string) => key.replace(/^app/, 'VIP ').replace(/^other/, 'JOB THƯỜNG ').replace(/^extra/, 'JOBID LẠ ')

// ============================================================================
// NHẮC DUYỆT ĐƠN JOB KHÁC — sau lần DUYỆT TẤT CẢ ở tab JOB KHÁC: cứ 2 phút kiểm tra số đơn JOB KHÁC đang chờ, có đơn thì hiện popup
// giữa màn hình (ApprovalReminderModal). CHỈ nhắc — không duyệt / từ chối / cộng xu, không đụng approveReport, bulkApproveOtherJobs,
// Rules hay các tab khác. Hẹn giờ, chống trùng bộ đếm, F5, tab chạy nền: xem useApprovalReminder.
// ============================================================================

// Đang có hộp thoại / thao tác duyệt → chưa chen popup nhắc: SweetAlert (xác nhận, nhập số xu, đang xử lý, kết quả), các popup của
// trang (từ chối, nhắn khách, gắn ví, xem ảnh / video) và mọi lớp phủ toàn màn hình của các tab con (DUYỆT THREADS – SEEDING,
// THREAD HẰNG NGÀY…)
const isAdminDialogOpen = () =>
  Swal.isVisible() || showRejectPopup.value || showMessagePopup.value || walletLinkModal.value.open ||
  !!selectedImage.value || !!playingVideoUrl.value ||
  !!document.querySelector('.fixed.inset-0:not([data-approval-reminder])')

// Số đơn JOB KHÁC đang chờ duyệt (mọi site) cho popup nhắc. Ưu tiên dữ liệu sẵn có của tab JOB KHÁC (listener ĐANG CHỜ DUYỆT của
// useAdminReportSources — không tốn thêm lượt đọc). Không có (đang xem lịch sử / đang tìm kiếm / listener lỗi / mất kết nối) → đếm
// 1 lần trên server (getCountFromServer, không mở listener). Đếm lỗi → báo lỗi, không coi là 0 đơn.
const countOtherPendingForReminder = async (): Promise<PendingCheckResult> => {
  const st = reportSourceState.value
  const t = st.tabs.other
  const live = !searchQuery.value.trim() && st.active && st.mode === 'pending' && t.ready && !t.errors.length && !t.fromCache
  // Listener chưa chạm giới hạn tải → đang giữ ĐỦ mọi đơn chờ của nhóm jobId JOB KHÁC, cập nhật realtime. Không cộng phần "còn trên
  // server": số đếm server có thể còn cũ vài giây ngay sau khi duyệt (đếm lại cách nhau ≥ 15 giây) → đếm thừa đơn đã duyệt.
  if (live && !t.canLoadMore) return { ok: true, count: t.loaded, exact: st.unknown === 0 }
  // Chạm giới hạn tải (rất nhiều đơn chờ) → đã tải + phần còn lại theo số đếm server đã đối chiếu
  if (live && t.checked && !t.countErrors.length && t.total != null) return { ok: true, count: t.total, exact: t.complete }
  try {
    const snap = await getCountFromServer(query(collection(db, 'reports'), where('jobId', 'in', OTHER_JOB_IDS), where('status', '==', 'pending')))
    // Listener có thể đang giữ thêm đơn JOB KHÁC ngoài danh sách jobId (jobId lạ / thiếu jobId) → lấy số lớn hơn
    return { ok: true, count: Math.max(snap.data().count, live ? t.loaded : 0), exact: true }
  } catch (e: any) {
    console.error('[Admin] Nhắc duyệt đơn — lỗi đếm đơn JOB KHÁC chờ duyệt:', e)
    return { ok: false, error: `${e?.code || 'lỗi'}: ${e?.message || e}`, atLeast: live ? t.loaded : 0 }
  }
}

const approvalReminder = useApprovalReminder({
  storageKey: 'admin_approval_reminder_other_jobs',
  isBusy: isAdminDialogOpen,
  check: countOtherPendingForReminder,
})
const { visible: reminderVisible, result: reminderResult, elapsedMs: reminderElapsedMs } = approvalReminder

// Nút DUYỆT TẤT CẢ của tab JOB KHÁC: chạy bulkApproveOtherJobs y như cũ. Hàm đó chỉ xoá danh sách đã chọn khi đã chạy hết lượt
// duyệt (huỷ hoặc lỗi thì giữ nguyên) → danh sách trống sau khi chạy = duyệt xong → bắt đầu chu kỳ nhắc 2 phút.
const bulkApproveOtherJobsAndRemind = async () => {
  const hadSelection = selectedOtherJobs.value.length > 0
  await bulkApproveOtherJobs()
  if (hadSelection && !selectedOtherJobs.value.length) approvalReminder.start()
}

// XEM ĐƠN NGAY: tab JOB KHÁC + ĐANG CHỜ DUYỆT + mọi site + bỏ ô tìm kiếm → hiện đủ danh sách cần xử lý (popup đếm trên mọi site).
// Chỉ đổi bộ lọc hiển thị như khi Admin tự chọn (watcher statusFilter / loadData có sẵn), không duyệt đơn nào.
const openOtherPendingFromReminder = () => {
  approvalReminder.snooze()
  activeTab.value = 'other_jobs'
  siteFilter.value = 'all'
  if (statusFilter.value !== 'pending') {
    statusFilter.value = 'pending'
  } else if (searchQuery.value.trim()) {
    searchQuery.value = ''
    // Đã bấm tìm (listener tìm kiếm đang thay listener của tab) → tải lại danh sách chờ duyệt; mới gõ chưa tìm thì chỉ xoá chữ
    if (!reportSourceState.value.active) loadData('pending')
  }
  // Cuộn tới thanh tab; danh sách đang tải lại thì cuộn thêm 1 lần khi tải xong (trang dài ra)
  const scrollToTabs = () => document.getElementById('admin-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  nextTick(() => {
    scrollToTabs()
    if (!isLoading.value) return
    const stop = watch(isLoading, (loading) => { if (!loading) { stop(); nextTick(scrollToTabs) } })
    setTimeout(stop, 15000)
  })
}

// Đăng nhập Admin xong (cả sau F5) → khôi phục chu kỳ của tab này; đăng xuất → bỏ chu kỳ
watch(isLoggedIn, (loggedIn) => { if (loggedIn) approvalReminder.resume(); else approvalReminder.reset() })
// Rời trang Admin / đóng trang: dừng hẹn giờ + gỡ listener của bộ nhắc
onUnmounted(() => approvalReminder.dispose())

const loadVipJobs = () => {
  if (unsubVipJobs) unsubVipJobs()
  isVipJobsLoading.value = true
  unsubVipJobs = onSnapshot(
    query(collection(db, 'vip_jobs'), orderBy('order', 'asc')),
    snap => {
      // docId Firestore luôn thắng field "id" bên trong data (đề phòng field id cũ lệch doc thật)
      vipJobs.value = snap.docs.map(d => ({ ...d.data(), id: d.id }))
      // Khởi tạo editingVipJob cho các job mới load
      snap.docs.forEach(d => {
        if (!editingVipJob.value[d.id]) {
          editingVipJob.value[d.id] = { ...d.data() }
        }
      })
      isVipJobsLoading.value = false
      migrateLegacyAbbankDocIfNeeded()
    },
    (e) => { console.error('LỖI VIP JOBS:', e); isVipJobsLoading.value = false }
  )
}

// Gộp tự động doc ABBANK cũ (vip_jobs/referral-hub, trùng tiêu đề "GIỚI THIỆU BẠN BÈ ABBANK" nhưng
// sai jobId) sang đúng doc chuẩn vip_jobs/referral_abbank — chạy đúng 1 lần, chỉ khi referral_abbank
// CHƯA tồn tại, để không mất các chỉnh sửa Admin đã lưu trước đó vào referral-hub. Sau khi chạy xong,
// vip_jobs/referral_abbank tồn tại nên lần onSnapshot kế tiếp sẽ không chạy lại (idempotent).
// KHÔNG xóa referral-hub — Admin có thể tự xóa bằng nút "XÓA JOB" sau khi xác nhận đã gộp đúng.
let isMigratingLegacyAbbankDoc = false
const migrateLegacyAbbankDocIfNeeded = async () => {
  if (isMigratingLegacyAbbankDoc) return
  const legacy = vipJobs.value.find(v => v.id === 'referral-hub')
  const canonical = vipJobs.value.find(v => v.id === ABBANK_REFERRAL_JOB_ID)
  if (!legacy || canonical) return
  isMigratingLegacyAbbankDoc = true
  try {
    const migrated = {
      id: ABBANK_REFERRAL_JOB_ID,
      jobId: ABBANK_REFERRAL_JOB_ID,
      title: legacy.title,
      subtitle: legacy.subtitle || '',
      reward: legacy.reward,
      rewardText: legacy.rewardText || '',
      badge: legacy.badge || 'VIP 💎',
      color: legacy.color || 'text-orange-500',
      warning: legacy.warning || '',
      ageRequirement: legacy.ageRequirement ?? null,
      status: legacy.status || 'open',
      order: legacy.order ?? 100,
      category: 'vip',
      jobCategory: 'vip',
      jobType: 'vip',
      type: 'referral',
      bankType: 'abbank',
      referralProgram: 'abbank',
      isVip: true,
      migratedFrom: 'referral-hub',
      updatedAt: serverTimestamp(),
    }
    await setDoc(doc(db, 'vip_jobs', ABBANK_REFERRAL_JOB_ID), migrated, { merge: true })
    if (import.meta.env.DEV) console.log('[Admin] Đã gộp vip_jobs/referral-hub -> vip_jobs/referral_abbank:', migrated)
  } catch (e) {
    console.error('LỖI GỘP DOC ABBANK CŨ:', e)
    isMigratingLegacyAbbankDoc = false
  }
}

// ----------------------------------------------------------------------------
// 7b. CHI TIẾT ĐỐI SOÁT — thống kê job VIP đang "open", realtime theo vip_jobs + reports
// ----------------------------------------------------------------------------
const todayStatsReports = ref<any[]>([])
const isStatsReportsLoading = ref(true)
let unsubTodayStatsReports: any = null

const startTodayStatsReportsListener = () => {
  if (unsubTodayStatsReports) unsubTodayStatsReports()
  isStatsReportsLoading.value = true
  const now = new Date()
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  unsubTodayStatsReports = onSnapshot(
    query(collection(db, 'reports'), where('createdAt', '>=', Timestamp.fromDate(startOfDay)), where('status', 'in', ['approved', 'collected'])),
    snap => {
      todayStatsReports.value = snap.docs.map(d => d.data())
      isStatsReportsLoading.value = false
    },
    (e) => { console.error('LỖI THỐNG KÊ ĐỐI SOÁT:', e); isStatsReportsLoading.value = false }
  )
}

// Khớp report với job VIP theo jobId chuẩn, jobId cũ (job.jobId) hoặc alias (job.aliases[])
// — tránh trường hợp job đang open nhưng thống kê vẫn 0 do report dùng jobId cũ.
const matchReportToVipJob = (report: any, job: any) => {
  const ids = [job.id, job.jobId, ...(Array.isArray(job.aliases) ? job.aliases : [])].filter(Boolean)
  if (report.jobId) return ids.includes(report.jobId)
  // Report cũ có thể thiếu jobId — fallback đối chiếu theo tên job chính xác.
  return !!(report.jobName && job.title && report.jobName.trim().toLowerCase() === String(job.title).trim().toLowerCase())
}

const visibleVipStatsJobs = computed(() => {
  return vipJobs.value
    .filter((job: any) => (job.status || 'open') === 'open')
    .slice()
    .sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
})

const statsAppBreakdown = computed(() => {
  const result: Record<string, { jobId: string; title: string; badge?: string; today: number }> = {}
  for (const job of visibleVipStatsJobs.value) {
    const jobId = job.jobId || job.id
    result[jobId] = {
      jobId,
      title: job.title || jobId,
      badge: job.badge || '',
      today: todayStatsReports.value.filter(r => matchReportToVipJob(r, job)).length
    }
  }
  return result
})

const saveVipJob = async (jobId: string) => {
  // Chuẩn hóa: docId Firestore luôn là nguồn sự thật cho id/jobId — không lưu theo id/jobId cũ còn sót
  // lại trong editingVipJob (vd nếu object đó từng được khởi tạo từ 1 doc id khác trước khi đổi).
  const data = { ...editingVipJob.value[jobId], id: jobId, jobId, updatedAt: serverTimestamp() }
  console.log('[Admin save VIP job]', {
    docId: jobId,
    id: data.id,
    jobId: data.jobId,
    title: data.title,
    subtitle: data.subtitle,
    reward: data.reward,
    rewardText: data.rewardText,
    status: data.status
  })
  try {
    await setDoc(doc(db, 'vip_jobs', jobId), data, { merge: true })
    Swal.fire('Đã Lưu!', `Đã cập nhật job "${jobId}"`, 'success')
  } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
}

const deleteVipJob = async (id: string) => {
  const { isConfirmed } = await Swal.fire({
    title: `XÓA VIP JOB "${id}"?`,
    text: 'Job sẽ fallback về dữ liệu tĩnh trong jobs.ts.',
    icon: 'warning', showCancelButton: true,
    confirmButtonColor: '#ef4444', confirmButtonText: 'XÓA', cancelButtonText: 'HỦY'
  })
  if (!isConfirmed) return
  try {
    await deleteDoc(doc(db, 'vip_jobs', id))
    delete editingVipJob.value[id]
  } catch (e) { alert('LỖI XÓA: ' + e) }
}

const setVipJobStatus = async (jobId: string, status: string) => {
  try {
    await updateDoc(doc(db, 'vip_jobs', jobId), { status, updatedAt: serverTimestamp() })
    if (editingVipJob.value[jobId]) editingVipJob.value[jobId].status = status
  } catch (e) { alert('LỖI: ' + e) }
}

const addNewVipJob = async () => {
  const id = newVipJobId.value.trim()
  if (!id) { alert('Nhập Job ID trước!'); return }
  const exists = vipJobs.value.find(v => v.id === id)
  if (exists) { alert('Job ID này đã tồn tại!'); return }
  try {
    await setDoc(doc(db, 'vip_jobs', id), {
      id, jobId: id, title: id, subtitle: '', reward: '0 xu', rewardText: '', badge: 'NEW', color: 'text-blue-400',
      warning: '', status: 'open', order: vipJobs.value.length + 1,
      updatedAt: serverTimestamp()
    })
    editingVipJob.value[id] = { id, jobId: id, title: id, subtitle: '', reward: '0 xu', rewardText: '', badge: 'NEW', color: 'text-blue-400', warning: '', status: 'open', order: vipJobs.value.length + 1 }
    newVipJobId.value = ''
    Swal.fire('Đã Thêm!', `Job "${id}" đã được tạo. Hãy chỉnh sửa thông tin.`, 'success')
  } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
}

// Job giới thiệu bạn bè (referral_*) không có entry trong jobsData (chỉ hiện qua hub modal riêng,
// không phải card VIP thường) — cần nguồn dữ liệu seed riêng để nút "SEED JOB VIP CÒN THIẾU" tạo
// được doc Firestore cho job này, thay vì bỏ qua do !s. Giữ đúng text/reward đang hiển thị mặc định
// ở FriendReferralSelectModal.vue để không làm lệch nội dung user đang thấy.
const REFERRAL_ONLY_SEED_DEFAULTS: Record<string, any> = {
  [SHOPEE_PAY_REFERRAL_JOB_ID]: {
    title: 'GIỚI THIỆU BẠN BÈ ĐĂNG KÝ APP SHOPEE PAY',
    subtitle: 'Mời bạn bè đăng ký APP SHOPEE PAY nhận 90.000 xu/lượt',
    reward: '90.000',
    rewardText: '90.000 xu',
    badge: 'VIP',
    color: 'text-orange-500',
  },
}

const seedVipJobs = async () => {
  const existingIds = new Set(vipJobs.value.map((v: any) => v.id))
  const toCreate = VIP_JOB_IDS.filter(id => !existingIds.has(id))
  if (toCreate.length === 0) {
    Swal.fire('Đã đủ!', 'Tất cả VIP jobs đã có trong Firestore.', 'info')
    return
  }
  isSeedingVipJobs.value = true
  let created = 0
  for (const [idx, id] of toCreate.entries()) {
    const s = (jobsData as Record<string, any>)[id] || REFERRAL_ONLY_SEED_DEFAULTS[id]
    if (!s) continue
    const newOrder = vipJobs.value.length + idx + 1
    // Field phân loại VIP/bank — mọi job trong VIP_JOB_IDS đều là job VIP nên mặc định true/'vip';
    // bankType/appType/campaignType chỉ ghi nếu static job (jobs.ts) có khai báo, tránh field rác.
    const classification = {
      category: s.category || 'vip',
      jobCategory: s.jobCategory || 'vip',
      jobType: s.jobType || 'vip',
      isVip: s.isVip ?? true,
      ...(s.bankType ? { bankType: s.bankType } : {}),
      ...(s.appType ? { appType: s.appType } : {}),
      ...(s.campaignType ? { campaignType: s.campaignType } : {}),
    }
    await setDoc(doc(db, 'vip_jobs', id), {
      jobId: id,
      title: s.title,
      subtitle: s.subtitle || '',
      reward: s.reward,
      rewardText: s.rewardText || '',
      badge: s.badge || 'VIP',
      color: s.color || 'text-amber-400',
      warning: s.warning || '',
      ageRequirement: s.ageRequirement ?? null,
      status: 'open',
      order: newOrder,
      ...classification,
      updatedAt: serverTimestamp()
    })
    editingVipJob.value[id] = {
      jobId: id, title: s.title, subtitle: s.subtitle || '', reward: s.reward, rewardText: s.rewardText || '',
      badge: s.badge || 'VIP', color: s.color || 'text-amber-400',
      warning: s.warning || '', ageRequirement: s.ageRequirement ?? null,
      status: 'open', order: newOrder,
      ...classification
    }
    created++
  }
  isSeedingVipJobs.value = false
  Swal.fire('Seed hoàn tất!', `Đã tạo ${created} VIP job mới vào Firestore.`, 'success')
}

// ============================================================================
// 8. APP CONFIG MANAGEMENT
// ============================================================================
const appConfig = ref({ appVersion: 0, forceRefreshEnabled: false, refreshMessage: '' })
const isSavingConfig = ref(false)
let unsubAppConfig: any = null

const loadAppConfig = () => {
  if (unsubAppConfig) unsubAppConfig()
  unsubAppConfig = onSnapshot(doc(db, 'app_config', 'overall'), snap => {
    if (snap.exists()) {
      const data = snap.data()
      appConfig.value = {
        appVersion: data.appVersion || 0,
        forceRefreshEnabled: data.forceRefreshEnabled || false,
        refreshMessage: data.refreshMessage || ''
      }
    }
  })
}

const saveAppConfig = async () => {
  isSavingConfig.value = true
  try {
    await setDoc(doc(db, 'app_config', 'overall'), {
      appVersion: appConfig.value.appVersion,
      forceRefreshEnabled: appConfig.value.forceRefreshEnabled,
      refreshMessage: appConfig.value.refreshMessage,
      updatedAt: serverTimestamp()
    })
    Swal.fire('Đã Lưu!', 'Cấu hình web đã được cập nhật.', 'success')
  } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
  finally { isSavingConfig.value = false }
}

const bumpAppVersion = () => {
  appConfig.value.appVersion = (appConfig.value.appVersion || 0) + 1
}

// ============================================================================
// 8.2. SUPPORT CONFIG MANAGEMENT
// ============================================================================
const supportConfigAdmin = ref({
  enabled: true,
  autoPopupEnabled: false,
  announcementVersion: 1,
  title: 'Hỗ trợ',
  message: 'Cần hỗ trợ? Vui lòng nhắn tin Fanpage để được xử lý.',
})
const isSavingSupportConfig = ref(false)
let unsubSupportConfig: any = null

const loadSupportConfig = () => {
  if (unsubSupportConfig) unsubSupportConfig()
  unsubSupportConfig = onSnapshot(doc(db, 'support_config', 'overall'), snap => {
    if (snap.exists()) {
      const data = snap.data()
      supportConfigAdmin.value = {
        enabled: data.enabled ?? true,
        autoPopupEnabled: data.autoPopupEnabled ?? false,
        announcementVersion: Number(data.announcementVersion ?? 1),
        title: (data.title as string) ?? 'Hỗ trợ',
        message: (data.message as string) ?? '',
      }
    }
  })
}

const saveSupportConfig = async () => {
  isSavingSupportConfig.value = true
  try {
    await setDoc(doc(db, 'support_config', 'overall'), {
      enabled: supportConfigAdmin.value.enabled,
      autoPopupEnabled: supportConfigAdmin.value.autoPopupEnabled,
      announcementVersion: supportConfigAdmin.value.announcementVersion,
      title: supportConfigAdmin.value.title,
      message: supportConfigAdmin.value.message,
      updatedAt: serverTimestamp(),
    })
    Swal.fire('Đã Lưu!', 'Cấu hình hỗ trợ đã được cập nhật.', 'success')
  } catch (e) { Swal.fire('LỖI!', '' + e, 'error') }
  finally { isSavingSupportConfig.value = false }
}

const bumpAnnouncementVersion = () => {
  supportConfigAdmin.value.announcementVersion = (supportConfigAdmin.value.announcementVersion || 1) + 1
}

// ============================================================================
// 9. CÁC HÀM XỬ LÝ
// ============================================================================

// EXIF HELPERS
const toMs = (t: any) => t?.toDate ? t.toDate().getTime() : new Date(t || 0).getTime()
const parseExifDate = (d: any) => { if (!d) return null; const dt = new Date(d); return isNaN(dt.getTime()) ? null : dt }
const isOldPhoto = (dateTaken: any, createdAt: any) => { const shot = parseExifDate(dateTaken); if (!shot) return false; return (toMs(createdAt) - shot.getTime()) / 86400000 > 7 }
const fmtDate = (d: any) => { const dt = parseExifDate(d); if (!dt) return ''; return dt.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) }
const hasOldPhoto = (arr: any[], createdAt: any) => Array.isArray(arr) && arr.some(e => isOldPhoto(e?.dateTaken, createdAt))

const openRejectPopup = (id: string) => { selectedReportId.value = id; rejectReason.value = ''; showRejectPopup.value = true }
const closeRejectPopup = () => { showRejectPopup.value = false; selectedReportId.value = null; rejectReason.value = '' }
const selectedReportForReject = computed(() => reports.value.find(r => r.id === selectedReportId.value))
const referralRejectReasons = ['Ảnh không hợp lệ', 'Không thấy mã giới thiệu', 'Không đủ 2 ảnh', 'Thông tin không đúng', 'Bạn nhắn tin Fanpage đi ạ', 'Khác']
const confirmReject = async () => {
  if (!selectedReportId.value) return
  try {
    await updateDoc(doc(db, "reports", selectedReportId.value), {
      status: 'rejected',
      note: rejectReason.value || "Thông tin không chính xác",
      rejectedAt: serverTimestamp(),
      rejectedBy: auth.currentUser?.uid || null
    })
    closeRejectPopup()
  }
  catch (e) { alert("LỖI: " + e) }
}

const showMessagePopup = ref(false)
const messageText = ref('')
const openMessagePopup = (id: string) => { selectedReportId.value = id; messageText.value = ''; showMessagePopup.value = true }
const closeMessagePopup = () => { showMessagePopup.value = false; selectedReportId.value = null; messageText.value = '' }
const confirmMessage = async () => {
  if (!selectedReportId.value) return
  try { await updateDoc(doc(db, "reports", selectedReportId.value), { note: messageText.value || "Vui lòng liên hệ Admin" }); closeMessagePopup() }
  catch (e) { alert("LỖI: " + e) }
}

// ============================================================================
// GẮN HỒ SƠ VÍ THỦ CÔNG — dùng khi report.uid không khớp hồ sơ users/{uid} nào
// (VD: user cài lại app / đổi máy trước khi có hệ thống liên kết). Admin tìm hồ sơ
// thật theo UID / SĐT / tên đăng nhập / họ tên — KHÔNG BAO GIỜ dùng friendName/friendPhone
// vì đó là bạn bè được giới thiệu, không phải chủ ví nhận xu.
// ============================================================================
const walletLinkModal = ref<{ open: boolean; report: any | null }>({ open: false, report: null })
const walletLinkQuery = ref('')
const walletLinkResults = ref<Array<{ uid: string; data: any }>>([])
const walletLinkLoading = ref(false)
const walletLinkError = ref('')

const openWalletLinkModal = (rp: any) => {
  walletLinkModal.value = { open: true, report: rp }
  walletLinkQuery.value = ''
  walletLinkResults.value = []
  walletLinkError.value = ''
}
const closeWalletLinkModal = () => { walletLinkModal.value = { open: false, report: null } }

const searchUsersToLink = async () => {
  const text = walletLinkQuery.value.trim()
  if (!text) return
  walletLinkLoading.value = true
  walletLinkError.value = ''
  const found: Record<string, { uid: string; data: any }> = {}
  try {
    try {
      const directSnap = await getDoc(doc(db, 'users', text))
      if (directSnap.exists()) found[directSnap.id] = { uid: directSnap.id, data: directSnap.data() }
    } catch {}

    const normalized = normalizePhone(text)
    if (normalized.length >= 6) {
      try {
        const snap = await getDocs(query(collection(db, 'users'), where('phone', '==', normalized), limit(5)))
        snap.docs.forEach(d => { found[d.id] = { uid: d.id, data: d.data() } })
      } catch {}
      if (normalized !== text) {
        try {
          const snap = await getDocs(query(collection(db, 'users'), where('phone', '==', text), limit(5)))
          snap.docs.forEach(d => { found[d.id] = { uid: d.id, data: d.data() } })
        } catch {}
      }
    }

    for (const field of ['username', 'fullName']) {
      try {
        const snap = await getDocs(query(collection(db, 'users'), where(field, '==', text), limit(5)))
        snap.docs.forEach(d => { found[d.id] = { uid: d.id, data: d.data() } })
      } catch {}
    }

    walletLinkResults.value = Object.values(found)
    if (walletLinkResults.value.length === 0) walletLinkError.value = 'Không tìm thấy user nào khớp SĐT/tên/UID.'
  } catch (e) {
    walletLinkError.value = 'Lỗi tìm kiếm: ' + e
  } finally {
    walletLinkLoading.value = false
  }
}

const confirmWalletLink = async (candidate: { uid: string; data: any }) => {
  const rp = walletLinkModal.value.report
  if (!rp) return
  const candidateName = candidate.data?.fullName || candidate.data?.username || 'Chưa cập nhật'
  if (!confirm(`Gắn đơn này (UID gốc: ${rp.uid}) vào hồ sơ ví UID: ${candidate.uid} (${candidateName})?`)) return
  try {
    await updateDoc(doc(db, 'reports', rp.id), {
      repairedUserUid: candidate.uid,
      originalReportUid: rp.uid,
      repairedByAdmin: true,
      repairedAt: serverTimestamp(),
    })
    usersMap.value = { ...usersMap.value, [candidate.uid]: candidate.data }
    alert('🎉 Đã gắn hồ sơ ví thành công!')
    closeWalletLinkModal()
  } catch (e) { alert('Lỗi gắn hồ sơ ví: ' + e) }
}

onMounted(() => {
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      const isBoss = user.email === 'nguyenvanca14062001@gmail.com'
      const userDoc = await getDoc(doc(db, "users", user.uid))
      if (!isBoss && userDoc.data()?.role !== 'admin') {
        isCheckingAuth.value = false
        isLoggedIn.value = false
        await signOut(auth)
        loginError.value = 'Tài khoản này không có quyền truy cập Admin.'
        return
      }
      isLoggedIn.value = true
      isCheckingAuth.value = false
      if (import.meta.env.DEV) console.log('[Firestore] Admin auth OK — bắt đầu load dữ liệu, usersMap lazy-load qua snapshot callbacks')
      loadData(statusFilter.value)
      loadDashboardStats()
      loadVipJobs()
      startTodayStatsReportsListener()
      loadAppConfig()
      loadSupportConfig()
    } else {
      isLoggedIn.value = false
      isCheckingAuth.value = false
    }
  })
})

// Rời trang Admin: dừng listener + bộ hẹn giờ đếm lại của 2 tab đơn và của ô tìm kiếm
onUnmounted(() => {
  reportSources.stop()
  stopSearchListeners()
})

// Nhận diện đơn thuộc nhóm "APP NGÂN HÀNG / CHỨNG KHOÁN" (tab JOB VIP trong Admin).
// Nhận cả report object đầy đủ lẫn { jobName, jobId } tối thiểu (để tương thích các nơi gọi cũ).
// Thứ tự ưu tiên: field phân loại lưu thẳng trên report (không phụ thuộc 1 danh sách jobId duy nhất,
// tránh sót job mới nếu quên đồng bộ VIP_JOB_IDS ở đâu đó) → jobId nằm trong VIP_JOB_IDS (fallback cho
// report cũ chỉ có jobId, không có field phân loại) → từ khóa trong tên job.
const isAppJob = (jobNameOrReport: string | Record<string, any>, jobIdArg?: string) => {
  const report: Record<string, any> = typeof jobNameOrReport === 'string'
    ? { jobName: jobNameOrReport, jobId: jobIdArg }
    : (jobNameOrReport || {})

  if (report.jobCategory === 'vip' || report.category === 'vip' || report.jobType === 'vip' || report.isVip === true) return true
  if (report.appType === 'bank' || report.campaignType === 'bank' || report.bankType) return true
  if (report.jobId && VIP_JOB_IDS.includes(report.jobId)) return true
  if (!report.jobName) return false
  const n = String(report.jobName).toLowerCase()
  return ['app', 'ngân hàng', 'chứng khoán', 'vpbank', 'tpbank', 'mbbank', 'msb', 'cake', 'tnex', 'kafi', 'dnse', 'kis'].some(kw => n.includes(kw))
}

// Ví thật để cộng/trừ xu — ưu tiên repairedUserUid (gắn thủ công bởi admin khi report.uid
// không khớp hồ sơ user nào). KHÔNG bao giờ dùng friendPhone/friendName (đó là bạn bè được
// giới thiệu, không phải chủ ví).
const effUid = (rp: any) => rp?.repairedUserUid || rp?.uid

const checkReportStatus = (status: string) => {
  if (statusFilter.value === 'all') return true
  if (statusFilter.value === 'approved') return status === 'approved' || status === 'collected'
  return status === statusFilter.value
}

const filteredAppReports = computed(() => reports.value.filter(r => siteMatches(r) && (searchQuery.value.trim() ? true : checkReportStatus(r.status)) && isAppJob(r)))
// Đơn BÌNH LUẬN DẠO / ĐĂNG BÀI THREADS – SEEDING chỉ hiện và duyệt ở tab DUYỆT THREADS – SEEDING (ThreadsCountReportsTab)
const filteredOtherReports = computed(() => reports.value.filter(r => siteMatches(r) && (searchQuery.value.trim() ? true : checkReportStatus(r.status)) && !isAppJob(r) && !isCountRewardJob(r.jobId)))
const filteredWithdrawals = computed(() => withdrawals.value.filter(w => siteMatches(w) && (searchQuery.value.trim() ? true : (statusFilter.value === 'all' || w.status === statusFilter.value))))

// Ảnh bằng chứng trùng giữa các đơn thưởng theo số lượng đang tải (BÌNH LUẬN DẠO + SEEDING, mọi user, so SHA-256 file gốc lưu
// lúc gửi) — chỉ cảnh báo, không tự từ chối. Popup duyệt tra thêm trên Firestore để bắt cả đơn cũ đã duyệt.
const countJobHashOwners = computed(() => {
  const owners: Record<string, string[]> = {}
  for (const r of reports.value) {
    if (!isCountRewardJob(r.jobId) || !Array.isArray(r.proofImageHashes)) continue
    for (const h of r.proofImageHashes) {
      if (!h) continue
      const list = owners[h] ?? (owners[h] = [])
      list.push(r.id)
    }
  }
  return owners
})
const countDuplicateProofReports = (rp: any) => {
  const others = new Set<string>()
  for (const h of rp.proofImageHashes || []) {
    for (const id of countJobHashOwners.value[h] || []) if (id !== rp.id) others.add(id)
  }
  return others.size
}

// Đơn ĐĂNG BÀI THREADS – SEEDING khác của CÙNG bài viết (threadsPostCode) trong các đơn đang tải — chỉ cảnh báo. Popup duyệt
// (promptThreadsSeedingApproval) tra đủ trên Firestore và hiện số lượt đã tính thưởng của bài đó.
const seedingPostOwners = computed(() => {
  const owners: Record<string, string[]> = {}
  for (const r of reports.value) {
    if (r.jobId !== THREADS_SEEDING_JOB_ID || !r.threadsPostCode) continue
    const list = owners[r.threadsPostCode] ?? (owners[r.threadsPostCode] = [])
    list.push(r.id)
  }
  return owners
})
const countSamePostReports = (rp: any) =>
  rp.threadsPostCode ? (seedingPostOwners.value[rp.threadsPostCode] || []).filter(id => id !== rp.id).length : 0
// Chỉ mở link đúng dạng bài viết Threads — field do user ghi, không render thẳng làm href (tránh link javascript:)
const seedingPostUrl = (rp: any) => parseThreadsPostUrl(rp.threadsPostUrl)?.url || ''

const getXuAmount = (wd: any) => { let x = wd.amountXu || wd.amount || wd.xu || 0; if (typeof x === 'string') x = Number(x.replace(/\D/g, '')); return Number(x) || 0 }
const getVndAmount = (wd: any) => { let v = wd.realMoney || wd.money || 0; if (typeof v === 'string') v = Number(v.replace(/\D/g, '')); let fv = Number(v) || 0; let fx = getXuAmount(wd); if (fv === 0 && fx > 0) fv = fx / 10; else if (fv === fx && fx > 0) fv = fx / 10; return fv }

const fixUserWallet = async (uid: string) => {
  const cur = usersMap.value[uid]?.balance || 0
  const newVal = prompt(`Ví hiện tại: ${cur} XU.\nNhập số mới:`, "0")
  if (newVal !== null) {
    const clean = Number(newVal.replace(/\D/g, '')) || 0
    try { await updateDoc(doc(db, "users", uid), { balance: clean }); alert(`Đã sửa ví: ${clean} XU`) } catch (e) { alert("Lỗi: " + e) }
  }
}

// Tính lại users/{uid}.vipCompletedCount từ lịch sử report đã duyệt thật (approved/collected + isAppJob).
// Dùng cho các tài khoản đã hoàn thành VIP TRƯỚC KHI field vipCompletedCount tồn tại (approveReport()
// chỉ +1 kể từ khi có field này) — admin bấm 1 lần để đồng bộ lại, không ảnh hưởng balance hay field khác.
const recomputeUserVipCount = async (uid: string) => {
  if (!uid) { Swal.fire('LỖI!', 'Không tìm thấy UID user.', 'error'); return }
  try {
    const approvedStatuses = ['approved', 'collected']
    const [byUid, byRepaired] = await Promise.all([
      getDocs(query(collection(db, 'reports'), where('uid', '==', uid), where('status', 'in', approvedStatuses))),
      getDocs(query(collection(db, 'reports'), where('repairedUserUid', '==', uid), where('status', 'in', approvedStatuses)))
    ])
    const seenIds = new Set<string>()
    let count = 0
    for (const d of [...byUid.docs, ...byRepaired.docs]) {
      if (seenIds.has(d.id)) continue
      seenIds.add(d.id)
      if (isAppJob(d.data())) count++
    }
    await updateDoc(doc(db, 'users', uid), { vipCompletedCount: count })
    usersMap.value = { ...usersMap.value, [uid]: { ...usersMap.value[uid], vipCompletedCount: count } }
    Swal.fire('ĐÃ CẬP NHẬT!', `vipCompletedCount mới của user: ${count}`, 'success')
  } catch (e: any) {
    Swal.fire('LỖI!', e.message || String(e), 'error')
  }
}

// Cộng xu tự do vào ví user — độc lập với mọi report/job, admin muốn cộng bao nhiêu cũng được.
// Luôn dùng increment() (không setDoc/ghi đè balance) để không làm mất số xu hiện có của user.
const addXuToUser = async (uid: string) => {
  if (!uid) { Swal.fire('LỖI!', 'Không tìm thấy UID user.', 'error'); return }
  const user = usersMap.value[uid] || {}
  const curBalance = Number(user?.balance) || 0

  const { value: amountInput, isConfirmed } = await Swal.fire({
    title: '💰 CỘNG XU CHO VÍ',
    html: `
      <div style="text-align:left;font-size:12.5px;line-height:1.8">
        <b>User:</b> ${user.username || user.fullName || '—'}<br/>
        <b>UID:</b> ${uid}<br/>
        <b>Ví hiện tại:</b> ${curBalance.toLocaleString()} XU
      </div>`,
    input: 'number',
    inputLabel: 'Số xu muốn cộng (nhập số âm để trừ)',
    inputPlaceholder: 'VD: 50000',
    showCancelButton: true,
    confirmButtonText: 'Xác nhận cộng xu ✅',
    confirmButtonColor: '#10b981',
    cancelButtonText: 'Huỷ',
    inputValidator: (v) => (v === '' || Number.isNaN(Number(v)) || Number(v) === 0) ? 'Vui lòng nhập số xu hợp lệ (khác 0)' : undefined
  })
  if (!isConfirmed) return
  const amount = Math.round(Number(amountInput))

  try {
    await updateDoc(doc(db, "users", uid), { balance: increment(amount) })
    usersMap.value = { ...usersMap.value, [uid]: { ...usersMap.value[uid], balance: curBalance + amount } }
    Swal.fire('THÀNH CÔNG!', `${amount > 0 ? '+' : ''}${amount.toLocaleString()} XU. Ví mới: ${(curBalance + amount).toLocaleString()} XU`, 'success')
  } catch (e: any) {
    Swal.fire('LỖI!', e.message || String(e), 'error')
  }
}

// ============================================================================
// Reward ĐÁNG TIN CẬY cho 1 jobId, lấy từ cấu hình job — KHÔNG BAO GIỜ từ report.reward
// (field do chính user ghi lúc submit, có thể bị sửa nếu user gọi thẳng Firestore SDK).
// Thứ tự ưu tiên: override trong vip_jobs (Admin tự cấu hình, realtime) → hằng số referral
// cố định compile-sẵn trong code (ABBANK/LPBANK PLUS/MOMO) → jobsData tĩnh (job thường/VIP bank).
// ============================================================================
const getTrustedReward = (jobId: string): number => {
  const override = vipJobs.value.find((v: any) => v.id === jobId)?.reward
  const fixedReferral =
    jobId === ABBANK_REFERRAL_JOB_ID ? ABBANK_REFERRAL_REWARD :
    jobId === LPBANK_PLUS_REFERRAL_JOB_ID ? LPBANK_PLUS_REFERRAL_REWARD :
    jobId === SHOPEE_PAY_REFERRAL_JOB_ID ? SHOPEE_PAY_REFERRAL_REWARD :
    jobId === TPBANK_REFERRAL_JOB_ID ? TPBANK_REFERRAL_REWARD :
    jobId === TPBANK_NEW_REFERRAL_JOB_ID ? TPBANK_NEW_REFERRAL_REWARD :
    jobId === MOMO_REFERRAL_JOB_ID ? MOMO_REFERRAL_REWARD : undefined
  const staticReward = (jobsData as Record<string, any>)[jobId]?.reward
  const source = override ?? fixedReferral ?? staticReward
  return Number(String(source ?? '0').replace(/\D/g, '')) || 0
}

// Mức thưởng / 1 bình luận – 1 lượt trả lời cho tab DUYỆT THREADS – SEEDING — cùng nguồn đáng tin cậy với approveReport()
const threadsCountRates = computed(() => ({
  [THREADS_COMMENT_JOB_ID]: getTrustedReward(THREADS_COMMENT_JOB_ID),
  [THREADS_SEEDING_JOB_ID]: getTrustedReward(THREADS_SEEDING_JOB_ID),
}))

// Tab DUYỆT THREADS – SEEDING vừa cộng xu 1 đơn (transaction chạy trong tab) — cập nhật ví đang hiển thị + thống kê hôm nay như
// approveReport(). Chỉ sửa user đã có trong usersMap để không tạo hồ sơ thiếu field (sẽ chặn việc tải hồ sơ đầy đủ sau này).
const onThreadsCountApproved = ({ report, uid, amount }: { report: any; uid: string; amount: number }) => {
  const user = usersMap.value[uid]
  if (user) usersMap.value = { ...usersMap.value, [uid]: { ...user, balance: (Number(user.balance) || 0) + amount } }
  updateLocalStatsOnApprove(report)
}

// ============================================================================
// DUYỆT ĐƠN BÌNH LUẬN DẠO – THREADS (thưởng theo số lượng) — Admin tự nhập SỐ BÌNH LUẬN HỢP LỆ đã kiểm tra: ô nhập để
// trống, không điền sẵn số user khai báo, không được vượt số khai báo. Xu cộng = số hợp lệ × mức thưởng/bình luận lấy từ
// cấu hình job (getTrustedReward), không bao giờ từ report.reward / report.rewardPerComment (field user tự ghi lúc gửi).
// Việc cộng xu vẫn đi qua transaction của approveReport() — đơn không còn 'pending' thì chặn, không cộng trùng.
// ============================================================================
const escapeHtml = (value: any) => String(value ?? '').replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>
)[ch] || ch)

const promptThreadsCommentApproval = async (report: any, user: any, targetUid: string): Promise<{ verifiedCount: number; rate: number } | null> => {
  const rate = getTrustedReward(THREADS_COMMENT_JOB_ID)
  if (rate <= 0) {
    Swal.fire('LỖI!', 'Job BÌNH LUẬN DẠO chưa có mức thưởng / bình luận trong cấu hình (jobs.ts hoặc CẤU HÌNH JOB VIP).', 'error')
    return null
  }
  const declared = Math.floor(Number(report.commentCount)) || 0

  // Các đơn cùng job của user + đơn bất kỳ (mọi user, mọi trạng thái) có ảnh trùng SHA-256 — giúp Admin không duyệt lại
  // bình luận đã cộng xu ở đơn trước. Lỗi truy vấn chỉ làm thiếu phần cảnh báo, không chặn việc duyệt.
  Swal.fire({ title: 'ĐANG KIỂM TRA ĐƠN CŨ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() })
  const safeGetDocs = (q: any) => getDocs(q).catch((e: any) => { console.error('[Admin] Lỗi kiểm tra đơn BÌNH LUẬN DẠO:', e); return null })
  const hashes = (Array.isArray(report.proofImageHashes) ? report.proofImageHashes : []).filter(Boolean).slice(0, 10)
  const [historySnap, duplicateSnap] = await Promise.all([
    safeGetDocs(query(collection(db, 'reports'), where('uid', '==', report.uid), where('jobId', '==', THREADS_COMMENT_JOB_ID))),
    hashes.length ? safeGetDocs(query(collection(db, 'reports'), where('proofImageHashes', 'array-contains-any', hashes), limit(20))) : Promise.resolve(null)
  ])
  const history: any[] = (historySnap?.docs || []).filter(d => d.id !== report.id).map(d => d.data())
  const duplicateIds = (duplicateSnap?.docs || []).map(d => d.id).filter(id => id !== report.id)

  const approved = history.filter(r => r.status === 'approved' || r.status === 'collected')
  const approvedComments = approved.reduce((sum, r) => sum + (Number(r.verifiedCommentCount) || 0), 0)
  const lastApprovedAt = approved.map(r => r.approvedAt).filter(Boolean)
    .sort((a, b) => (b?.toMillis?.() ?? 0) - (a?.toMillis?.() ?? 0))[0]
  const historyText = history.length
    ? `${approved.length} đã duyệt (${approvedComments.toLocaleString()} bình luận${lastApprovedAt ? `, gần nhất ${formatDate(lastApprovedAt)}` : ''}) · ${history.filter(r => r.status === 'pending').length} đang chờ · ${history.filter(r => r.status === 'rejected').length} bị từ chối`
    : 'Chưa có — đây là đơn đầu tiên'
  const duplicateHtml = duplicateIds.length
    ? `<div style="margin-top:6px;padding:6px 8px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#dc2626;font-weight:700">⚠️ Có ảnh trùng với ${duplicateIds.length} đơn khác (mã: ${duplicateIds.slice(0, 3).map(id => escapeHtml(id.slice(0, 8)) + '…').join(', ')}) — kiểm tra kỹ trước khi duyệt.</div>`
    : ''
  const nick = String(report.threadsNick || '')
  const nickHtml = nick
    ? `<a href="${escapeHtml(threadsProfileUrl(nick))}" target="_blank" rel="noopener" style="color:#2563eb;font-weight:700">@${escapeHtml(nick)} ↗</a>`
    : '—'
  // Đơn từ 29/10/2026 gửi link bài đã bình luận (đơn cũ hơn chỉ có nick)
  const postUrl = seedingPostUrl(report)
  const postLinkHtml = postUrl
    ? `<a href="${escapeHtml(postUrl)}" target="_blank" rel="noopener" style="color:#2563eb;font-weight:700;word-break:break-all">${escapeHtml(postUrl.replace(/^https:\/\/www\./, ''))} ↗</a>`
    : '—'

  const { value: countInput, isConfirmed } = await Swal.fire({
    title: '💬 DUYỆT BÌNH LUẬN DẠO',
    html: `
      <div style="text-align:left;font-size:12.5px;line-height:1.8">
        <b>Tên user:</b> ${escapeHtml(user.fullName || user.username || report.fullName || '—')}<br/>
        <b>UID:</b> ${escapeHtml(targetUid || '—')}<br/>
        <b>Link bài đã bình luận:</b> ${postLinkHtml}<br/>
        ${nick ? `<b>Nick Threads:</b> ${nickHtml}<br/>` : ''}
        <b>User khai báo:</b> ${declared ? `${declared.toLocaleString()} bình luận` : '— (đơn thiếu số khai báo)'}<br/>
        <b>Mức thưởng:</b> ${rate.toLocaleString()} xu / bình luận hợp lệ<br/>
        <b>Đơn trước cùng job:</b> ${escapeHtml(historyText)}
        ${duplicateHtml}
        <div id="tc-approve-preview" style="margin-top:8px;font-weight:800;color:#059669"></div>
      </div>`,
    input: 'number',
    inputLabel: 'Số bình luận HỢP LỆ đã kiểm tra',
    inputPlaceholder: declared ? `Từ 1 đến ${declared}` : 'VD: 18',
    inputAttributes: { min: '1', step: '1', ...(declared ? { max: String(declared) } : {}) },
    showCancelButton: true,
    confirmButtonText: 'Xác nhận cộng xu ✅',
    confirmButtonColor: '#10b981',
    cancelButtonText: 'Huỷ',
    didOpen: () => {
      // Xem trước số xu sẽ cộng ngay khi gõ số bình luận hợp lệ
      const input = Swal.getInput()
      const preview = Swal.getHtmlContainer()?.querySelector<HTMLElement>('#tc-approve-preview')
      if (!input || !preview) return
      const update = () => {
        const n = Number(input.value)
        preview.textContent = input.value !== '' && Number.isInteger(n) && n >= 1
          ? `${n.toLocaleString()} × ${rate.toLocaleString()} = +${(n * rate).toLocaleString()} XU`
          : 'Nhập số bình luận hợp lệ để xem số xu sẽ cộng.'
      }
      input.addEventListener('input', update)
      update()
    },
    inputValidator: (value) => {
      const n = Number(value)
      if (value === '' || !Number.isInteger(n) || n < 1) return 'Nhập số nguyên từ 1 trở lên. Không có bình luận hợp lệ thì bấm Huỷ rồi dùng nút HỦY để từ chối đơn.'
      if (declared && n > declared) return `Không được lớn hơn số user khai báo (${declared} bình luận).`
      return undefined
    }
  })
  if (!isConfirmed) return null
  return { verifiedCount: Number(countInput), rate }
}

// ============================================================================
// DUYỆT ĐƠN ĐĂNG BÀI THREADS – SEEDING (thưởng theo số lượt trả lời) — giống BÌNH LUẬN DẠO: Admin tự nhập SỐ LƯỢT TRẢ LỜI HỢP LỆ
// (ô trống, không vượt số khai báo), xu = số hợp lệ × mức thưởng / lượt từ cấu hình job (getTrustedReward). Popup tra mọi đơn của
// CÙNG bài viết (threadsPostCode, mọi user) để Admin chỉ tính các lượt trả lời chưa từng được cộng xu ở đơn trước.
// Việc cộng xu vẫn đi qua transaction của approveReport() — đơn không còn 'pending' thì chặn, không cộng trùng.
// ============================================================================
const promptThreadsSeedingApproval = async (report: any, user: any, targetUid: string): Promise<{ verifiedCount: number; rate: number } | null> => {
  const rate = getTrustedReward(THREADS_SEEDING_JOB_ID)
  if (rate <= 0) {
    Swal.fire('LỖI!', 'Job ĐĂNG BÀI THREADS – SEEDING chưa có mức thưởng / lượt trả lời trong cấu hình (jobs.ts hoặc CẤU HÌNH JOB VIP).', 'error')
    return null
  }
  const declared = Math.floor(Number(report.commentCount)) || 0
  const postCode = String(report.threadsPostCode || '')

  // Đơn cùng bài viết (mọi user, mọi trạng thái) + đơn bất kỳ có ảnh trùng SHA-256. Lỗi truy vấn chỉ làm thiếu phần cảnh báo,
  // không chặn việc duyệt.
  Swal.fire({ title: 'ĐANG KIỂM TRA ĐƠN CŨ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() })
  const safeGetDocs = (q: any) => getDocs(q).catch((e: any) => { console.error('[Admin] Lỗi kiểm tra đơn ĐĂNG BÀI THREADS – SEEDING:', e); return null })
  const hashes = (Array.isArray(report.proofImageHashes) ? report.proofImageHashes : []).filter(Boolean).slice(0, 10)
  const [postSnap, duplicateSnap] = await Promise.all([
    postCode ? safeGetDocs(query(collection(db, 'reports'), where('threadsPostCode', '==', postCode))) : Promise.resolve(null),
    hashes.length ? safeGetDocs(query(collection(db, 'reports'), where('proofImageHashes', 'array-contains-any', hashes), limit(20))) : Promise.resolve(null)
  ])
  const samePost: any[] = (postSnap?.docs || []).filter(d => d.id !== report.id).map(d => d.data()).filter((r: any) => r.jobId === THREADS_SEEDING_JOB_ID)
  const duplicateIds = (duplicateSnap?.docs || []).map(d => d.id).filter(id => id !== report.id)

  const approved = samePost.filter(r => r.status === 'approved' || r.status === 'collected')
  const approvedReplies = approved.reduce((sum, r) => sum + (Number(r.verifiedCommentCount) || 0), 0)
  const lastApprovedAt = approved.map(r => r.approvedAt).filter(Boolean)
    .sort((a, b) => (b?.toMillis?.() ?? 0) - (a?.toMillis?.() ?? 0))[0]
  const otherUserCount = new Set(samePost.map(r => r.uid).filter(uid => uid && uid !== report.uid)).size
  const postHistoryHtml = !postCode
    ? '— (đơn thiếu mã bài viết)'
    : !postSnap
      ? '<span style="color:#dc2626;font-weight:700">Không tra được đơn cũ của bài này — kiểm tra thủ công.</span>'
      : samePost.length
        ? `<span style="color:${approved.length ? '#dc2626' : 'inherit'};font-weight:800">Đã tính ${approvedReplies.toLocaleString()} lượt trả lời</span> ở ${approved.length} đơn đã duyệt${lastApprovedAt ? ` (gần nhất ${escapeHtml(formatDate(lastApprovedAt))})` : ''} · ${samePost.filter(r => r.status === 'pending').length} đơn khác đang chờ · ${samePost.filter(r => r.status === 'rejected').length} bị từ chối`
        : 'Chưa có — đây là đơn đầu tiên của bài này'
  const otherUserHtml = otherUserCount
    ? `<div style="margin-top:6px;padding:6px 8px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#dc2626;font-weight:700">⚠️ Bài này còn được gửi từ ${otherUserCount} tài khoản khác — kiểm tra kỹ ai là chủ bài viết.</div>`
    : ''
  const duplicateHtml = duplicateIds.length
    ? `<div style="margin-top:6px;padding:6px 8px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#dc2626;font-weight:700">⚠️ Có ảnh trùng với ${duplicateIds.length} đơn khác (mã: ${duplicateIds.slice(0, 3).map(id => escapeHtml(id.slice(0, 8)) + '…').join(', ')}) — kiểm tra kỹ trước khi duyệt.</div>`
    : ''
  const postUrl = seedingPostUrl(report)
  const postLinkHtml = postUrl
    ? `<a href="${escapeHtml(postUrl)}" target="_blank" rel="noopener" style="color:#2563eb;font-weight:700;word-break:break-all">${escapeHtml(postUrl.replace(/^https:\/\/www\./, ''))} ↗</a>`
    : '— (link không hợp lệ)'
  const nick = String(report.threadsNick || '')
  const nickHtml = nick
    ? `<a href="${escapeHtml(threadsProfileUrl(nick))}" target="_blank" rel="noopener" style="color:#2563eb;font-weight:700">@${escapeHtml(nick)} ↗</a>`
    : '—'

  const { value: countInput, isConfirmed } = await Swal.fire({
    title: '📣 DUYỆT ĐĂNG BÀI THREADS – SEEDING',
    html: `
      <div style="text-align:left;font-size:12.5px;line-height:1.8">
        <b>Tên user:</b> ${escapeHtml(user.fullName || user.username || report.fullName || '—')}<br/>
        <b>UID:</b> ${escapeHtml(targetUid || '—')}<br/>
        <b>Nick Threads:</b> ${nickHtml}<br/>
        <b>Link bài Threads:</b> ${postLinkHtml}<br/>
        <b>User khai báo:</b> ${declared ? `${declared.toLocaleString()} lượt trả lời` : '— (đơn thiếu số khai báo)'}<br/>
        <b>Mức thưởng:</b> ${rate.toLocaleString()} xu / lượt trả lời hợp lệ<br/>
        <b>Bài này trước đó:</b> ${postHistoryHtml}
        ${otherUserHtml}
        ${duplicateHtml}
        <div id="ts-approve-preview" style="margin-top:8px;font-weight:800;color:#059669"></div>
      </div>`,
    input: 'number',
    inputLabel: 'Số lượt trả lời HỢP LỆ, chưa từng được tính thưởng',
    inputPlaceholder: declared ? `Từ 1 đến ${declared}` : 'VD: 10',
    inputAttributes: { min: '1', step: '1', ...(declared ? { max: String(declared) } : {}) },
    showCancelButton: true,
    confirmButtonText: 'Xác nhận cộng xu ✅',
    confirmButtonColor: '#10b981',
    cancelButtonText: 'Huỷ',
    didOpen: () => {
      // Xem trước số xu sẽ cộng ngay khi gõ số lượt trả lời hợp lệ
      const input = Swal.getInput()
      const preview = Swal.getHtmlContainer()?.querySelector<HTMLElement>('#ts-approve-preview')
      if (!input || !preview) return
      const update = () => {
        const n = Number(input.value)
        preview.textContent = input.value !== '' && Number.isInteger(n) && n >= 1
          ? `${n.toLocaleString()} × ${rate.toLocaleString()} = +${(n * rate).toLocaleString()} XU`
          : 'Nhập số lượt trả lời hợp lệ để xem số xu sẽ cộng.'
      }
      input.addEventListener('input', update)
      update()
    },
    inputValidator: (value) => {
      const n = Number(value)
      if (value === '' || !Number.isInteger(n) || n < 1) return 'Nhập số nguyên từ 1 trở lên. Không có lượt trả lời hợp lệ thì bấm Huỷ rồi dùng nút HỦY để từ chối đơn.'
      if (declared && n > declared) return `Không được lớn hơn số user khai báo (${declared} lượt trả lời).`
      return undefined
    }
  })
  if (!isConfirmed) return null
  return { verifiedCount: Number(countInput), rate }
}

// ============================================================================
// CỘNG XU CHO ĐƠN reports (job thường / VIP / referral ABBANK) — bấm 1 nút duy nhất.
// Dùng Firestore transaction: đọc lại report + user ngay trước khi ghi, chặn cộng trùng
// nếu report không còn 'pending', và chỉ update field balance (increment) — không bao giờ
// setDoc ghi đè toàn bộ user hay ép balance về một số cố định.
// ============================================================================
const approveReport = async (report: any) => {
  const targetUid = effUid(report)
  const isReferral = report.jobId === ABBANK_REFERRAL_JOB_ID
  const user = usersMap.value[targetUid] || {}

  let amount = 0
  // Đơn thưởng theo số lượng (BÌNH LUẬN DẠO / ĐĂNG BÀI THREADS – SEEDING): Admin nhập số hợp lệ thay cho số xu
  // (xem promptThreadsCommentApproval / promptThreadsSeedingApproval)
  let countApproval: { verifiedCount: number; rate: number } | null = null
  if (isCountRewardJob(report.jobId)) {
    countApproval = report.jobId === THREADS_SEEDING_JOB_ID
      ? await promptThreadsSeedingApproval(report, user, targetUid)
      : await promptThreadsCommentApproval(report, user, targetUid)
    if (!countApproval) return
    amount = countApproval.verifiedCount * countApproval.rate
  } else {
    // Số đề xuất LUÔN lấy từ cấu hình job đáng tin cậy — không dùng report.reward (client-submitted)
    // để tránh user tự sửa reward lúc gửi đơn. Admin vẫn có thể sửa số trước khi xác nhận nếu cần.
    const suggestedReward = getTrustedReward(report.jobId)

    const { value: rewardInput, isConfirmed } = await Swal.fire({
      title: '💰 CỘNG XU ĐƠN NÀY',
      html: `
        <div style="text-align:left;font-size:12.5px;line-height:1.8">
          <b>Tên user:</b> ${user.fullName || user.username || report.bankAccountHolderName || report.fullName || '—'}<br/>
          <b>SĐT:</b> ${report.bankRegisteredPhone || report.phoneRef || user.phoneRef || user.phone || '—'}<br/>
          <b>UID:</b> ${targetUid || '—'}<br/>
          <b>Tên job:</b> ${report.jobName || '—'}<br/>
          <b>Mã đơn:</b> ${report.id}<br/>
          <b>Trạng thái hiện tại:</b> ${report.status}
        </div>`,
      input: 'number',
      inputValue: suggestedReward,
      inputLabel: `Số xu cộng (đề xuất ${suggestedReward.toLocaleString()} xu — lấy từ cấu hình job)`,
      showCancelButton: true,
      confirmButtonText: 'Xác nhận cộng xu ✅',
      confirmButtonColor: '#10b981',
      cancelButtonText: 'Huỷ'
    })
    if (!isConfirmed) return
    amount = Math.max(0, Math.round(Number(rewardInput) || 0))
  }

  try {
    let newSuccessNumber = 0
    let isVipReport = false
    await runTransaction(db, async (tx) => {
      const reportRef = doc(db, "reports", report.id)
      const reportSnap = await tx.get(reportRef)
      if (!reportSnap.exists()) throw new Error('Đơn không tồn tại.')
      if (reportSnap.data().status !== 'pending') throw new Error('Đơn này đã được xử lý trước đó.')
      // Đơn thưởng theo số lượng: đối chiếu lại số hợp lệ với số khai báo trên bản mới nhất từ server
      if (countApproval) {
        const declared = Math.floor(Number(reportSnap.data().commentCount)) || 0
        if (declared > 0 && countApproval.verifiedCount > declared) throw new Error(`Số ${countUnit(report.jobId)} hợp lệ vượt số user khai báo (${declared}).`)
      }

      const userRef = doc(db, "users", targetUid)
      const userSnap = await tx.get(userRef)
      if (!userSnap.exists()) throw new Error('User chưa có hồ sơ ví.')

      // Đơn VIP (bank/chứng khoán/giới thiệu, bao gồm momo/vietcombank/abbank/lpbank-plus/referral_*)
      // → tính +1 nhiệm vụ VIP cho điều kiện mở khóa rút tiền. Guard "status !== 'pending'" phía trên
      // đã đảm bảo 1 đơn chỉ được duyệt đúng 1 lần nên không cần cờ chống trùng riêng.
      isVipReport = isAppJob(reportSnap.data())

      const reportUpdates: any = {
        status: 'approved',
        actualReward: amount,
        reward: amount,
        approvedAt: serverTimestamp(),
        approvedBy: auth.currentUser?.email || auth.currentUser?.uid || null
      }
      if (countApproval) {
        reportUpdates.verifiedCommentCount = countApproval.verifiedCount
        reportUpdates.rewardPerComment = countApproval.rate
      }

      // Tái khẳng định các field phân loại VIP cho đơn giới thiệu MOMO/ABBANK/LPBANK PLUS —
      // đảm bảo đơn luôn được tính là nhiệm vụ VIP dù report gốc có thiếu field nào đó.
      if (report.jobId === MOMO_REFERRAL_JOB_ID) {
        reportUpdates.jobCategory = 'vip'
        reportUpdates.category = 'vip'
        reportUpdates.jobType = 'vip'
        reportUpdates.isVip = true
        reportUpdates.bankType = 'momo'
        reportUpdates.referralProgram = 'momo'
      } else if (report.jobId === ABBANK_REFERRAL_JOB_ID) {
        reportUpdates.jobCategory = 'vip'
        reportUpdates.category = 'vip'
        reportUpdates.jobType = 'vip'
        reportUpdates.isVip = true
        reportUpdates.bankType = 'abbank'
        reportUpdates.referralProgram = 'abbank'
      } else if (report.jobId === LPBANK_PLUS_REFERRAL_JOB_ID) {
        reportUpdates.jobCategory = 'vip'
        reportUpdates.category = 'vip'
        reportUpdates.jobType = 'vip'
        reportUpdates.isVip = true
        reportUpdates.bankType = 'lpbank'
        reportUpdates.referralProgram = 'lpbank'
      } else if (report.jobId === SHOPEE_PAY_REFERRAL_JOB_ID) {
        reportUpdates.jobCategory = 'vip'
        reportUpdates.category = 'vip'
        reportUpdates.jobType = 'vip'
        reportUpdates.isVip = true
        reportUpdates.bankType = 'shopeepay'
        reportUpdates.referralProgram = 'shopeepay'
      } else if (report.jobId === TPBANK_REFERRAL_JOB_ID || report.jobId === TPBANK_NEW_REFERRAL_JOB_ID) {
        reportUpdates.jobCategory = 'vip'
        reportUpdates.category = 'vip'
        reportUpdates.jobType = 'vip'
        reportUpdates.isVip = true
        reportUpdates.bankType = 'tpbank'
        reportUpdates.referralProgram = 'tpbank'
      }

      // Chỉ update/increment field cần thiết — không bao giờ setDoc ghi đè toàn bộ users/{uid}.
      const userUpdates: any = { balance: increment(amount) }
      if (isVipReport) userUpdates.vipCompletedCount = increment(1)

      if (isReferral) {
        const rawCount = Number(userSnap.data()?.abbankReferralPaidCount)
        const successCountBefore = Number.isFinite(rawCount) && rawCount >= 0 ? rawCount : 0
        newSuccessNumber = successCountBefore + 1
        reportUpdates.referralSuccessNumber = newSuccessNumber
        reportUpdates.referralProgram = 'abbank'
        userUpdates.abbankReferralPaidCount = newSuccessNumber
        // merge:true — chỉ ghi các field trong userUpdates, không đụng tới phần còn lại của user doc
        tx.set(userRef, userUpdates, { merge: true })
      } else {
        tx.update(userRef, userUpdates)
      }

      tx.update(reportRef, reportUpdates)
    })

    const curBal = Number(usersMap.value[targetUid]?.balance) || 0
    const curVipCount = Number(usersMap.value[targetUid]?.vipCompletedCount) || 0
    usersMap.value = {
      ...usersMap.value,
      [targetUid]: {
        ...usersMap.value[targetUid],
        balance: curBal + amount,
        ...(isVipReport ? { vipCompletedCount: curVipCount + 1 } : {}),
        ...(isReferral ? { abbankReferralPaidCount: newSuccessNumber } : {})
      }
    }
    Swal.fire('ĐÃ CỘNG XU!', `+${amount.toLocaleString()} XU${isReferral ? ` — Lần giới thiệu #${newSuccessNumber}` : ''}${countApproval ? ` — ${countApproval.verifiedCount} ${countUnit(report.jobId)} hợp lệ` : ''}`, 'success')
    updateLocalStatsOnApprove(report)
  } catch (e: any) {
    Swal.fire('LỖI!', e.message || String(e), 'error')
  }
}

const deleteReport = async (id: string) => {
  if (confirm("XÓA VĨNH VIỄN?")) try { await deleteDoc(doc(db, "reports", id)) } catch (e) { alert("LỖI: " + e) }
}

// Balance của user CHỈ bị trừ ở đây, lúc Admin duyệt — KHÔNG còn bị trừ lúc user gửi yêu cầu
// (xem WithdrawView.vue). Dùng transaction: đọc lại withdrawal + user ngay trước khi ghi,
// chặn duyệt trùng (không còn 'pending'), và chặn duyệt nếu balance hiện tại không đủ —
// kể cả khi user có nhiều lệnh rút pending cộng dồn vượt quá số dư thật.
const approveWithdrawal = async (item: any) => {
  const { isConfirmed } = await Swal.fire({ title: 'XÁC NHẬN ĐÃ CHUYỂN KHOẢN?', text: `${getVndAmount(item).toLocaleString('vi-VN')} VNĐ`, icon: 'warning', showCancelButton: true, confirmButtonText: 'ĐÃ CHUYỂN', confirmButtonColor: '#10b981', cancelButtonText: 'HỦY' })
  if (!isConfirmed) return
  try {
    await runTransaction(db, async (tx) => {
      const withdrawalRef = doc(db, "withdrawals", item.id)
      const withdrawalSnap = await tx.get(withdrawalRef)
      if (!withdrawalSnap.exists()) throw new Error('Yêu cầu rút tiền không tồn tại.')
      if (withdrawalSnap.data().status !== 'pending') throw new Error('Yêu cầu này đã được xử lý trước đó.')

      const amount = getXuAmount(withdrawalSnap.data())
      // Chặn amount âm/0/NaN/dữ liệu hỏng — không được trừ (hay cộng ngược) balance với số tiền rác.
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Số tiền rút không hợp lệ (phải là số dương).')

      const userRef = doc(db, "users", item.uid)
      const userSnap = await tx.get(userRef)
      if (!userSnap.exists()) throw new Error('User chưa có hồ sơ ví.')
      const currentBalance = Number(userSnap.data()?.balance) || 0
      if (currentBalance < amount) throw new Error('Số dư hiện tại của user không đủ để duyệt lệnh rút này.')

      const userUpdates: Record<string, any> = { balance: increment(-amount), hasPendingWithdraw: false }
      if (amount === 150000) {
        // Đọc lại users/{uid}.withdraw150kUsed ngay trong transaction — chặn duyệt trùng mốc 150k
        // (ví dụ 2 đơn 150k pending cùng lúc, hoặc admin bấm duyệt 2 lần) dù đơn đang ở trạng thái 'pending'.
        if (userSnap.data()?.withdraw150kUsed === true) {
          throw new Error('User này đã sử dụng mốc rút 150.000 xu rồi.')
        }
        userUpdates.withdraw150kUsed = true
        userUpdates.withdraw150kUsedAt = serverTimestamp()
        userUpdates.withdraw150kWithdrawalId = item.id
      }

      tx.update(userRef, userUpdates)
      tx.update(withdrawalRef, { status: 'approved', paidAt: serverTimestamp() })
    })
    Swal.fire('HOÀN TẤT! 🎉', 'Duyệt rút tiền thành công!', 'success')
  } catch (e: any) { Swal.fire('LỖI!', e.message || String(e), 'error') }
}

// Balance chưa từng bị trừ lúc user gửi yêu cầu, nên từ chối KHÔNG cần hoàn xu nữa —
// chỉ đổi trạng thái. Vẫn check 'pending' trong transaction để chặn xử lý trùng.
const rejectWithdrawal = async (item: any) => {
  const { value: note, isConfirmed } = await Swal.fire({ title: 'TỪ CHỐI RÚT TIỀN', input: 'text', inputPlaceholder: 'Lý do...', showCancelButton: true, confirmButtonColor: '#ef4444' })
  if (!isConfirmed) return
  try {
    await runTransaction(db, async (tx) => {
      const withdrawalRef = doc(db, "withdrawals", item.id)
      const withdrawalSnap = await tx.get(withdrawalRef)
      if (!withdrawalSnap.exists()) throw new Error('Yêu cầu rút tiền không tồn tại.')
      if (withdrawalSnap.data().status !== 'pending') throw new Error('Yêu cầu này đã được xử lý trước đó.')

      tx.update(withdrawalRef, { status: 'rejected', adminNote: note || 'Từ chối' })
      tx.update(doc(db, "users", item.uid), { hasPendingWithdraw: false })
    })
    Swal.fire('Đã từ chối!', 'Yêu cầu rút tiền đã bị từ chối.', 'success')
  } catch (e: any) { Swal.fire('LỖI!', e.message || String(e), 'error') }
}

const deleteWithdrawal = async (id: string) => {
  if (confirm("XÓA? KHÔNG HOÀN TIỀN!")) try { await deleteDoc(doc(db, "withdrawals", id)) } catch (e) { alert("LỖI: " + e) }
}

const formatDate = (ts: any) => {
  if (!ts) return ''
  const d = ts.toDate ? ts.toDate() : new Date(ts)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2,'0')} - ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`
}

const handleAdminLogout = async () => {
  if (confirm('XÁC NHẬN THOÁT?')) { await signOut(auth); router.push('/') }
}
</script>

<template>
  <div class="admin-theme min-h-screen bg-[var(--admin-bg)] flex flex-col items-center justify-center" v-if="isCheckingAuth">
    <div class="w-16 h-16 border-4 border-[var(--admin-primary)] border-t-transparent rounded-full animate-spin"></div>
    <p class="mt-4 text-[var(--admin-primary)] font-black italic uppercase tracking-widest text-sm">Đang xác minh Admin...</p>
  </div>

  <!-- LOGIN FORM -->
  <div class="admin-theme min-h-screen bg-[var(--admin-bg)] flex items-center justify-center p-4" v-else-if="!isLoggedIn">
    <div class="w-full max-w-sm">
      <div class="text-center mb-8">
        <h1 class="text-4xl font-black italic uppercase text-[var(--admin-text)] tracking-tighter">ADMIN <span class="text-[var(--admin-primary)]">LOGIN</span></h1>
        <p class="text-[var(--admin-muted)] text-[10px] tracking-[3px] mt-2 font-black italic uppercase">MMO PRO · FREELANCE · RAP JOB</p>
      </div>
      <div class="bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-3xl p-8 shadow-lg">
        <div class="space-y-4">
          <div>
            <label class="text-[10px] text-[var(--admin-muted)] font-black italic uppercase tracking-widest block mb-2">EMAIL</label>
            <input
              class="w-full bg-[var(--admin-card-soft)] text-[var(--admin-text)] text-sm py-3 px-4 rounded-xl border border-[var(--admin-border)] outline-none focus:border-[var(--admin-primary)] transition-colors font-sans not-italic normal-case placeholder:text-slate-400"
              type="email" v-model="loginEmail" placeholder="admin@example.com" @keyup.enter="loginAdmin"
            />
          </div>
          <div>
            <label class="text-[10px] text-[var(--admin-muted)] font-black italic uppercase tracking-widest block mb-2">MẬT KHẨU</label>
            <input
              class="w-full bg-[var(--admin-card-soft)] text-[var(--admin-text)] text-sm py-3 px-4 rounded-xl border border-[var(--admin-border)] outline-none focus:border-[var(--admin-primary)] transition-colors font-sans not-italic normal-case placeholder:text-slate-400"
              type="password" v-model="loginPassword" placeholder="••••••••" @keyup.enter="loginAdmin"
            />
          </div>
          <div class="bg-red-50 border border-red-200 rounded-xl px-4 py-3" v-if="loginError">
            <p class="text-[var(--admin-danger)] text-xs font-sans not-italic normal-case font-bold">{{ loginError }}</p>
          </div>
          <button
            class="w-full bg-[var(--admin-primary)] hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-black italic uppercase tracking-widest py-3.5 rounded-xl transition-all active:scale-95 shadow-md flex items-center justify-center gap-2 mt-2"
            @click="loginAdmin" :disabled="isLoginLoading"
          >
            <div class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" v-if="isLoginLoading"></div>
            <span>{{ isLoginLoading ? 'ĐANG ĐĂNG NHẬP...' : 'ĐĂNG NHẬP' }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>

  <div class="admin-theme min-h-screen bg-[var(--admin-bg)] p-4 md:p-10 font-black italic uppercase text-left selection:bg-blue-200 relative" v-else>

    <!-- NHẮC DUYỆT ĐƠN JOB KHÁC — popup giữa màn hình (teleport ra body), không âm thanh -->
    <ApprovalReminderModal :show="reminderVisible" :result="reminderResult" :elapsed-ms="reminderElapsedMs"
                           @view="openOtherPendingFromReminder" @snooze="approvalReminder.snooze()" />

    <!-- ZOOM ẢNH -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[6000] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md cursor-zoom-out" v-if="selectedImage" @click="closeImage">
        <button class="absolute top-6 right-6 w-12 h-12 bg-slate-800 border border-slate-700 hover:bg-red-600 rounded-full flex items-center justify-center text-white z-[6010]" @click.stop="closeImage">✕</button>
        <img class="max-w-full max-h-[90vh] rounded-2xl object-contain z-[6005] cursor-default" :src="selectedImage" @click.stop />
      </div>
    </Transition>

    <!-- POPUP XEM VIDEO -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[6000] flex items-center justify-center p-4 bg-black/95 backdrop-blur-md" v-if="playingVideoUrl" @click="playingVideoUrl = null">
        <button class="absolute top-6 right-6 w-12 h-12 bg-slate-800 hover:bg-red-600 rounded-full flex items-center justify-center text-white z-[6010]" @click.stop="playingVideoUrl = null">✕</button>
        <video class="max-w-full max-h-[85vh] rounded-2xl z-[6005]" :src="playingVideoUrl" controls autoplay @click.stop></video>
      </div>
    </Transition>

    <!-- POPUP HỦY -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[5000] flex items-center justify-center px-4" v-if="showRejectPopup">
        <div class="absolute inset-0 bg-black/80 backdrop-blur-sm" @click="closeRejectPopup"></div>
        <div class="admin-theme relative bg-[var(--admin-card)] border border-red-200 w-full max-w-md p-6 rounded-2xl shadow-xl text-center">
          <h3 class="text-xl text-[var(--admin-danger)] mb-4">TỪ CHỐI BẰNG CHỨNG</h3>
          <p class="text-[var(--admin-muted)] text-xs normal-case not-italic font-bold mb-4">Vui lòng nhập lý do từ chối để khách hàng biết.</p>
          <div class="flex flex-wrap gap-2 mb-4 justify-center" v-if="selectedReportForReject?.jobId === ABBANK_REFERRAL_JOB_ID">
            <button v-for="r in referralRejectReasons" :key="r"
                    class="px-3 py-1.5 bg-[var(--admin-card-soft)] hover:bg-[var(--admin-danger)] text-[var(--admin-muted)] hover:text-white rounded-lg text-[10px] font-sans not-italic normal-case transition-colors"
                    @click="rejectReason = r">{{ r }}</button>
          </div>
          <div class="flex flex-wrap gap-2 mb-4 justify-center" v-else-if="selectedReportForReject?.jobId === THREADS_COMMENT_JOB_ID">
            <button v-for="r in THREADS_COMMENT_REJECT_REASONS" :key="r"
                    class="px-3 py-1.5 bg-[var(--admin-card-soft)] hover:bg-[var(--admin-danger)] text-[var(--admin-muted)] hover:text-white rounded-lg text-[10px] font-sans not-italic normal-case transition-colors"
                    @click="rejectReason = r">{{ r }}</button>
          </div>
          <div class="flex flex-wrap gap-2 mb-4 justify-center" v-else-if="selectedReportForReject?.jobId === THREADS_SEEDING_JOB_ID">
            <button v-for="r in THREADS_SEEDING_REJECT_REASONS" :key="r"
                    class="px-3 py-1.5 bg-[var(--admin-card-soft)] hover:bg-[var(--admin-danger)] text-[var(--admin-muted)] hover:text-white rounded-lg text-[10px] font-sans not-italic normal-case transition-colors"
                    @click="rejectReason = r">{{ r }}</button>
          </div>
          <textarea class="w-full bg-[var(--admin-card-soft)] text-[var(--admin-text)] border border-[var(--admin-border)] rounded-xl p-3 mb-6 font-sans normal-case not-italic text-sm outline-none focus:border-[var(--admin-danger)]" v-model="rejectReason" rows="3" placeholder="Ví dụ: Ảnh mờ, Sai thông tin..."></textarea>
          <div class="flex gap-3 justify-end">
            <button class="px-5 py-2 bg-[var(--admin-card-soft)] text-[var(--admin-muted)] hover:bg-slate-200 rounded-xl text-xs" @click="closeRejectPopup">HỦY BỎ</button>
            <button class="px-5 py-2 bg-[var(--admin-danger)] hover:bg-red-700 text-white rounded-xl text-xs shadow-md" @click="confirmReject">XÁC NHẬN TỪ CHỐI</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- POPUP NHẮN TIN -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[5000] flex items-center justify-center px-4" v-if="showMessagePopup">
        <div class="absolute inset-0 bg-black/80 backdrop-blur-sm" @click="closeMessagePopup"></div>
        <div class="admin-theme relative bg-[var(--admin-card)] border border-blue-200 w-full max-w-md p-6 rounded-2xl shadow-xl text-center">
          <h3 class="text-xl text-[var(--admin-primary)] mb-4">GỬI LỜI NHẮN (ĐƠN VẪN CHỜ)</h3>
          <p class="text-[var(--admin-muted)] text-xs normal-case not-italic font-bold mb-4">Lời nhắn sẽ hiển thị cho khách nhưng đơn không bị Hủy.</p>
          <textarea class="w-full bg-[var(--admin-card-soft)] text-[var(--admin-text)] border border-[var(--admin-border)] rounded-xl p-3 mb-6 font-sans normal-case not-italic text-sm outline-none focus:border-[var(--admin-primary)]" v-model="messageText" rows="3" placeholder="Ví dụ: Bạn nhắn tin cho Admin để kiểm tra lại nhé..."></textarea>
          <div class="flex gap-3 justify-end">
            <button class="px-5 py-2 bg-[var(--admin-card-soft)] text-[var(--admin-muted)] hover:bg-slate-200 rounded-xl text-xs" @click="closeMessagePopup">HỦY BỎ</button>
            <button class="px-5 py-2 bg-[var(--admin-primary)] hover:bg-blue-700 text-white rounded-xl text-xs shadow-md" @click="confirmMessage">GỬI LỜI NHẮN</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- GẮN HỒ SƠ VÍ THỦ CÔNG -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[5000] flex items-center justify-center px-4" v-if="walletLinkModal.open">
        <div class="absolute inset-0 bg-black/80 backdrop-blur-sm" @click="closeWalletLinkModal"></div>
        <div class="admin-theme relative bg-[var(--admin-card)] border border-blue-200 w-full max-w-md p-6 rounded-2xl shadow-xl">
          <div class="flex justify-between items-center mb-3">
            <h3 class="text-[var(--admin-primary)] text-base font-black tracking-widest">GẮN HỒ SƠ VÍ THỦ CÔNG</h3>
            <button class="text-[var(--admin-muted)] hover:text-[var(--admin-danger)] text-lg leading-none" @click="closeWalletLinkModal">✕</button>
          </div>
          <p class="text-[var(--admin-muted)] text-[11px] mb-3 font-sans not-italic normal-case">Đơn UID gốc: {{ walletLinkModal.report?.uid }}</p>
          <div class="flex gap-2 mb-2">
            <input v-model="walletLinkQuery" @keyup.enter="searchUsersToLink" type="text" placeholder="SĐT / Tên đăng nhập / Họ tên / UID"
                   class="flex-1 bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-lg px-3 py-2 text-sm text-[var(--admin-text)] placeholder-slate-400 outline-none focus:border-[var(--admin-primary)] font-sans not-italic normal-case" />
            <button @click="searchUsersToLink" :disabled="walletLinkLoading"
                    class="bg-[var(--admin-primary)] hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-black uppercase transition-all active:scale-95">
              {{ walletLinkLoading ? '...' : 'Tìm' }}
            </button>
          </div>
          <p v-if="walletLinkError" class="text-[var(--admin-danger)] text-[11px] mb-2 font-sans not-italic normal-case">{{ walletLinkError }}</p>
          <div class="max-h-64 overflow-y-auto space-y-2">
            <div v-for="r in walletLinkResults" :key="r.uid" class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-lg p-3 flex justify-between items-center gap-2">
              <div class="text-xs min-w-0 font-sans not-italic normal-case">
                <div class="text-[var(--admin-text)] font-bold truncate">{{ r.data?.fullName || r.data?.username || 'Chưa cập nhật' }}</div>
                <div class="text-[var(--admin-muted)] text-[10px] truncate">UID: {{ r.uid?.slice(0, 8) }}… · SĐT: {{ r.data?.phone || '—' }} · Ví: {{ (r.data?.balance || 0).toLocaleString('vi-VN') }} XU</div>
              </div>
              <button @click="confirmWalletLink(r)"
                      class="bg-[var(--admin-success)] hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all active:scale-95 shrink-0">
                Chọn
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- HEADER -->
    <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
      <h1 class="text-3xl md:text-5xl text-[var(--admin-text)] tracking-tighter leading-none">HỆ THỐNG <span class="text-[var(--admin-primary)]">ADMIN</span></h1>
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-1 bg-[var(--admin-card)] p-1.5 rounded-xl border border-[var(--admin-border)] shadow-sm">
          <input class="bg-white text-[var(--admin-text)] text-[10px] py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none w-[170px] md:w-[200px] placeholder:text-slate-400 font-sans not-italic normal-case" v-model="searchQuery" @keyup.enter="handleSearch" type="text" placeholder="🔎 Username, SĐT, UID, mã đơn..." />
          <button class="bg-[var(--admin-primary)] hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-[10px] font-black" @click="handleSearch">TÌM</button>
          <button class="bg-slate-200 hover:bg-slate-300 text-[var(--admin-text)] px-2 py-2 rounded-lg text-[10px] font-black" v-if="searchQuery" @click="searchQuery = ''; handleSearch()">✕</button>
        </div>
        <div class="flex items-center gap-2 bg-[var(--admin-card)] p-1.5 rounded-xl border border-[var(--admin-border)] shadow-sm">
          <span class="text-[10px] text-[var(--admin-success)] tracking-[2px] ml-2 hidden md:inline">TRẠNG THÁI:</span>
          <select class="bg-white text-[var(--admin-text)] text-[10px] py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none cursor-pointer" v-model="statusFilter">
            <option value="pending">⏳ ĐANG CHỜ DUYỆT</option>
            <option value="all">📚 TẤT CẢ LỊCH SỬ</option>
            <option value="approved">✅ ĐÃ DUYỆT</option>
            <option value="rejected">❌ BỊ HỦY</option>
          </select>
        </div>
        <div class="flex items-center gap-2 bg-[var(--admin-card)] p-1.5 rounded-xl border border-[var(--admin-border)] shadow-sm">
          <span class="text-[10px] text-[var(--admin-muted)] tracking-[2px] ml-2 hidden md:inline">LỌC SITE:</span>
          <select class="bg-white text-[var(--admin-text)] text-[10px] py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none cursor-pointer" v-model="siteFilter">
            <option value="all">TẤT CẢ</option>
            <option value="mmo">MMO PRO</option>
            <option value="freelance">FREELANCE</option>
            <option value="rapjob">RAP JOB</option>
            <option value="none">CHƯA GẮN SITE</option>
          </select>
        </div>
        <button class="bg-slate-200 text-[var(--admin-text)] px-6 py-2.5 rounded-xl text-[10px] hover:bg-[var(--admin-danger)] hover:text-white transition-colors" @click="handleAdminLogout">THOÁT</button>
      </div>
    </div>

    <!-- THỐNG KÊ -->
    <div class="grid grid-cols-1 md:grid-cols-12 gap-4 mb-8">
      <div class="md:col-span-4 flex flex-col gap-4">
        <div class="flex-1 bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-2xl p-5 shadow-sm relative overflow-hidden group">
          <div class="absolute -right-4 -top-4 text-7xl opacity-5 group-hover:scale-110 transition-transform">📊</div>
          <div class="flex justify-between items-start mb-2">
            <p class="text-[var(--admin-muted)] text-[10px] font-black tracking-widest uppercase">TỔNG DUYỆT HÔM NAY</p>
            <div class="flex gap-2">
              <button class="bg-[var(--admin-success)] hover:bg-emerald-700 text-white px-4 py-2 rounded-xl tracking-widest text-xs font-black shadow-sm active:scale-95" @click="saveDailyNote">📝 CHỐT SỔ</button>
              <button class="text-[var(--admin-muted)] hover:text-[var(--admin-primary)] active:scale-90 bg-[var(--admin-card-soft)] p-2 rounded-xl border border-[var(--admin-border)]" @click="loadDashboardStats">
                <svg :class="['w-5 h-5', isStatsLoading ? 'animate-spin text-[var(--admin-primary)]' : '']" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
              </button>
            </div>
          </div>
          <div class="text-4xl text-[var(--admin-success)] font-black">
            {{ isStatsLoading ? '...' : statsTodayTotal }} <span class="text-sm text-[var(--admin-muted)] font-bold uppercase tracking-widest">Đơn</span>
          </div>
        </div>
        <div class="flex-1 bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-2xl p-5 shadow-sm relative overflow-hidden group">
          <div class="absolute -right-4 -top-4 text-7xl opacity-5 group-hover:scale-110 transition-transform">📱</div>
          <p class="text-[var(--admin-muted)] text-[10px] font-black tracking-widest mb-2 uppercase">APP NGÂN HÀNG HÔM NAY</p>
          <div class="text-4xl text-[var(--admin-primary)] font-black">
            {{ isStatsLoading ? '...' : statsTodayAppTotal }} <span class="text-sm text-[var(--admin-muted)] font-bold uppercase tracking-widest">Đơn</span>
          </div>
        </div>
      </div>
      <div class="md:col-span-8 bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-2xl p-5 shadow-sm">
        <p class="text-[var(--admin-muted)] text-[10px] font-black tracking-widest mb-4 uppercase flex items-center gap-2">
          <span>CHI TIẾT ĐỐI SOÁT</span>
          <span class="bg-blue-100 text-[var(--admin-primary)] px-2 py-0.5 rounded text-[8px] border border-blue-200">LIVE</span>
        </p>
        <div class="flex justify-center items-center py-6" v-if="isVipJobsLoading || isStatsReportsLoading">
          <div class="w-6 h-6 border-2 border-[var(--admin-primary)] border-t-transparent rounded-full animate-spin"></div>
        </div>
        <div class="py-6 text-center text-slate-400 text-[10px] tracking-widest" v-else-if="!visibleVipStatsJobs.length">
          KHÔNG CÓ JOB VIP NÀO ĐANG MỞ.
        </div>
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3" v-else>
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-xl p-4 flex flex-col gap-2" v-for="job in visibleVipStatsJobs" :key="job.id">
            <div class="text-[10px] text-[var(--admin-primary)] font-black tracking-widest uppercase border-b border-[var(--admin-border)] pb-2 flex items-center justify-between gap-2">
              <span class="truncate">{{ statsAppBreakdown[job.jobId || job.id]?.title || job.title || job.id }}</span>
              <span class="bg-amber-100 text-amber-600 border border-amber-200 px-1.5 py-0.5 rounded text-[8px] shrink-0 normal-case" v-if="job.badge">{{ job.badge }}</span>
            </div>
            <div class="flex justify-between items-center mt-1">
              <span class="text-[var(--admin-muted)] text-[10px] uppercase font-bold">Hôm nay:</span>
              <span :class="['text-base font-black', (statsAppBreakdown[job.jobId || job.id]?.today || 0) > 0 ? 'text-[var(--admin-success)]' : 'text-[var(--admin-muted)]']">{{ statsAppBreakdown[job.jobId || job.id]?.today || 0 }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- SỔ TAY -->
    <div class="mb-8">
      <p class="text-[var(--admin-primary)] text-[10px] font-black tracking-[3px] mb-3 ml-2">📒 SỔ TAY ĐỐI SOÁT LỊCH SỬ</p>
      <div class="bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-3xl p-4 overflow-x-auto shadow-sm">
        <table class="w-full text-left">
          <tbody class="divide-y divide-[var(--admin-border)] italic">
            <tr class="group hover:bg-slate-50" v-for="note in dailyNotes" :key="note.id">
              <td class="py-3 px-4 whitespace-nowrap text-[var(--admin-success)] text-xs font-black">{{ note.dateLabel }}</td>
              <td class="py-3 px-4 text-[var(--admin-text)] text-[11px] normal-case font-bold w-full">{{ note.content }}</td>
              <td class="py-3 px-4 text-right whitespace-nowrap text-[var(--admin-muted)] text-[10px] font-black uppercase">Tổng: <span class="text-[var(--admin-text)]">{{ note.totalToday }}</span> đơn</td>
              <td class="py-3 px-4 text-right"><button class="text-slate-300 group-hover:text-[var(--admin-danger)] transition-colors text-lg" @click="deleteNote(note.id)">✕</button></td>
            </tr>
            <tr v-if="dailyNotes.length === 0">
              <td class="py-10 text-center text-slate-400 text-[10px] tracking-[2px]" colspan="4">CHƯA CÓ LỊCH SỬ ĐỐI SOÁT NÀO.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- TABS -->
    <div id="admin-tabs" class="flex gap-3 mb-6 flex-wrap scroll-mt-4">
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'app_jobs' ? 'bg-indigo-600 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'app_jobs'">
        APP NGÂN HÀNG ({{ reportTabBadge('app') }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'other_jobs' ? 'bg-[var(--admin-primary)] text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'other_jobs'">
        JOB KHÁC ({{ reportTabBadge('other') }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'withdrawals' ? 'bg-[var(--admin-success)] text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'withdrawals'">
        RÚT TIỀN ({{ withdrawalsError && !searchQuery.trim() ? '!' : `${filteredWithdrawals.length}${withdrawalsLimitHit && !searchQuery.trim() ? '+' : ''}` }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'daily_threads' ? 'bg-teal-600 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'daily_threads'">
        🧵 THREAD HẰNG NGÀY ({{ dailyThreadReportsCount }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'threads_count' ? 'bg-violet-600 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'threads_count'">
        📝 DUYỆT THREADS – SEEDING ({{ threadsCountPendingCount }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'vip_jobs' ? 'bg-[var(--admin-warning)] text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'vip_jobs'">
        ⚙️ CẤU HÌNH JOB VIP ({{ vipJobs.length }})
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'app_config' ? 'bg-slate-500 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'app_config'">
        ⚙️ CẤU HÌNH WEB
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'support_config' ? 'bg-rose-600 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'support_config'">
        💬 HỖ TRỢ
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'storage_clean' ? 'bg-rose-700 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'storage_clean'">
        🧹 DỌN ẢNH STORAGE
      </button>
      <button :class="['px-5 py-3 rounded-xl tracking-widest transition-all text-xs', activeTab === 'post_threads_config' ? 'bg-fuchsia-600 text-white shadow-sm' : 'bg-[var(--admin-card)] text-[var(--admin-muted)] border border-[var(--admin-border)] hover:bg-[var(--admin-card-soft)]']" @click="activeTab = 'post_threads_config'">
        🧵 CẤU HÌNH ĐĂNG BÀI THREADS
      </button>
    </div>

    <!-- BẢNG CHÍNH -->
    <div class="admin-theme bg-[var(--admin-card)] border border-[var(--admin-border)] rounded-[30px] overflow-hidden shadow-sm">
      <div class="p-20 text-center text-[var(--admin-primary)] animate-pulse tracking-widest" v-if="isLoading && activeTab !== 'vip_jobs' && activeTab !== 'app_config' && activeTab !== 'support_config' && activeTab !== 'daily_threads' && activeTab !== 'storage_clean' && activeTab !== 'post_threads_config' && activeTab !== 'threads_count'">ĐANG TẢI...</div>

      <!-- APP JOBS & OTHER JOBS -->
      <div class="overflow-x-auto" v-else-if="activeTab === 'app_jobs' || activeTab === 'other_jobs'">
        <!-- TÌNH TRẠNG TẢI ĐƠN — kết quả tìm kiếm, hoặc nguồn riêng theo nhóm jobId (useAdminReportSources): lỗi tải, chưa tải đủ,
             thiếu index, đơn ngoài nhóm jobId. Không bao giờ chỉ hiện "0 đơn" khi truy vấn lỗi / chưa đối chiếu được. -->
        <div class="border-b border-[var(--admin-border)] px-6 py-3 space-y-2 font-sans not-italic normal-case text-[11px] font-bold" v-if="searchQuery.trim()">
          <div class="bg-blue-50 border border-blue-200 text-[var(--admin-primary)] rounded-xl px-4 py-2">
            🔎 Kết quả tìm “{{ searchQuery.trim() }}” — mọi trạng thái, tra trên hệ thống theo: {{ searchInfo.by.length ? searchInfo.by.join(', ') : 'SĐT đúng nguyên chuỗi' }}.
            <span class="text-[var(--admin-warning)]" v-if="searchInfo.limitHit">⚠️ Có kiểu tra chạm giới hạn {{ SEARCH_LIMIT }} đơn — có thể còn đơn khác.</span>
          </div>
          <div class="bg-red-50 border border-red-200 text-[var(--admin-danger)] rounded-xl px-4 py-2" v-if="searchInfo.error">❌ Lỗi tìm kiếm — kết quả có thể thiếu: {{ searchInfo.error }}</div>
        </div>
        <div class="border-b border-[var(--admin-border)] px-6 py-3 space-y-2 font-sans not-italic normal-case text-[11px] font-bold" v-else-if="activeTabSource">
          <div class="bg-red-50 border border-red-200 text-[var(--admin-danger)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-if="activeTabSource.errors.length">
            <span>❌ KHÔNG TẢI ĐƯỢC ĐƠN {{ activeReportTab === 'app' ? 'APP NGÂN HÀNG' : 'JOB KHÁC' }} — danh sách bên dưới có thể đang THIẾU đơn. Lỗi: {{ activeTabSource.errors.join(' · ') }}</span>
            <button class="bg-[var(--admin-danger)] hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" @click="reportSources.retry()">THỬ LẠI</button>
          </div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-2" v-if="activeTabSource.fromCache">⚠️ Mất kết nối tới server — danh sách đang là bản tạm chưa được xác nhận, có thể thiếu đơn mới.</div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-if="(activeTabSource.remaining ?? 0) > 0 || activeTabSource.canLoadMore">
            <span>⚠️ Mới tải {{ activeTabSource.loaded.toLocaleString('vi-VN') }} / {{ activeTabSource.total != null ? activeTabSource.total.toLocaleString('vi-VN') : '?' }} đơn {{ REPORT_STATUS_LABELS[statusFilter] }} của tab này — các đơn còn lại chưa hiện bên dưới.</span>
            <button class="bg-[var(--admin-warning)] hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" v-if="activeTabSource.canLoadMore" @click="activeReportTab && reportSources.loadMore(activeReportTab)">TẢI THÊM 500 ĐƠN</button>
          </div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-2" v-if="activeTabSource.fallback">
            ⚠️ Chưa có index sắp xếp theo ngày tạo — đang dùng truy vấn dự phòng: đơn được tải theo thứ tự mã đơn, không phải mới nhất trước (bấm TẢI THÊM tới khi hết cảnh báo để chắc chắn thấy đủ).
            <a class="underline text-[var(--admin-primary)] ml-1" v-for="url in activeTabSource.indexUrls" :key="url" :href="url" target="_blank" rel="noopener">Tạo index ↗</a>
          </div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-if="activeTabSource.countErrors.length">
            <span>⚠️ Không đếm được số đơn trên server — chưa xác nhận được đã tải đủ. Lỗi: {{ activeTabSource.countErrors.join(' · ') }}</span>
            <button class="bg-[var(--admin-warning)] hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" @click="reportSources.refreshCounts()">ĐẾM LẠI</button>
          </div>
          <div class="bg-blue-50 border border-blue-200 text-[var(--admin-primary)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-if="reportSourceState.sweep.state === 'running'">
            <span>🔎 Đang quét tìm đơn thiếu jobId / jobId lạ: {{ reportSourceState.sweep.scanned.toLocaleString('vi-VN') }} / {{ reportSourceState.sweep.toScan != null ? reportSourceState.sweep.toScan.toLocaleString('vi-VN') : '?' }} đơn…</span>
            <button class="bg-slate-200 hover:bg-slate-300 text-[var(--admin-text)] px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" @click="reportSources.stopSweep()">DỪNG</button>
          </div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-else-if="(reportSourceState.unknown ?? 0) > 0">
            <span>⚠️ Còn {{ reportSourceState.unknown?.toLocaleString('vi-VN') }} đơn {{ REPORT_STATUS_LABELS[statusFilter] }} thiếu jobId hoặc có jobId lạ chưa được tải (thường là đơn cũ trước 20/05/2026 hoặc đơn từ site khác) — trong đó có thể có đơn của tab này.{{ statusFilter === 'pending' ? ' Hệ thống tự quét (tối đa 1 lần / 5 phút) — có thể bấm QUÉT TÌM ngay.' : '' }}</span>
            <button class="bg-[var(--admin-warning)] hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" @click="reportSources.sweep()" :title="`Đọc lần lượt toàn bộ ${reportSourceState.statusTotal ?? ''} đơn ${REPORT_STATUS_LABELS[statusFilter]} để tìm các đơn này`">QUÉT TÌM ({{ reportSourceState.statusTotal?.toLocaleString('vi-VN') ?? '?' }} ĐƠN)</button>
          </div>
          <div class="bg-red-50 border border-red-200 text-[var(--admin-danger)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2" v-if="reportSourceState.sweep.state === 'error'">
            <span>❌ Quét tìm đơn thiếu jobId bị lỗi: {{ reportSourceState.sweep.error }}</span>
            <button class="bg-[var(--admin-danger)] hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase shrink-0" @click="reportSources.sweep()">QUÉT LẠI</button>
          </div>
          <div class="text-[var(--admin-muted)] px-1" v-if="reportSourceState.sweep.state === 'done' || reportSourceState.sweep.state === 'stopped'">
            {{ reportSourceState.sweep.state === 'stopped' ? 'Đã dừng quét sau' : 'Đã quét' }} {{ reportSourceState.sweep.scanned.toLocaleString('vi-VN') }} đơn: thấy {{ reportSourceState.sweep.found }} đơn ngoài nhóm jobId ({{ reportSourceState.sweep.foundApp }} đơn APP NGÂN HÀNG) — đã đưa vào danh sách.<template v-if="reportSourceState.extraJobIds.length"> jobId lạ: {{ reportSourceState.extraJobIds.join(', ') }}.</template>
          </div>
          <div class="text-[var(--admin-muted)] px-1" v-if="reportSourceState.undocStatic">{{ reportSourceState.undocStatic }} đơn thiếu jobId đang hiện dữ liệu lúc quét (không tự cập nhật) — F5 để tải lại.</div>
          <div class="text-[var(--admin-success)] px-1" v-if="activeTabSource.complete">✓ Đã tải đủ {{ activeTabSource.total?.toLocaleString('vi-VN') }} đơn {{ REPORT_STATUS_LABELS[statusFilter] }} của tab này (mọi site) — khớp số đếm trên server lúc {{ formatClock(reportSourceState.countsAt) }}.</div>
          <div class="text-[var(--admin-muted)] px-1" v-else-if="!activeTabSource.checked && !activeTabSource.errors.length">Đang đối chiếu số đơn với server…</div>
          <details class="text-[10px] text-[var(--admin-muted)] font-normal px-1">
            <summary class="cursor-pointer select-none font-bold">Chi tiết truy vấn</summary>
            <div v-for="s in reportSourceState.sources" :key="s.key">{{ reportSourceLabel(s.key) }}: đã tải {{ s.loaded }} / server {{ s.count ?? '?' }} (giới hạn {{ s.limit }}, {{ s.ordered ? 'mới nhất trước' : 'theo mã đơn' }}{{ s.fallback ? ', dự phòng thiếu index' : '' }}{{ s.undated ? ', gồm đơn thiếu ngày tạo' : '' }}){{ s.error ? ' — ' + s.error : '' }}</div>
            <div>Tổng đơn {{ REPORT_STATUS_LABELS[statusFilter] }} mọi job: {{ reportSourceState.statusTotal ?? '?' }} · ngoài nhóm jobId chưa tải: {{ reportSourceState.unknown ?? '?' }} · đơn thiếu jobId đã biết: {{ reportSourceState.undocCount }}</div>
          </details>
        </div>
        <Transition name="fade">
          <div class="bg-blue-50 border-b border-blue-200 p-4 flex justify-between items-center px-6" v-if="activeTab === 'other_jobs' && selectedOtherJobs.length">
            <span class="text-[var(--admin-primary)] text-sm tracking-widest">ĐÃ CHỌN: <span class="text-[var(--admin-text)] text-lg">{{ selectedOtherJobs.length }}</span> ĐƠN</span>
            <button class="bg-[var(--admin-primary)] hover:bg-blue-700 text-white px-6 py-3 rounded-xl text-xs font-black" @click="bulkApproveOtherJobsAndRemind">DUYỆT TẤT CẢ 🚀</button>
          </div>
        </Transition>
        <Transition name="fade">
          <div class="bg-red-50 border-b border-red-200 p-4 flex justify-between items-center px-6" v-if="activeTab === 'app_jobs' && selectedAppJobs.length">
            <span class="text-[var(--admin-danger)] text-sm tracking-widest">ĐÃ CHỌN: <span class="text-[var(--admin-text)] text-lg">{{ selectedAppJobs.length }}</span> ĐƠN</span>
            <button class="bg-[var(--admin-danger)] hover:bg-red-700 text-white px-6 py-3 rounded-xl text-xs font-black" @click="bulkRejectAppJobs">TỪ CHỐI TẤT CẢ ❌</button>
          </div>
        </Transition>
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-[var(--admin-card-soft)] text-[var(--admin-primary)] text-[10px] tracking-[2px] border-b border-[var(--admin-border)]">
              <th class="p-6 text-center w-12">
                <input class="w-5 h-5 cursor-pointer accent-blue-600 rounded" v-if="activeTab === 'other_jobs'" type="checkbox" :checked="isAllOtherJobsSelected" @change="toggleAllOtherJobs" />
                <input class="w-5 h-5 cursor-pointer accent-red-600 rounded" v-if="activeTab === 'app_jobs'" type="checkbox" :checked="isAllAppJobsSelected" @change="toggleAllAppJobs" />
              </th>
              <th class="p-6 min-w-[250px]">NGƯỜI NỘP</th>
              <th class="p-6 min-w-[150px]">CÔNG VIỆC</th>
              <th class="p-6 text-center min-w-[150px]">BẰNG CHỨNG</th>
              <th class="p-6 text-center min-w-[120px]">TRẠNG THÁI</th>
              <th class="p-6 text-right min-w-[200px]">HÀNH ĐỘNG</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--admin-border)]">
            <tr v-for="rp in (activeTab === 'app_jobs' ? filteredAppReports : filteredOtherReports)" :key="rp.id" :class="['hover:bg-slate-50 group', selectedOtherJobs.includes(rp.id) ? 'bg-blue-50' : '', selectedAppJobs.includes(rp.id) ? 'bg-red-50' : '']">
              <td class="p-6 text-center">
                <input class="w-5 h-5 cursor-pointer accent-blue-600 rounded" v-if="rp.status === 'pending' && activeTab === 'other_jobs' && !isCountRewardJob(rp.jobId)" type="checkbox" :value="rp.id" v-model="selectedOtherJobs" />
                <input class="w-5 h-5 cursor-pointer accent-red-600 rounded" v-if="rp.status === 'pending' && activeTab === 'app_jobs'" type="checkbox" :value="rp.id" v-model="selectedAppJobs" />
              </td>
              <td class="p-6">
                <div class="mb-2 pb-2 border-b border-[var(--admin-border)] flex justify-between items-start">
                  <div>
                    <span class="text-[9px] text-[var(--admin-success)] tracking-widest block mb-0.5">TÀI KHOẢN GỐC:</span>
                    <div class="text-[var(--admin-text)] text-sm font-black truncate max-w-[200px]">{{ usersMap[effUid(rp)]?.username || usersMap[effUid(rp)]?.fullName || 'CHƯA CẬP NHẬT' }}</div>
                    <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">Ví: <span class="text-[var(--admin-warning)] font-black">{{ usersMap[effUid(rp)]?.balance }} XU</span></div>
                    <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">Ngày sinh: <span class="text-[var(--admin-success)] font-bold">{{ usersMap[effUid(rp)]?.dateOfBirth || usersMap[effUid(rp)]?.dob || usersMap[effUid(rp)]?.ngaysinh || '—' }}</span></div>
                    <template v-if="BANK_ACCOUNT_JOB_IDS.includes(rp.jobId)">
                      <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">UID: <span class="text-[var(--admin-text)] font-bold break-all">{{ effUid(rp) }}</span></div>
                      <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">SĐT tài khoản web: <span class="text-[var(--admin-text)] font-bold">{{ usersMap[effUid(rp)]?.phone || usersMap[effUid(rp)]?.phoneRef || rp.userPhoneRef || '—' }}</span></div>
                    </template>
                    <div class="text-[9px] text-slate-400 font-sans not-italic" v-if="rp.repairedUserUid">UID gốc: {{ rp.uid?.slice(0, 8) }}… · Ví gắn: {{ rp.repairedUserUid?.slice(0, 8) }}…</div>
                  </div>
                  <div class="flex flex-col items-end gap-1">
                    <span class="bg-pink-100 text-pink-600 border border-pink-200 text-[8px] px-2 py-0.5 rounded" v-if="rp.site === 'freelance'">FREELANCE</span>
                    <span class="bg-violet-100 text-violet-600 border border-violet-200 text-[8px] px-2 py-0.5 rounded" v-else-if="rp.site === 'rapjob'">RAP JOB</span>
                    <span class="bg-blue-100 text-blue-600 border border-blue-200 text-[8px] px-2 py-0.5 rounded" v-else-if="rp.site === 'mmo'">MMO</span>
                    <span class="bg-slate-100 text-slate-600 border border-slate-200 text-[8px] px-2 py-0.5 rounded" v-else-if="rp.site">{{ String(rp.site).toUpperCase() }}</span>
                    <span class="bg-slate-100 text-slate-500 border border-slate-300 text-[8px] px-2 py-0.5 rounded" v-else>CHƯA GẮN SITE</span>
                    <button class="bg-amber-50 text-[var(--admin-warning)] hover:bg-[var(--admin-warning)] hover:text-white border border-amber-200 px-2 py-1 rounded-lg text-[8px]" @click="fixUserWallet(effUid(rp))">SỬA VÍ</button>
                    <button class="bg-emerald-50 text-[var(--admin-success)] hover:bg-[var(--admin-success)] hover:text-white border border-emerald-200 px-2 py-1 rounded-lg text-[8px]" @click="addXuToUser(effUid(rp))">💰 CỘNG XU</button>
                    <button v-if="activeTab === 'app_jobs'" class="bg-violet-50 text-violet-600 hover:bg-violet-600 hover:text-white border border-violet-200 px-2 py-1 rounded-lg text-[8px]" @click="recomputeUserVipCount(effUid(rp))" title="Tính lại vipCompletedCount từ lịch sử đơn VIP đã duyệt">SỬA VIP ({{ usersMap[effUid(rp)]?.vipCompletedCount ?? 0 }})</button>
                  </div>
                </div>
                <div v-if="BANK_ACCOUNT_JOB_IDS.includes(rp.jobId)" class="bg-amber-50 border border-amber-200 rounded-lg p-2">
                  <span class="text-[9px] text-[var(--admin-warning)] tracking-widest block mb-0.5">CHỦ TK NGÂN HÀNG NGƯỜI DÙNG NHẬP ({{ formatDate(rp.createdAt) }}):</span>
                  <div class="text-[var(--admin-text)] text-xs font-black truncate max-w-[200px]">{{ rp.bankAccountHolderName || rp.fullName || 'N/A' }}</div>
                  <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">SĐT đăng ký NH: {{ rp.bankRegisteredPhone || rp.phoneRef || '—' }}</div>
                  <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">
                    Năm sinh: <span class="text-[var(--admin-warning)] font-bold" v-if="rp.birthYear"><span v-if="rp.birthMonth">T{{ rp.birthMonth }}/</span>{{ rp.birthYear }}</span>
                    <span class="text-slate-400" v-else>—</span>
                  </div>
                  <div class="mt-1" v-if="!usersMap[effUid(rp)]">
                    <span class="inline-block bg-red-50 text-[var(--admin-danger)] border border-red-200 text-[9px] px-2 py-0.5 rounded-full font-sans not-italic normal-case font-bold">⚠️ Chưa có hồ sơ ví</span>
                    <button class="ml-1 bg-blue-50 text-[var(--admin-primary)] hover:bg-[var(--admin-primary)] hover:text-white border border-blue-200 px-2 py-0.5 rounded-lg text-[9px] font-sans not-italic normal-case font-bold" @click="openWalletLinkModal(rp)">Gắn hồ sơ ví</button>
                  </div>
                </div>
                <div v-else>
                  <span class="text-[9px] text-[var(--admin-primary)] tracking-widest block mb-0.5">ĐƠN NỘP ({{ formatDate(rp.createdAt) }}):</span>
                  <div class="text-[var(--admin-text)] text-xs font-black truncate max-w-[200px]">{{ rp.fullName || 'N/A' }}</div>
                  <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">SĐT: {{ rp.phoneRef || '—' }}</div>
                  <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">
                    Năm sinh: <span class="text-[var(--admin-warning)] font-bold" v-if="rp.birthYear"><span v-if="rp.birthMonth">T{{ rp.birthMonth }}/</span>{{ rp.birthYear }}</span>
                    <span class="text-slate-400" v-else>Đơn cũ</span>
                  </div>
                  <div class="mt-1" v-if="!usersMap[effUid(rp)]">
                    <span class="inline-block bg-red-50 text-[var(--admin-danger)] border border-red-200 text-[9px] px-2 py-0.5 rounded-full font-sans not-italic normal-case font-bold">⚠️ Chưa có hồ sơ ví</span>
                    <button class="ml-1 bg-blue-50 text-[var(--admin-primary)] hover:bg-[var(--admin-primary)] hover:text-white border border-blue-200 px-2 py-0.5 rounded-lg text-[9px] font-sans not-italic normal-case font-bold" @click="openWalletLinkModal(rp)">Gắn hồ sơ ví</button>
                  </div>
                </div>
              </td>
              <td class="p-6">
                <div class="text-[var(--admin-text)] text-[11px] leading-tight mb-1">{{ rp.jobName }}</div>
                <template v-if="rp.jobId === ABBANK_REFERRAL_JOB_ID || rp.jobId === MOMO_REFERRAL_JOB_ID || rp.jobId === LPBANK_PLUS_REFERRAL_JOB_ID || rp.jobId === SHOPEE_PAY_REFERRAL_JOB_ID || rp.jobId === TPBANK_REFERRAL_JOB_ID || rp.jobId === TPBANK_NEW_REFERRAL_JOB_ID">
                  <div class="bg-amber-50 border border-amber-200 rounded-lg p-2 mt-1 mb-1.5 space-y-0.5 font-sans not-italic normal-case max-w-[220px]">
                    <div class="text-[10px] text-[var(--admin-warning)]">Bạn bè: <span class="text-[var(--admin-text)] font-bold">{{ rp.friendName || '—' }}</span></div>
                    <div class="text-[10px] text-[var(--admin-warning)]">SĐT bạn bè: <span class="text-[var(--admin-text)] font-bold">{{ rp.friendPhone || '—' }}</span></div>
                    <div class="text-[10px] text-[var(--admin-warning)]" v-if="rp.friendBirthYear">Năm sinh bạn bè: <span class="text-[var(--admin-text)] font-bold"><span v-if="rp.friendBirthMonth">T{{ rp.friendBirthMonth }}/</span>{{ rp.friendBirthYear }}</span></div>
                    <div class="text-[10px] text-[var(--admin-warning)]">Mã đơn: <span class="text-[var(--admin-text)] font-bold break-all">{{ rp.referralOrderCode || '—' }}</span></div>
                  </div>
                  <div class="text-[var(--admin-success)] text-sm font-black" v-if="rp.status === 'pending'">
                    Dự kiến: {{ (rp.reward || 85000).toLocaleString() }} XU
                  </div>
                  <div class="text-[var(--admin-success)] text-sm font-black" v-else>
                    +{{ (rp.actualReward || rp.reward || 0).toLocaleString() }} XU
                    <span class="text-[var(--admin-muted)] text-[10px]" v-if="rp.referralSuccessNumber">(Lần #{{ rp.referralSuccessNumber }})</span>
                  </div>
                </template>
                <!-- Job thưởng theo số lượng (BÌNH LUẬN DẠO: số bình luận, SEEDING: số lượt trả lời) — Admin nhập số hợp lệ khi duyệt lẻ
                     (không chọn duyệt hàng loạt được) -->
                <template v-else-if="isCountRewardJob(rp.jobId)">
                  <div class="bg-amber-50 border border-amber-200 rounded-lg p-2 mt-1 mb-1.5 space-y-0.5 font-sans not-italic normal-case max-w-[220px]">
                    <div class="text-[10px] text-[var(--admin-warning)]">Khai báo: <span class="text-[var(--admin-text)] font-bold">{{ rp.commentCount ?? '—' }} {{ countUnit(rp.jobId) }}</span></div>
                    <div class="text-[10px] text-[var(--admin-warning)]" v-if="rp.verifiedCommentCount != null">Hợp lệ: <span class="text-[var(--admin-text)] font-bold">{{ rp.verifiedCommentCount }}/{{ rp.commentCount ?? '?' }} × {{ (Number(rp.rewardPerComment) || 0).toLocaleString() }} xu</span></div>
                    <div class="text-[10px] text-[var(--admin-warning)]" v-else>Mức: <span class="text-[var(--admin-text)] font-bold">{{ getTrustedReward(rp.jobId).toLocaleString() }} xu / {{ countUnit(rp.jobId) }} hợp lệ</span></div>
                  </div>
                  <template v-if="rp.status === 'pending'">
                    <div class="text-[var(--admin-success)] text-sm font-black">Tối đa: {{ ((Number(rp.commentCount) || 0) * getTrustedReward(rp.jobId)).toLocaleString() }} XU</div>
                    <div class="text-[var(--admin-muted)] text-[9px] font-sans not-italic normal-case">Duyệt lẻ: bấm 💰 Cộng xu rồi nhập số {{ countUnit(rp.jobId) }} hợp lệ</div>
                  </template>
                  <div class="text-[var(--admin-success)] text-sm font-black" v-else-if="rp.status === 'approved' || rp.status === 'collected'">+{{ (Number(rp.actualReward ?? rp.reward) || 0).toLocaleString() }} XU</div>
                </template>
                <template v-else>
                  <!-- Đơn đang chờ duyệt: hiện số xu ĐÚNG cấu hình job HIỆN TẠI (getTrustedReward), không dùng
                       rp.reward (snapshot lúc user gửi đơn) — tránh hiện số cũ khi Admin vừa tăng/giảm thưởng job
                       sau khi đơn đã được gửi. Đơn đã xử lý thì vẫn hiện đúng số ĐÃ CỘNG THẬT (actualReward/reward),
                       không suy diễn lại theo cấu hình mới để giữ đúng lịch sử đã trả. -->
                  <div class="text-[var(--admin-success)] text-sm font-black" v-if="rp.status === 'pending'">
                    Dự kiến: {{ getTrustedReward(rp.jobId).toLocaleString() }} XU
                  </div>
                  <div class="text-[var(--admin-success)] text-sm font-black" v-else>+{{ (rp.actualReward || Number(String(rp.reward).replace(/\D/g, '')) || 0).toLocaleString() }} XU</div>
                </template>
              </td>
              <td class="p-6">
                <div class="flex flex-col items-center gap-2">
                  <div class="flex justify-center gap-2 flex-wrap">
                    <a class="bg-[var(--admin-primary)] text-[8px] text-white p-2 rounded" v-if="rp.taskLink" :href="rp.taskLink" target="_blank">LINK BÀI</a>
                    <div class="cursor-pointer" v-for="(img, idx) in getReportImages(rp)" :key="idx" @click="openImage(img.url)">
                      <div class="w-12 h-12 rounded-lg border border-[var(--admin-border)] overflow-hidden hover:scale-110 hover:border-[var(--admin-primary)] transition-all">
                        <img class="w-full h-full object-cover" :src="img.url" />
                      </div>
                    </div>
                    <!-- Job NGHE NHẠC – CHỌN BÀI HAY HƠN: không có ảnh, bằng chứng là lựa chọn A/B user gửi kèm đơn -->
                    <div v-if="rp.musicChoice" class="bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5 text-center font-sans not-italic normal-case">
                      <div class="text-[var(--admin-primary)] text-[11px] font-black">🎧 CHỌN ĐOẠN {{ rp.musicChoice }}</div>
                      <div class="text-[var(--admin-muted)] text-[9px]" v-if="rp.musicListenSeconds">Đã nghe A {{ rp.musicListenSeconds.A ?? 0 }}s · B {{ rp.musicListenSeconds.B ?? 0 }}s (đo trên trình duyệt)</div>
                    </div>
                    <!-- Job ĐỌC TRUYỆN – CHỌN CÁCH XỬ LÝ: không có ảnh, bằng chứng là truyện đã đọc + phương án A/B/C user chọn -->
                    <div v-if="rp.storyChoice" class="bg-violet-50 border border-violet-200 rounded-lg px-3 py-1.5 text-center font-sans not-italic normal-case max-w-[220px]">
                      <div class="text-violet-600 text-[11px] font-black">📖 PHƯƠNG ÁN {{ rp.storyChoice }}<template v-if="rp.storyChoiceLabel">: {{ rp.storyChoiceLabel }}</template></div>
                      <div class="text-[var(--admin-muted)] text-[9px]" v-if="rp.storyTitle || rp.storyId">Truyện: {{ rp.storyTitle || rp.storyId }}</div>
                    </div>
                    <div class="text-slate-400 text-[9px]" v-if="!getReportImages(rp).length && !rp.taskLink && !rp.musicChoice && !rp.storyChoice">KHÔNG CÓ ẢNH</div>
                  </div>
                  <!-- Job THIẾT KẾ POSTER / BANNER: chủ đề nghệ sĩ user đã chọn — đối chiếu với ảnh thiết kế ở trên -->
                  <div v-if="rp.posterArtistName || rp.posterArtist" class="bg-rose-50 border border-rose-200 text-rose-600 rounded-lg px-3 py-1 text-[10px] font-black text-center font-sans not-italic normal-case">
                    🎨 Chủ đề: {{ rp.posterArtistName || rp.posterArtist }}
                  </div>
                  <!-- Job BÌNH LUẬN DẠO / ĐĂNG BÀI THREADS – SEEDING: nick Threads (mở trang để kiểm tra bình luận / bài đăng) -->
                  <a v-if="isCountRewardJob(rp.jobId) && rp.threadsNick" :href="threadsProfileUrl(rp.threadsNick)" target="_blank" rel="noopener" class="bg-slate-800 hover:bg-slate-900 text-white rounded-lg px-3 py-1 text-[10px] font-black text-center font-sans not-italic normal-case break-all">💬 @{{ rp.threadsNick }} ↗</a>
                  <!-- Nút mở bài viết (chỉ link đúng dạng bài Threads): SEEDING = bài của user, BÌNH LUẬN DẠO = bài user đã bình luận.
                       Cảnh báo bài đã gửi ở đơn khác: chỉ SEEDING (tab DUYỆT THREADS – SEEDING đối chiếu đủ cả 2 job) -->
                  <a v-if="isCountRewardJob(rp.jobId) && seedingPostUrl(rp)" :href="seedingPostUrl(rp)" target="_blank" rel="noopener" class="bg-slate-800 hover:bg-slate-900 text-white rounded-lg px-3 py-1 text-[10px] font-black text-center font-sans not-italic normal-case">🧵 MỞ BÀI THREADS ↗</a>
                  <span v-if="rp.jobId === THREADS_SEEDING_JOB_ID && countSamePostReports(rp)" class="inline-flex bg-amber-50 border border-amber-300 text-[var(--admin-warning)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ BÀI ĐÃ GỬI Ở {{ countSamePostReports(rp) }} ĐƠN KHÁC</span>
                  <!-- Cả 2 job thưởng theo số lượng: cảnh báo ảnh trùng đơn khác -->
                  <span v-if="isCountRewardJob(rp.jobId) && countDuplicateProofReports(rp)" class="inline-flex bg-red-100 border border-red-300 text-[var(--admin-danger)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ ẢNH TRÙNG {{ countDuplicateProofReports(rp) }} ĐƠN KHÁC</span>
                  <!-- EXIF BADGE -->
                  <template v-if="rp.exif && Array.isArray(rp.exif) && rp.exif.length">
                    <div class="w-full space-y-1">
                      <template v-if="rp.exif.some((e: any) => e.suspicious)">
                        <span class="inline-flex items-center gap-1 bg-red-100 border border-red-300 text-[var(--admin-danger)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ CẢNH BÁO GIAN LẬN · {{ rp.exif.filter((e: any) => e.suspicious).length }}/{{ rp.exif.length }} ẢNH · {{ rp.exif.find((e: any) => e.suspicious)?.software }}</span>
                      </template>
                      <template v-else-if="rp.exif.some((e: any) => !e.hasExif)">
                        <span class="inline-flex items-center gap-1 bg-amber-50 border border-amber-200 text-[var(--admin-warning)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ KHÔNG CÓ EXIF · {{ rp.exif.filter((e: any) => !e.hasExif).length }}/{{ rp.exif.length }} ẢNH</span>
                      </template>
                      <template v-else>
                        <span class="inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 text-[var(--admin-success)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">✓ {{ rp.exif[0]?.device || 'Thiết bị thật' }}<template v-if="rp.exif[0]?.dateTaken"> · {{ fmtDate(rp.exif[0].dateTaken) }}</template></span>
                      </template>
                      <span v-if="hasOldPhoto(rp.exif, rp.createdAt)" class="inline-flex items-center gap-1 bg-orange-100 border border-orange-300 text-orange-600 text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ ẢNH CŨ · {{ fmtDate(rp.exif.find((e: any) => isOldPhoto(e?.dateTaken, rp.createdAt))?.dateTaken) }}</span>
                    </div>
                  </template>
                  <template v-else-if="rp.exif && !Array.isArray(rp.exif)">
                    <div class="w-full space-y-1">
                      <span v-if="rp.exif.suspicious" class="inline-flex bg-red-100 border border-red-300 text-[var(--admin-danger)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ CẢNH BÁO GIAN LẬN · {{ rp.exif.software }}</span>
                      <span v-else-if="!rp.exif.hasExif" class="inline-flex bg-amber-50 border border-amber-200 text-[var(--admin-warning)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ KHÔNG CÓ EXIF</span>
                      <span v-else class="inline-flex bg-emerald-50 border border-emerald-200 text-[var(--admin-success)] text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">✓ {{ rp.exif.device || 'Thiết bị thật' }}<template v-if="rp.exif.dateTaken"> · {{ fmtDate(rp.exif.dateTaken) }}</template></span>
                      <span v-if="isOldPhoto(rp.exif.dateTaken, rp.createdAt)" class="inline-flex bg-orange-100 border border-orange-300 text-orange-600 text-[8px] font-black px-2 py-1 rounded-full w-full justify-center">⚠️ ẢNH CŨ · {{ fmtDate(rp.exif.dateTaken) }}</span>
                    </div>
                  </template>
                </div>
              </td>
              <td class="p-6 text-center text-[10px]">
                <span class="bg-amber-50 text-[var(--admin-warning)] px-3 py-1 rounded-full border border-amber-200" v-if="rp.status === 'pending'">ĐANG CHỜ</span>
                <span class="bg-emerald-50 text-[var(--admin-success)] px-3 py-1 rounded-full border border-emerald-200" v-else-if="rp.status === 'approved' || rp.status === 'collected'">ĐÃ DUYỆT</span>
                <span class="bg-red-50 text-[var(--admin-danger)] px-3 py-1 rounded-full border border-red-200" v-else>BỊ HỦY</span>
                <div :class="['text-[8px] mt-2 normal-case leading-tight', rp.status === 'rejected' ? 'text-[var(--admin-danger)] italic' : 'text-[var(--admin-primary)] font-bold']" v-if="rp.note">LỜI NHẮN: {{ rp.note }}</div>
              </td>
              <td class="p-6 text-right">
                <div class="flex flex-col md:flex-row justify-end gap-2">
                  <template v-if="rp.status === 'pending'">
                    <button class="bg-[var(--admin-success)] hover:bg-emerald-700 text-white text-[9px] px-4 py-2 rounded-lg" @click="approveReport(rp)">💰 Cộng xu</button>
                    <button class="bg-[var(--admin-primary)] hover:bg-blue-700 text-white text-[9px] px-4 py-2 rounded-lg" @click="openMessagePopup(rp.id)">NHẮN</button>
                    <button class="bg-[var(--admin-danger)] hover:bg-red-700 text-white text-[9px] px-4 py-2 rounded-lg" @click="openRejectPopup(rp.id)">HỦY</button>
                  </template>
                  <button v-else class="bg-slate-100 text-slate-400 text-[9px] px-4 py-2 rounded-lg cursor-not-allowed" disabled>Đã xử lý</button>
                  <button class="bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-[var(--admin-text)] text-[9px] px-4 py-2 rounded-lg" @click="deleteReport(rp.id)">XÓA</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <div :class="['p-20 text-center text-xs', activeTabSource?.errors.length && !searchQuery.trim() ? 'text-[var(--admin-danger)]' : 'text-slate-400']" v-if="(activeTab === 'app_jobs' && !filteredAppReports.length) || (activeTab === 'other_jobs' && !filteredOtherReports.length)">{{ reportEmptyText }}</div>
      </div>

      <!-- RÚT TIỀN -->
      <div class="overflow-x-auto" v-else-if="activeTab === 'withdrawals'">
        <div class="border-b border-[var(--admin-border)] px-6 py-3 space-y-2 font-sans not-italic normal-case text-[11px] font-bold" v-if="searchQuery.trim() ? !!searchInfo.error : (withdrawalsError || withdrawalsLimitHit)">
          <div class="bg-red-50 border border-red-200 text-[var(--admin-danger)] rounded-xl px-4 py-2" v-if="searchQuery.trim()">❌ Lỗi tìm kiếm — kết quả có thể thiếu: {{ searchInfo.error }}</div>
          <div class="bg-red-50 border border-red-200 text-[var(--admin-danger)] rounded-xl px-4 py-2" v-else-if="withdrawalsError">❌ Không tải được yêu cầu rút tiền — danh sách có thể đang THIẾU. Lỗi: {{ withdrawalsError }}</div>
          <div class="bg-amber-50 border border-amber-200 text-[var(--admin-warning)] rounded-xl px-4 py-2" v-else>⚠️ Đang hiện tối đa {{ withdrawalsLimit }} yêu cầu{{ statusFilter === 'all' ? ' mới nhất' : ' (theo thứ tự mã, không theo thời gian)' }} — có thể còn yêu cầu khác. Tìm theo username / SĐT / UID để tra user cụ thể.</div>
        </div>
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-[var(--admin-card-soft)] text-[var(--admin-success)] text-[10px] tracking-[2px] border-b border-[var(--admin-border)]">
              <th class="p-6 min-w-[200px]">NGƯỜI RÚT</th>
              <th class="p-6 min-w-[250px]">THÔNG TIN NGÂN HÀNG</th>
              <th class="p-6 text-center min-w-[110px]">QR NGÂN HÀNG</th>
              <th class="p-6 text-center min-w-[150px]">SỐ TIỀN</th>
              <th class="p-6 text-center min-w-[120px]">TRẠNG THÁI</th>
              <th class="p-6 text-right min-w-[200px]">HÀNH ĐỘNG</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--admin-border)]">
            <tr class="hover:bg-slate-50 group" v-for="wd in filteredWithdrawals" :key="wd.id">
              <td class="p-6">
                <div class="flex items-center gap-2 mb-1">
                  <span class="bg-pink-100 text-pink-600 border border-pink-200 text-[8px] px-2 py-0.5 rounded" v-if="wd.site === 'freelance'">FREELANCE</span>
                  <span class="bg-violet-100 text-violet-600 border border-violet-200 text-[8px] px-2 py-0.5 rounded" v-else-if="wd.site === 'rapjob'">RAP JOB</span>
                  <span class="bg-blue-100 text-blue-600 border border-blue-200 text-[8px] px-2 py-0.5 rounded" v-else-if="wd.site === 'mmo'">MMO</span>
                  <span class="bg-slate-100 text-slate-600 border border-slate-200 text-[8px] px-2 py-0.5 rounded" v-else-if="wd.site">{{ String(wd.site).toUpperCase() }}</span>
                  <span class="bg-slate-100 text-slate-500 border border-slate-300 text-[8px] px-2 py-0.5 rounded" v-else>CHƯA GẮN SITE</span>
                </div>
                <div class="text-[var(--admin-text)] text-sm font-black">{{ usersMap[wd.uid]?.username || 'CHƯA CẬP NHẬT' }}</div>
                <div class="text-[var(--admin-muted)] text-[9px] font-sans not-italic">UID: {{ wd.uid?.slice(0, 8) }}…</div>
                <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">Ví hiện tại: <span class="text-[var(--admin-warning)] font-bold">{{ usersMap[wd.uid]?.balance ?? '—' }} XU</span></div>
                <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">Ngày sinh: <span class="text-[var(--admin-success)] font-bold">{{ usersMap[wd.uid]?.dateOfBirth || usersMap[wd.uid]?.dob || '—' }}</span></div>
                <div class="text-[var(--admin-muted)] text-[10px] font-sans not-italic">{{ formatDate(wd.createdAt) }}</div>
              </td>
              <td class="p-6">
                <div class="text-[var(--admin-text)] text-[11px] font-sans not-italic leading-relaxed max-w-[250px] bg-[var(--admin-card-soft)] p-3 rounded-xl border border-[var(--admin-border)]">{{ wd.bankInfo }}</div>
              </td>
              <td class="p-6 text-center">
                <div v-if="wd.qrImage?.url" @click="openImage(wd.qrImage.url)" class="w-16 h-16 mx-auto rounded-lg overflow-hidden border border-[var(--admin-border)] bg-white cursor-zoom-in hover:border-[var(--admin-success)] hover:scale-105 transition-all">
                  <img :src="wd.qrImage.url" class="w-full h-full object-contain" />
                </div>
                <div v-else class="text-slate-400 text-[9px] normal-case font-sans not-italic">Chưa có QR</div>
              </td>
              <td class="p-6 text-center">
                <div class="text-[var(--admin-success)] text-lg font-black">{{ getVndAmount(wd).toLocaleString('vi-VN') }} VNĐ</div>
                <div class="text-[var(--admin-warning)] text-[9px] mt-1 font-sans tracking-widest">({{ getXuAmount(wd).toLocaleString('vi-VN') }} XU)</div>
              </td>
              <td class="p-6 text-center text-[10px]">
                <span class="bg-amber-50 text-[var(--admin-warning)] px-3 py-1 rounded-full border border-amber-200" v-if="wd.status === 'pending'">ĐANG CHỜ</span>
                <span class="bg-emerald-50 text-[var(--admin-success)] px-3 py-1 rounded-full border border-emerald-200" v-else-if="wd.status === 'approved'">ĐÃ CHUYỂN</span>
                <span class="bg-red-50 text-[var(--admin-danger)] px-3 py-1 rounded-full border border-red-200" v-else>HỦY & HOÀN</span>
              </td>
              <td class="p-6 text-right">
                <div class="flex flex-col md:flex-row justify-end gap-2">
                  <template v-if="wd.status === 'pending'">
                    <button class="bg-[var(--admin-success)] hover:bg-emerald-700 text-white text-[9px] px-4 py-2 rounded-lg" @click="approveWithdrawal(wd)">ĐÃ CHUYỂN</button>
                    <button class="bg-[var(--admin-danger)] hover:bg-red-700 text-white text-[9px] px-4 py-2 rounded-lg" @click="rejectWithdrawal(wd)">TỪ CHỐI & HOÀN XU</button>
                  </template>
                  <button class="bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-[var(--admin-text)] text-[9px] px-4 py-2 rounded-lg" @click="deleteWithdrawal(wd.id)">XÓA</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <div :class="['p-20 text-center text-xs', withdrawalsError && !searchQuery.trim() ? 'text-[var(--admin-danger)]' : 'text-slate-400']" v-if="!filteredWithdrawals.length">{{ withdrawalsError && !searchQuery.trim() ? 'KHÔNG TẢI ĐƯỢC DỮ LIỆU — XEM LỖI PHÍA TRÊN.' : 'KHÔNG CÓ DỮ LIỆU.' }}</div>
      </div>

      <!-- THREAD HẰNG NGÀY — collection riêng daily_thread_reports, tách biệt hoàn toàn khỏi reports -->
      <div v-else-if="activeTab === 'daily_threads'">
        <DailyThreadsGuideConfigTab />
        <DailyThreadReportsTab :users-map="usersMap" :search-query="searchQuery" @count-change="dailyThreadReportsCount = $event" />
      </div>

      <StorageCleanupTab v-else-if="activeTab === 'storage_clean'" />

      <PostThreadsJobConfigTab v-else-if="activeTab === 'post_threads_config'" />

      <!-- VIP JOBS TAB -->
      <div v-else-if="activeTab === 'vip_jobs'" class="p-6">
        <div class="flex items-center justify-between mb-6 flex-wrap gap-3">
          <h2 class="text-lg text-[var(--admin-warning)] tracking-widest">💎 QUẢN LÝ VIP JOBS REALTIME</h2>
          <div class="flex items-center gap-2 flex-wrap">
            <button @click="seedVipJobs" :disabled="isSeedingVipJobs" class="bg-[var(--admin-success)] hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-[10px] px-4 py-2 rounded-xl font-black transition-all">
              {{ isSeedingVipJobs ? '⏳ ĐANG SEED...' : '🌱 SEED JOB VIP CÒN THIẾU' }}
            </button>
            <input v-model="newVipJobId" class="bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-xl border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic placeholder:text-slate-400 w-40" placeholder="Job ID (vd: msb-bank)" @keyup.enter="addNewVipJob" />
            <button class="bg-[var(--admin-warning)] hover:bg-amber-700 text-white text-[10px] px-4 py-2 rounded-xl font-black" @click="addNewVipJob">+ THÊM JOB</button>
          </div>
        </div>
        <div class="flex items-center justify-center py-10" v-if="isVipJobsLoading">
          <div class="w-8 h-8 border-4 border-[var(--admin-warning)] border-t-transparent rounded-full animate-spin"></div>
        </div>
        <div class="space-y-4" v-else-if="vipJobs.length">
          <div v-for="job in vipJobs" :key="job.id" class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5 space-y-4">
            <!-- Header -->
            <div class="flex items-center justify-between flex-wrap gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[var(--admin-warning)] text-xs font-black tracking-widest uppercase">ID: {{ job.id }}</span>
                <span v-if="LEGACY_VIP_JOB_IDS.includes(job.id)" class="bg-red-100 text-[var(--admin-danger)] border border-red-200 px-2 py-0.5 rounded text-[8px] normal-case font-sans">
                  ⚠️ ID CŨ — Sửa job "referral_abbank" mới cập nhật ra ngoài user
                </span>
              </div>
              <div class="flex gap-2 flex-wrap">
                <button @click="setVipJobStatus(job.id, 'open')" :class="['text-[9px] px-3 py-1.5 rounded-lg font-black transition-all', (editingVipJob[job.id]?.status || job.status) === 'open' ? 'bg-emerald-500 text-white' : 'bg-white text-slate-400 border border-[var(--admin-border)] hover:bg-emerald-50']">OPEN</button>
                <button @click="setVipJobStatus(job.id, 'paused')" :class="['text-[9px] px-3 py-1.5 rounded-lg font-black transition-all', (editingVipJob[job.id]?.status || job.status) === 'paused' ? 'bg-amber-500 text-white' : 'bg-white text-slate-400 border border-[var(--admin-border)] hover:bg-amber-50']">PAUSED</button>
                <button @click="setVipJobStatus(job.id, 'hidden')" :class="['text-[9px] px-3 py-1.5 rounded-lg font-black transition-all', (editingVipJob[job.id]?.status || job.status) === 'hidden' ? 'bg-slate-500 text-white' : 'bg-white text-slate-400 border border-[var(--admin-border)] hover:bg-slate-100']">HIDDEN</button>
                <button @click="setVipJobStatus(job.id, 'soldout')" :class="['text-[9px] px-3 py-1.5 rounded-lg font-black transition-all', (editingVipJob[job.id]?.status || job.status) === 'soldout' ? 'bg-red-500 text-white' : 'bg-white text-slate-400 border border-[var(--admin-border)] hover:bg-red-50']">SOLDOUT</button>
              </div>
            </div>
            <!-- Fields -->
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" v-if="editingVipJob[job.id]">
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">TITLE</label>
                <input v-model="editingVipJob[job.id].title" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">SUBTITLE (mô tả ngắn)</label>
                <input v-model="editingVipJob[job.id].subtitle" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" placeholder="Vd: Mời bạn bè đăng ký nhận 85.000 xu/lượt" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">REWARD (vd: 85.000 xu)</label>
                <input v-model="editingVipJob[job.id].reward" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">REWARD TEXT (hiển thị, vd: 85.000 xu / lượt)</label>
                <input v-model="editingVipJob[job.id].rewardText" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" placeholder="Để trống = tự dùng REWARD" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">BADGE (vd: HOT 🔥)</label>
                <input v-model="editingVipJob[job.id].badge" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">COLOR (vd: text-orange-400)</label>
                <input v-model="editingVipJob[job.id].color" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">ORDER (số thứ tự)</label>
                <input v-model.number="editingVipJob[job.id].order" type="number" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">WARNING (cảnh báo tuổi)</label>
                <input v-model="editingVipJob[job.id].warning" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" placeholder="Vd: Yêu cầu đủ 18 tuổi" />
              </div>
              <div>
                <label class="text-[9px] text-[var(--admin-muted)] tracking-widest block mb-1">YÊU CẦU TUỔI (số, vd: 18)</label>
                <input v-model.number="editingVipJob[job.id].ageRequirement" type="number" min="0" max="99" class="w-full bg-white text-[var(--admin-text)] text-xs py-2 px-3 rounded-lg border border-[var(--admin-border)] outline-none focus:border-[var(--admin-warning)] font-sans normal-case not-italic" placeholder="Không điền = không hiện badge" />
              </div>
            </div>
            <!-- Actions -->
            <div class="flex justify-end gap-3">
              <button @click="deleteVipJob(job.id)" class="bg-red-50 hover:bg-[var(--admin-danger)] text-[var(--admin-danger)] hover:text-white text-[10px] px-4 py-2 rounded-lg border border-red-200 transition-all">XÓA JOB</button>
              <button @click="saveVipJob(job.id)" class="bg-[var(--admin-warning)] hover:bg-amber-700 text-white text-[10px] px-6 py-2 rounded-lg font-black transition-all">LƯU THAY ĐỔI</button>
            </div>
          </div>
        </div>
        <div class="py-20 text-center text-slate-400 text-xs tracking-widest" v-else>
          CHƯA CÓ VIP JOB NÀO.<br/>
          <span class="text-slate-400 text-[10px] normal-case font-sans not-italic mt-2 block">Nhập Job ID và bấm "+ THÊM JOB" để tạo.</span>
        </div>
      </div>

      <!-- CẤU HÌNH WEB TAB -->
      <div v-else-if="activeTab === 'app_config'" class="p-6 max-w-2xl mx-auto">
        <h2 class="text-lg text-[var(--admin-text)] tracking-widest mb-8">⚙️ CẤU HÌNH WEB REALTIME</h2>
        <div class="space-y-6">
          <!-- App Version -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">APP VERSION (trigger reload cho user)</label>
            <div class="flex items-center gap-4">
              <div class="text-5xl text-[var(--admin-text)] font-black">{{ appConfig.appVersion }}</div>
              <button @click="bumpAppVersion" class="bg-[var(--admin-primary)] hover:bg-blue-700 text-white text-xs px-5 py-2.5 rounded-xl font-black tracking-widest transition-all active:scale-95">
                +1 TĂNG VERSION
              </button>
            </div>
            <p class="text-slate-400 text-[10px] font-sans normal-case not-italic mt-3">Tắt: user thấy popup tự bấm tải lại. Bật: trang tự reload sau 3 giây.</p>
          </div>

          <!-- Force Refresh -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">FORCE REFRESH KHI VERSION TĂNG</label>
            <div class="flex items-center gap-4">
              <button
                @click="appConfig.forceRefreshEnabled = !appConfig.forceRefreshEnabled"
                :class="['w-14 h-7 rounded-full transition-all relative', appConfig.forceRefreshEnabled ? 'bg-emerald-500' : 'bg-slate-300']"
              >
                <div :class="['absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-all', appConfig.forceRefreshEnabled ? 'left-7' : 'left-0.5']"></div>
              </button>
              <span :class="['text-sm font-black', appConfig.forceRefreshEnabled ? 'text-[var(--admin-success)]' : 'text-[var(--admin-muted)]']">
                {{ appConfig.forceRefreshEnabled ? 'BẬT — tự reload sau 3 giây' : 'TẮT — hiện popup cho user tự bấm tải lại' }}
              </span>
            </div>
          </div>

          <!-- Refresh Message -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">NỘI DUNG THÔNG BÁO KHI RELOAD</label>
            <textarea
              v-model="appConfig.refreshMessage"
              class="w-full bg-white text-[var(--admin-text)] text-sm py-3 px-4 rounded-xl border border-[var(--admin-border)] outline-none focus:border-[var(--admin-primary)] font-sans normal-case not-italic resize-none"
              rows="3"
              placeholder="Vd: Hệ thống vừa cập nhật phiên bản mới. Trang sẽ tải lại để áp dụng thay đổi."
            ></textarea>
          </div>

          <!-- Save Button -->
          <button
            @click="saveAppConfig"
            :disabled="isSavingConfig"
            class="w-full bg-[var(--admin-primary)] hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-black italic uppercase tracking-widest py-4 rounded-2xl transition-all active:scale-95 shadow-md flex items-center justify-center gap-2"
          >
            <div class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" v-if="isSavingConfig"></div>
            <span>{{ isSavingConfig ? 'ĐANG LƯU...' : '💾 LƯU CẤU HÌNH' }}</span>
          </button>
        </div>
      </div>

      <!-- SUPPORT CONFIG TAB -->
      <div v-else-if="activeTab === 'support_config'" class="p-6 max-w-2xl mx-auto">
        <h2 class="text-lg text-[var(--admin-text)] tracking-widest mb-8">💬 HỖ TRỢ / THÔNG BÁO REALTIME</h2>
        <div class="space-y-6">

          <!-- Bật/tắt thông báo hỗ trợ -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">BẬT / TẮT THÔNG BÁO HỖ TRỢ</label>
            <div class="flex items-center gap-4">
              <button
                @click="supportConfigAdmin.enabled = !supportConfigAdmin.enabled"
                :class="['w-14 h-7 rounded-full transition-all relative', supportConfigAdmin.enabled ? 'bg-emerald-500' : 'bg-slate-300']"
              >
                <div :class="['absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-all', supportConfigAdmin.enabled ? 'left-7' : 'left-0.5']"></div>
              </button>
              <span :class="['text-sm font-black', supportConfigAdmin.enabled ? 'text-[var(--admin-success)]' : 'text-[var(--admin-muted)]']">
                {{ supportConfigAdmin.enabled ? 'BẬT — user thấy nút Hỗ trợ hoạt động' : 'TẮT — ẩn thông báo' }}
              </span>
            </div>
          </div>

          <!-- Auto popup -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">TỰ BẬT POPUP CHO USER</label>
            <div class="flex items-center gap-4">
              <button
                @click="supportConfigAdmin.autoPopupEnabled = !supportConfigAdmin.autoPopupEnabled"
                :class="['w-14 h-7 rounded-full transition-all relative', supportConfigAdmin.autoPopupEnabled ? 'bg-rose-500' : 'bg-slate-300']"
              >
                <div :class="['absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-all', supportConfigAdmin.autoPopupEnabled ? 'left-7' : 'left-0.5']"></div>
              </button>
              <span :class="['text-sm font-black', supportConfigAdmin.autoPopupEnabled ? 'text-rose-600' : 'text-[var(--admin-muted)]']">
                {{ supportConfigAdmin.autoPopupEnabled ? 'BẬT — bảng hỗ trợ tự nổi lên khi version tăng' : 'TẮT — user phải tự bấm nút Hỗ trợ' }}
              </span>
            </div>
            <p class="text-slate-400 text-[10px] font-sans normal-case not-italic mt-3">Kết hợp với tăng Announcement Version để đẩy thông báo mới tới tất cả user.</p>
          </div>

          <!-- Announcement Version -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">ANNOUNCEMENT VERSION (trigger popup cho user)</label>
            <div class="flex items-center gap-4">
              <div class="text-5xl text-[var(--admin-text)] font-black">{{ supportConfigAdmin.announcementVersion }}</div>
              <button @click="bumpAnnouncementVersion" class="bg-rose-600 hover:bg-rose-700 text-white text-xs px-5 py-2.5 rounded-xl font-black tracking-widest transition-all active:scale-95">
                +1 VERSION
              </button>
            </div>
            <p class="text-slate-400 text-[10px] font-sans normal-case not-italic mt-3">Tăng version + bật Auto Popup + Lưu → tất cả user đang mở web sẽ thấy bảng hỗ trợ tự nổi lên.</p>
          </div>

          <!-- Tiêu đề -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">TIÊU ĐỀ BẢNG HỖ TRỢ</label>
            <input
              v-model="supportConfigAdmin.title"
              type="text"
              class="w-full bg-white text-[var(--admin-text)] text-sm py-3 px-4 rounded-xl border border-[var(--admin-border)] outline-none focus:border-rose-500 font-sans normal-case not-italic"
              placeholder="Vd: Hỗ trợ"
            />
          </div>

          <!-- Nội dung thông báo -->
          <div class="bg-[var(--admin-card-soft)] border border-[var(--admin-border)] rounded-2xl p-5">
            <label class="text-[10px] text-[var(--admin-muted)] tracking-widest block mb-3">NỘI DUNG THÔNG BÁO</label>
            <textarea
              v-model="supportConfigAdmin.message"
              class="w-full bg-white text-[var(--admin-text)] text-sm py-3 px-4 rounded-xl border border-[var(--admin-border)] outline-none focus:border-rose-500 font-sans normal-case not-italic resize-none"
              rows="4"
              placeholder="Vd: App này đang tạm dừng, vui lòng không làm tiếp. Nhắn tin Fanpage để được hỗ trợ."
            ></textarea>
          </div>

          <!-- Save Button -->
          <button
            @click="saveSupportConfig"
            :disabled="isSavingSupportConfig"
            class="w-full bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-black italic uppercase tracking-widest py-4 rounded-2xl transition-all active:scale-95 shadow-md flex items-center justify-center gap-2"
          >
            <div class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" v-if="isSavingSupportConfig"></div>
            <span>{{ isSavingSupportConfig ? 'ĐANG LƯU...' : '💾 LƯU THÔNG BÁO' }}</span>
          </button>
          <p class="text-slate-400 text-[10px] font-sans normal-case not-italic text-center">Nút Nhắn tin Fanpage được cố định trong hệ thống.</p>

        </div>
      </div>

      <!-- DUYỆT THREADS – SEEDING — luôn mount (v-show) để số đơn chờ trên nút tab luôn đúng và số hợp lệ đang nhập không mất khi đổi tab -->
      <ThreadsCountReportsTab v-show="activeTab === 'threads_count'" :active="activeTab === 'threads_count'"
                              :users-map="usersMap" :site-filter="siteFilter" :rates="threadsCountRates" :rates-ready="!isVipJobsLoading"
                              @pending-count-change="threadsCountPendingCount = $event" @approved="onThreadsCountApproved" />

    </div>

  </div>
</template>

<style scoped>
.admin-theme {
  --admin-bg: #F6F7FB;
  --admin-card: #FFFFFF;
  --admin-card-soft: #F1F5F9;
  --admin-border: #E2E8F0;
  --admin-text: #0F172A;
  --admin-muted: #64748B;
  --admin-primary: #2563EB;
  --admin-success: #059669;
  --admin-warning: #D97706;
  --admin-danger: #DC2626;
}
.fade-enter-active, .fade-leave-active { transition: opacity 0.3s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
