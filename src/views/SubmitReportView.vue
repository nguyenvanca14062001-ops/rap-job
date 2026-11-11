<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { auth, db, storage } from '@/firebase'
import { onAuthStateChanged } from "firebase/auth"
import { collection, doc, setDoc, serverTimestamp, query, where, getDocs } from "firebase/firestore"
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage"
import Swal from 'sweetalert2'
import exifr from 'exifr'
import { useVipJobs } from '@/composables/useVipJobs'
import { jobsData } from '@/data/jobs'
import { compressImage, MAX_UPLOAD_BYTES, perfMark, perfLog } from '@/utils/imageCompress'
import { normalizePhone } from '@/utils/phone'
import BasicJobSuccessModal from '@/components/BasicJobSuccessModal.vue'

const props = defineProps<{
  userFullName?: string
  userPhone?: string
  userBirthYear?: string
  username?: string
}>()
// CTA "Khám phá công việc VIP" trong popup thành công của job cơ bản — App.vue openVipJobs() mở danh sách Công việc VIP
const emit = defineEmits<{ (e: 'openVipJobs'): void }>()

const router = useRouter()
const route = useRoute()
const isLoggedIn = ref(false)
const userUid = ref('')
const isLoading = ref(false)
const showSuccessModal = ref(false)
// jobId của đơn vừa lưu thành công: job cơ bản (BASIC_JOB_IDS) → popup mới BasicJobSuccessModal (có CTA Công việc VIP);
// job VIP dùng chung form → giữ nguyên popup thành công cũ bên dưới template.
const successJobId = ref('')
const baseUrl = import.meta.env.BASE_URL

const selectedImage = ref<string | null>(null)
const openImage = (img: string) => { selectedImage.value = img }
const closeImage = () => { selectedImage.value = null }

// --- Dynamic job options từ Firestore + jobs.ts ---
const { vipJobs, ready: vipJobsReady } = useVipJobs()

// 'follow-cgv' (FOLLOW FANPAGE RẠP PHIM) đã gỡ khỏi web nên không còn trong danh sách chọn job — xem REMOVED_JOB_IDS ở App.vue
const BASIC_JOB_IDS = ['seeding-vinfast', 'review-cinema', 'checkin-cinema', 'survey-cinema', 'join-zalo', 'view-tiktok', 'view-youtube']
const VIP_JOB_IDS_SUBMIT = ['liobank', 'app-chung-khoan-3', 'app-chung-khoan-4', 'msb-bank', 'vpbank', 'app-chung-khoan', 'app-chung-khoan-2', 'abbank', 'momo']
const isBasicSuccess = computed(() => BASIC_JOB_IDS.includes(successJobId.value))

// VIP ngân hàng dùng chung form này nhưng KHÔNG được tự điền họ tên/SĐT từ hồ sơ web —
// user phải tự nhập thông tin chủ tài khoản ngân hàng để admin đối soát tách biệt với hồ sơ web.
const NO_PREFILL_BANK_JOB_IDS = ['abbank']

type JobOption = { id: string; name: string; reward: string }

const dynamicJobOptions = computed((): JobOption[] => {
  if (!vipJobsReady.value) return []
  const options: JobOption[] = []

  // Basic jobs: luôn open, không có Firestore override
  for (const id of BASIC_JOB_IDS) {
    const job = (jobsData as Record<string, any>)[id]
    if (!job) continue
    options.push({ id, name: `${job.title} (${String(job.reward).toUpperCase()})`, reward: String(job.reward) })
  }

  // VIP jobs: merge với Firestore override, chỉ hiện status open
  const vipMap = new Map(vipJobs.value.map((v: any) => [v.id, v]))
  for (const id of VIP_JOB_IDS_SUBMIT) {
    const override = vipMap.get(id)
    const staticJob = (jobsData as Record<string, any>)[id]
    if (!staticJob) continue
    const status = override ? (override.status ?? 'open') : (staticJob.paused ? 'paused' : 'open')
    if (status !== 'open') continue
    const title  = override?.title  ?? staticJob.title
    const reward = override?.reward ?? staticJob.reward
    options.push({ id, name: `${title} (${String(reward).toUpperCase()})`, reward: String(reward) })
  }
  return options
})

const jobSamples: Record<string, string[]> = {
  'app-chung-khoan-4': ['images/anh-maybank2.jpg', 'images/anh-maybank3.jpg', 'images/anh-maybank4.jpg'],
  'app-chung-khoan': ['images/anh-kafi2.jpg', 'images/anh-kafi3.jpg', 'images/anh-kafi10.jpg'],
  'app-chung-khoan-3': ['images/anh-kis1.jpg', 'images/anh-kis2.jpg', 'images/anh-kis10.jpg'],
  'liobank': ['images/anh-liobank3a.jpg', 'images/anh-liobank3b.jpg', 'images/anh-liobank4.jpg'],
  'abbank': jobsData['abbank'].proofSampleImages,
  'lpbank-plus': ['images/anh-lpbank3.jpg', 'images/anh-lpbank2.jpg'],
  'momo': ['images/anh-momo-2.jpg', 'images/anh-momo-6.jpg', 'images/anh-momo-7.jpg']
}

const selectedJob = ref<JobOption>({ id: '', name: '', reward: '' })
const fullName = ref('')
const phoneNumber = ref('')
const birthYear = ref('')
const birthMonth = ref('')

const profileApplied = ref(false)
watch(
  () => [props.userFullName, props.userPhone, props.userBirthYear] as const,
  ([name, phone, year]) => {
    if (profileApplied.value) return
    if (!name && !phone && !year) return
    profileApplied.value = true
    // Job VIP ngân hàng (VD: ABBANK) không được tự điền họ tên/SĐT từ hồ sơ web — user phải tự nhập.
    const skipNamePhonePrefill = NO_PREFILL_BANK_JOB_IDS.includes((route.query.job as string) || '')
    if (!skipNamePhonePrefill) {
      if (!fullName.value && name) fullName.value = name
      if (!phoneNumber.value && phone) phoneNumber.value = phone
    }
    if (!birthYear.value && year) birthYear.value = year
  },
  { immediate: true }
)
const exifData = ref<any>({ hasExif: false, suspicious: false })
const MAX_PROOF_IMAGES = 5
const images = ref<string[]>([]) // base64 preview only, không lưu vào Firestore
const imageBlobs = ref<Blob[]>([]) // song song với `images`, dùng để upload lên Storage
const imageError = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const submitStage = ref<'idle' | 'processing' | 'uploading' | 'saving'>('idle')
const uploadedCount = ref(0)

onMounted(() => {
  onAuthStateChanged(auth, (user) => {
    if (user) {
      isLoggedIn.value = true
      userUid.value = user.uid
    } else {
      router.push('/login')
    }
  })
})

// Khi vipJobsReady (hoặc nếu singleton đã ready từ trước), khởi tạo selectedJob
watch(vipJobsReady, (ready) => {
  if (!ready || dynamicJobOptions.value.length === 0) return
  const jobIdFromQuery = route.query.job as string
  const found = jobIdFromQuery ? dynamicJobOptions.value.find(j => j.id === jobIdFromQuery) : null
  selectedJob.value = found ?? dynamicJobOptions.value[0] ?? { id: '', name: '', reward: '' }
}, { immediate: true })

watch(() => route.query.job, (newJobId) => {
  if (!newJobId || !vipJobsReady.value) return
  const found = dynamicJobOptions.value.find(j => j.id === newJobId as string)
  if (found) selectedJob.value = found
})

// Nếu admin đổi job hiện tại sang paused/hidden trong khi user đang điền form → reset về job đầu tiên còn open
watch(dynamicJobOptions, (options) => {
  if (!selectedJob.value.id) return
  const stillValid = options.find(j => j.id === selectedJob.value.id)
  if (!stillValid) selectedJob.value = options[0] ?? { id: '', name: '', reward: '' }
})

const isFanpageTask = computed(() =>
  ['app-chung-khoan', 'app-chung-khoan-3', 'app-chung-khoan-4', 'liobank'].includes(selectedJob.value.id)
)

const isBankAccountJob = computed(() => NO_PREFILL_BANK_JOB_IDS.includes(selectedJob.value.id))

// Job VIP dùng chung form này (bank/chứng khoán) vẫn giữ năm/tháng sinh để Admin đối chiếu độ tuổi; job thường đã bỏ.
// Khi danh sách job chưa tải xong thì dựa vào ?job= để không nháy giao diện.
const isVipJob = computed(() => VIP_JOB_IDS_SUBMIT.includes(selectedJob.value.id || String(route.query.job || '')))

// Bố cục gọn chỉ dành cho job thường trên mobile (< 1024px — cùng mốc ẩn/hiện thanh điều hướng dưới);
// job VIP dùng chung form và giao diện desktop giữ nguyên như cũ.
const isMobileViewport = ref(window.innerWidth < 1024)
const updateViewport = () => { isMobileViewport.value = window.innerWidth < 1024 }
onMounted(() => window.addEventListener('resize', updateViewport))
onUnmounted(() => window.removeEventListener('resize', updateViewport))
const compactUi = computed(() => !isVipJob.value && isMobileViewport.value)
const labelClass = computed(() => compactUi.value ? 'block text-[12px] tracking-wider ml-0.5' : 'text-[11px] tracking-widest ml-1')
const fieldClass = computed(() => compactUi.value ? 'h-11 rounded-xl px-3.5 text-[16px]' : 'rounded-[20px] py-4 px-5 text-[15px]')

const fullNameLabel = computed(() => isBankAccountJob.value ? 'HỌ TÊN CHỦ TÀI KHOẢN ABBANK *' : 'HỌ VÀ TÊN XÁC THỰC')
const fullNamePlaceholder = computed(() => isBankAccountJob.value ? 'Nhập họ tên đúng trên tài khoản ABBANK' : 'Nhập họ tên chính xác của bạn...')
const phoneLabel = computed(() => {
  if (isBankAccountJob.value) return 'SĐT ĐĂNG KÝ ABBANK *'
  return selectedJob.value.id === 'app-chung-khoan-4' ? 'SĐT CỦA NGƯỜI ĐĂNG KÝ APP' : 'SĐT ĐỐI SOÁT'
})
const phonePlaceholder = computed(() => isBankAccountJob.value ? 'Nhập SĐT đã dùng đăng ký ABBANK' : 'Số điện thoại đăng ký / làm việc...')

const fourImageJobs: string[] = []
const threeImageJobs = ['app-chung-khoan', 'app-chung-khoan-3', 'app-chung-khoan-4', 'liobank', 'abbank', 'momo']
const twoImageJobs = ['lpbank-plus']

const imageRequirementText = computed(() => {
  const jobId = selectedJob.value.id
  if (fourImageJobs.includes(jobId)) return "YÊU CẦU BẮT BUỘC NỘP TỪ 4 ẢNH TRỞ LÊN (XEM MẪU BÊN DƯỚI)"
  if (threeImageJobs.includes(jobId)) return "YÊU CẦU BẮT BUỘC NỘP TỪ 3 ẢNH TRỞ LÊN (XEM MẪU BÊN DƯỚI)"
  if (twoImageJobs.includes(jobId)) return "YÊU CẦU BẮT BUỘC NỘP TỪ 2 ẢNH TRỞ LÊN (XEM MẪU BÊN DƯỚI)"
  return "TẢI LÊN ẢNH CHỤP MÀN HÌNH BẰNG CHỨNG XÁC THỰC"
})

const triggerFileInput = () => { fileInput.value?.click() }

const handleFileUpload = async (event: Event) => {
  const target = event.target as HTMLInputElement
  if (!target.files?.length) return
  const files = Array.from(target.files)

  if (images.value.length + files.length > MAX_PROOF_IMAGES) {
    imageError.value = `Bạn chỉ được gửi tối đa ${MAX_PROOF_IMAGES} ảnh bằng chứng.`
    target.value = ''
    return
  }
  imageError.value = ''

  const shouldReadExif = images.value.length === 0
  const tBatchStart = perfMark()

  // Nén song song (Promise.all) thay vì tuần tự — không có phụ thuộc giữa các ảnh nên xử lý
  // đồng thời giảm tổng thời gian chờ khi chọn nhiều ảnh cùng lúc, đặc biệt trên mobile.
  const results = await Promise.all(files.map(async (file) => {
    if (file.name.toLowerCase().endsWith('.heic') || file.name.toLowerCase().endsWith('.heif')) {
      alert(`⚠️ LỖI ĐỊNH DẠNG: Bức ảnh "${file.name}" là ảnh HEIC của iPhone nên hệ thống không nhận diện được. Vui lòng CHỤP MÀN HÌNH lại bức ảnh đó rồi tải lên!`)
      return null
    }
    if (!file.type.startsWith('image/')) return null
    try {
      const compressed = await compressImage(file)
      if (compressed.blob.size > MAX_UPLOAD_BYTES) {
        alert('⚠️ Ảnh quá lớn, vui lòng chọn ảnh khác hoặc chụp lại rõ hơn.')
        return null
      }
      return { file, compressed }
    } catch (err: any) {
      alert('⚠️ LỖI XỬ LÝ ẢNH: ' + (err?.message || 'Vui lòng thử ảnh khác.'))
      return null
    }
  }))

  perfLog(`Tổng nén ${files.length} ảnh vừa chọn (D)`, tBatchStart)

  const validResults = results.filter((r): r is { file: File; compressed: Awaited<ReturnType<typeof compressImage>> } => r !== null)
  const firstValid = validResults[0]
  if (shouldReadExif && firstValid) await readExif(firstValid.file)
  for (const { compressed } of validResults) {
    images.value.push(compressed.dataUrl)
    imageBlobs.value.push(compressed.blob)
  }
  target.value = ''
}

const removeImage = (index: number) => {
  images.value.splice(index, 1)
  imageBlobs.value.splice(index, 1)
  imageError.value = ''
}

const readExif = async (file: File) => {
  try {
    const out = await exifr.parse(file, { pick: ['Make','Model','DateTimeOriginal','Software'] })
    if (!out) return
    const sw = out.Software || null
    exifData.value = {
      hasExif: true,
      device: [out.Make, out.Model].filter(Boolean).join(' ') || null,
      dateTaken: out.DateTimeOriginal ? String(out.DateTimeOriginal) : null,
      software: sw,
      suspicious: sw ? ['photoshop','gimp','lightroom','snapseed','picsart','ai','editor'].some(k => sw.toLowerCase().includes(k)) : false
    }
  } catch { exifData.value = { hasExif: false, suspicious: false } }
}

const submitReport = async () => {
  if (!selectedJob.value.id) {
    alert('⚠️ VUI LÒNG CHỌN CÔNG VIỆC!')
    return
  }

  // Kiểm tra realtime: job có thể bị admin đổi sang paused/hidden sau khi user chọn
  if (!dynamicJobOptions.value.find(j => j.id === selectedJob.value.id)) {
    alert('⚠️ CÔNG VIỆC NÀY ĐÃ TẠM DỪNG HOẶC ĐÓNG! Vui lòng chọn công việc khác.')
    return
  }

  // Năm/tháng sinh chỉ còn bắt buộc với job VIP dùng chung form (Admin đối chiếu độ tuổi) — form job thường đã bỏ 2 trường này
  const needsBirthInfo = isVipJob.value
  if (!fullName.value || !phoneNumber.value || (needsBirthInfo && (!birthYear.value || !birthMonth.value)) || images.value.length === 0) {
    alert('⚠️ VUI LÒNG NHẬP ĐỦ THÔNG TIN VÀ TẢI ẢNH XÁC THỰC!')
    return
  }

  // Chặn lại lần nữa trước khi upload Storage, phòng trường hợp state bị lệch với UI
  if (images.value.length > MAX_PROOF_IMAGES || imageBlobs.value.length > MAX_PROOF_IMAGES) {
    imageError.value = `Bạn chỉ được gửi tối đa ${MAX_PROOF_IMAGES} ảnh bằng chứng.`
    return
  }

  if (needsBirthInfo && birthYear.value.toString().length !== 4) {
    alert('⚠️ VUI LÒNG NHẬP ĐÚNG NĂM SINH 4 SỐ (VD: 2000)!')
    return
  }

  if (fourImageJobs.includes(selectedJob.value.id) && images.value.length < 4) {
    alert('⚠️ CHIẾN DỊCH NGÂN HÀNG TPBANK BẮT BUỘC PHẢI TẢI LÊN ÍT NHẤT 4 ẢNH MẪU!')
    return
  }

  if (threeImageJobs.includes(selectedJob.value.id) && images.value.length < 3) {
    alert('⚠️ CHIẾN DỊCH NÀY BẮT BUỘC PHẢI TẢI LÊN ÍT NHẤT 3 ẢNH MẪU ĐỂ ĐỐI SOÁT!')
    return
  }

  if (twoImageJobs.includes(selectedJob.value.id) && images.value.length < 2) {
    alert('⚠️ CHIẾN DỊCH NÀY BẮT BUỘC PHẢI TẢI LÊN ÍT NHẤT 2 ẢNH MẪU ĐỂ ĐỐI SOÁT!')
    return
  }

  isLoading.value = true
  const tSubmitStart = perfMark()
  try {
    // Chặn spam: chỉ giới hạn tổng đơn VIP pending (tối đa 3 đơn cùng lúc).
    // Job cơ bản không giới hạn tổng — chỉ giữ nguyên rule "1 lần/job" ở bước bên dưới.
    if (VIP_JOB_IDS_SUBMIT.includes(selectedJob.value.id)) {
      const qPending = query(
        collection(db, "reports"),
        where("uid", "==", userUid.value),
        where("status", "==", "pending")
      )
      const snapshotPending = await getDocs(qPending)
      const vipPendingCount = snapshotPending.docs.filter(d => VIP_JOB_IDS_SUBMIT.includes(d.data().jobId)).length
      if (vipPendingCount >= 3) {
        alert("⚠️ Bạn chỉ được có tối đa 3 đơn VIP đang chờ duyệt. Vui lòng chờ admin xử lý bớt rồi gửi tiếp.")
        isLoading.value = false
        return
      }
    }

    // Chặn làm lại: các job tương tác chỉ được làm 1 lần duy nhất
    const oneTimeJobs = ['follow-cgv', 'review-cinema', 'checkin-cinema', 'survey-cinema', 'post-threads', 'join-zalo', 'view-tiktok', 'view-youtube', 'seeding-vinfast']

    if (oneTimeJobs.includes(selectedJob.value.id)) {
      // Query theo jobId (report mới) VÀ jobName (report cũ có thể không có jobId)
      const [snapById, snapByName] = await Promise.all([
        getDocs(query(collection(db, "reports"), where("uid", "==", userUid.value), where("jobId", "==", selectedJob.value.id))),
        getDocs(query(collection(db, "reports"), where("uid", "==", userUid.value), where("jobName", "==", selectedJob.value.name)))
      ])

      // Gộp 2 kết quả, loại trùng theo doc.id
      const seenIds = new Set<string>()
      const allDocs = [...snapById.docs, ...snapByName.docs].filter(doc => {
        if (seenIds.has(doc.id)) return false
        seenIds.add(doc.id)
        return true
      })

      const isPending  = allDocs.some(doc => doc.data().status === 'pending')
      const isDone     = allDocs.some(doc => ['approved', 'collected'].includes(doc.data().status))

      if (isDone) {
        Swal.fire({
          icon: 'error',
          title: 'ĐÃ NHẬN THƯỞNG!',
          text: 'Mỗi tài khoản chỉ được phép làm công việc này 1 lần duy nhất! Đơn của bạn đã hoàn thành trước đó.',
          confirmButtonColor: '#3b82f6'
        })
        isLoading.value = false
        return
      }

      if (isPending) {
        Swal.fire({
          icon: 'warning',
          title: 'ĐANG CHỜ DUYỆT!',
          text: `Bạn đang có 1 đơn "${selectedJob.value.name.split(' (')[0]}" chờ duyệt rồi. Không thể nộp thêm!`,
          confirmButtonColor: '#f59e0b'
        })
        isLoading.value = false
        return
      }
    }

    // Tạo trước reportId để dùng làm path Storage
    const reportRef = doc(collection(db, "reports"))
    const reportId = reportRef.id

    // Chặn cứng lần cuối trước khi upload Storage — không upload nếu vượt giới hạn
    if (imageBlobs.value.length > MAX_PROOF_IMAGES) {
      throw new Error(`Bạn chỉ được gửi tối đa ${MAX_PROOF_IMAGES} ảnh bằng chứng.`)
    }

    submitStage.value = 'uploading'
    uploadedCount.value = 0
    console.log("Uploading proof images to Storage:", {
      uid: userUid.value,
      reportId,
      fileCount: imageBlobs.value.length
    })

    let proofImages: { url: string; path: string }[] = []
    const tUploadStart = perfMark()
    try {
      // Upload + getDownloadURL của cả 3 ảnh chạy song song (Promise.all) — không chờ ảnh
      // trước xong mới bắt đầu ảnh sau.
      proofImages = await Promise.all(imageBlobs.value.map(async (blob, index) => {
        const path = `proofs/${userUid.value}/${reportId}/image_${index}.jpg`
        const imgRef = storageRef(storage, path)
        const tImg = perfMark()
        await uploadBytes(imgRef, blob, { contentType: 'image/jpeg' })
        const url = await getDownloadURL(imgRef)
        perfLog(`Upload ảnh ${index + 1}/${imageBlobs.value.length} (uploadBytes+getDownloadURL)`, tImg)
        uploadedCount.value++
        return { url, path: imgRef.fullPath }
      }))
    } catch (uploadError: any) {
      alert('❌ LỖI TẢI ẢNH LÊN: ' + (uploadError?.message || 'Vui lòng thử lại.'))
      isLoading.value = false
      submitStage.value = 'idle'
      return
    }
    perfLog(`Tổng upload ${imageBlobs.value.length} ảnh (E+F+G)`, tUploadStart)
    console.log("Uploaded proof images:", proofImages)

    // Không tạo report nếu vì lý do gì đó vượt giới hạn ảnh sau upload
    if (proofImages.length > MAX_PROOF_IMAGES) {
      throw new Error(`Bạn chỉ được gửi tối đa ${MAX_PROOF_IMAGES} ảnh bằng chứng.`)
    }

    submitStage.value = 'saving'

    const reportData: Record<string, any> = {
      uid: userUid.value,
      jobId: selectedJob.value.id,
      jobName: selectedJob.value.name,
      reward: selectedJob.value.reward,
      jobTitleSnapshot: selectedJob.value.name.split(' (')[0],
      rewardSnapshot: selectedJob.value.reward,
      fullName: fullName.value.toUpperCase(),
      phoneRef: phoneNumber.value,
      exif: exifData.value,
      proofImages,
      imageCount: proofImages.length,
      storageCleaned: false,
      status: 'pending',
      createdAt: serverTimestamp()
    }

    // Năm/tháng sinh chỉ gửi kèm đơn VIP; đơn job thường không còn 2 field này (giống đơn khảo sát ở SurveyView)
    if (needsBirthInfo) {
      reportData.birthYear = birthYear.value
      reportData.birthMonth = birthMonth.value
    }

    if (isBankAccountJob.value) {
      // Thông tin chủ tài khoản ngân hàng do user tự nhập trong form (không tự điền từ hồ sơ web).
      reportData.bankAccountHolderName = fullName.value.toUpperCase()
      reportData.bankRegisteredPhone = phoneNumber.value
      reportData.bankRegisteredPhoneNormalized = normalizePhone(phoneNumber.value)
      // Snapshot hồ sơ web thật của user, dùng để admin đối soát — không liên quan tới ô nhập trên.
      reportData.username = props.username || ''
      reportData.userFullName = props.userFullName || ''
      reportData.userPhoneRef = props.userPhone || ''
      reportData.userPhoneNormalized = normalizePhone(props.userPhone || '')
    }

    console.log("Creating report without base64:", {
      reportId,
      imageCount: proofImages.length,
      hasBase64Images: Boolean((reportData as any).images?.some?.((x: any) => String(x).startsWith('data:image')))
    })

    const tSave = perfMark()
    await setDoc(reportRef, reportData)
    perfLog('Tạo report Firestore (H)', tSave)

    // Chỉ tới đây khi upload + ghi Firestore đều thành công (lỗi → catch/alert, không hiện popup)
    successJobId.value = reportData.jobId
    showSuccessModal.value = true
  } catch (error: any) {
    alert('❌ LỖI HỆ THỐNG: ' + error.message)
  } finally {
    perfLog('TỔNG THỜI GIAN TỪ LÚC BẤM GỬI (I)', tSubmitStart)
    isLoading.value = false
    submitStage.value = 'idle'
  }
}

const closeAndGoHome = () => {
  showSuccessModal.value = false
  router.push('/')
}

// Popup job cơ bản: ĐÃ HIỂU chỉ đóng (ở lại trang, form cũ gửi lại sẽ bị chặn "ĐANG CHỜ DUYỆT" như trước);
// KHÁM PHÁ CÔNG VIỆC VIP đóng popup trước rồi mới mở danh sách VIP để không có 2 lớp phủ chồng nhau.
const closeBasicSuccess = () => { showSuccessModal.value = false }
const exploreVipJobs = () => {
  showSuccessModal.value = false
  emit('openVipJobs')
}

const openFanpage = () => {
  window.open('https://www.facebook.com/rapjobfreelance/', '_blank')
  closeAndGoHome()
}
</script>

<template>
  <div class="min-h-screen bg-transparent flex flex-col items-center font-black italic uppercase relative text-left" :class="compactUi ? 'pt-1 pb-4' : 'py-10 px-4 md:px-0'">

    <!-- ZOOM ẢNH -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[6000] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md cursor-zoom-out" v-if="selectedImage" @click="closeImage">
        <button class="absolute top-6 right-6 md:top-10 md:right-10 w-12 h-12 bg-slate-800 border border-slate-700 hover:bg-red-600 rounded-full flex items-center justify-center text-white transition-colors z-[6010] shadow-2xl" @click.stop="closeImage">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path></svg>
        </button>
        <img class="max-w-full max-h-[90vh] rounded-2xl object-contain shadow-[0_0_50px_rgba(0,0,0,0.5)] relative z-[6005] cursor-default" :src="selectedImage" @click.stop />
      </div>
    </Transition>

    <div class="w-full max-w-xl relative animate-in fade-in slide-in-from-bottom-4 duration-700">
      <!-- Bản gọn (job thường, mobile): tiêu đề + nút trở lại chung 1 hàng để bớt khoảng trống phía trên -->
      <div :class="compactUi ? 'flex items-center justify-between gap-2 mb-3' : ''">
        <button @click="router.back()" class="text-slate-500 hover:text-white flex items-center transition-colors"
                :class="compactUi ? 'order-last shrink-0 gap-1.5 text-[10px] tracking-wider py-1.5' : 'gap-2 text-[10px] md:text-xs tracking-[3px] mb-8'">
          <span class="font-sans not-italic">✕</span> TRỞ LẠI
        </button>

        <h1 class="text-white tracking-tighter leading-none drop-shadow-xl" :class="compactUi ? 'text-[24px] min-[375px]:text-[26px]' : 'text-4xl md:text-6xl mb-10'">
          NỘP <span class="text-blue-500">BẰNG CHỨNG</span>
        </h1>
      </div>

      <!-- Loading khi chưa có config Firestore -->
      <div v-if="!vipJobsReady" class="flex flex-col items-center justify-center py-20 space-y-4">
        <div class="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
        <p class="text-xs text-slate-500 tracking-widest uppercase">ĐANG TẢI DANH SÁCH CÔNG VIỆC...</p>
      </div>

      <div v-else class="bg-[#111726]/50 border border-slate-800/50 shadow-2xl" :class="compactUi ? 'space-y-3 p-4 rounded-2xl' : 'space-y-6 p-6 md:p-10 rounded-[30px]'">

        <div class="text-left relative z-10" :class="compactUi ? 'space-y-1.5' : 'space-y-2'">
          <label class="text-blue-400 font-black" :class="labelClass">CÔNG VIỆC HOÀN THÀNH</label>
          <div class="relative">
            <select
              v-model="selectedJob"
              :disabled="!!route.query.job"
              :class="['w-full bg-[#0d121f] border text-white outline-none appearance-none font-sans font-bold not-italic transition-all', compactUi ? 'select-compact h-11 rounded-xl pl-3.5 pr-9 text-[16px]' : 'rounded-[20px] py-4 px-5 text-[14px] md:text-[15px]', !!route.query.job ? 'border-slate-700/80 text-emerald-400 bg-[#0d121f]/80 cursor-not-allowed shadow-inner' : 'border-slate-800 focus:border-blue-500 cursor-pointer']"
            >
              <option v-for="job in dynamicJobOptions" :key="job.id" :value="job">{{ job.name }}</option>
            </select>
            <span v-if="route.query.job" class="absolute top-1/2 -translate-y-1/2 text-emerald-500 text-lg font-sans not-italic font-black" :class="compactUi ? 'right-3.5' : 'right-5'">✓</span>
            <span v-else-if="!compactUi" class="absolute right-6 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none text-xs font-sans not-italic">⌄</span>
          </div>
        </div>

        <div class="text-left" :class="compactUi ? 'space-y-1.5' : 'space-y-2 mt-4'">
          <label class="text-blue-400 font-black" :class="labelClass">{{ fullNameLabel }}</label>
          <input
            v-model="fullName"
            type="text"
            :placeholder="fullNamePlaceholder"
            class="w-full bg-[#0d121f] border border-slate-800 focus:border-blue-500 text-white outline-none placeholder:text-slate-500 placeholder:normal-case font-sans not-italic font-semibold shadow-inner transition-colors"
            :class="fieldClass"
          />
        </div>

        <div class="text-left" :class="compactUi ? 'space-y-1.5' : 'space-y-2'">
          <label class="text-blue-400 font-black" :class="labelClass">{{ phoneLabel }}</label>
          <input
            v-model="phoneNumber"
            type="text"
            :inputmode="compactUi ? 'tel' : undefined"
            :placeholder="phonePlaceholder"
            class="w-full bg-[#0d121f] border border-slate-800 focus:border-blue-500 text-white outline-none placeholder:text-slate-500 placeholder:normal-case font-sans not-italic font-semibold shadow-inner transition-colors"
            :class="fieldClass"
          />
        </div>

        <!-- Năm/tháng sinh: chỉ còn ở job VIP dùng chung form (Admin đối chiếu độ tuổi) — form job thường đã bỏ -->
        <template v-if="isVipJob">
        <div class="space-y-2 text-left">
          <label class="text-blue-400 text-[11px] tracking-widest ml-1 font-black">NĂM SINH NGƯỜI ĐĂNG KÝ</label>
          <input
            v-model="birthYear"
            type="number"
            placeholder="Năm (VD: 2000)"
            class="w-full bg-[#0d121f] border border-slate-800 focus:border-blue-500 rounded-[20px] py-4 px-5 text-white outline-none placeholder:text-slate-500 placeholder:normal-case font-sans not-italic font-semibold text-[15px] shadow-inner transition-colors"
            @input="birthYear = birthYear ? String(birthYear).slice(0,4) : ''"
          />
        </div>

        <div class="space-y-2 text-left">
          <label class="text-blue-400 text-[11px] tracking-widest ml-1 font-black">THÁNG SINH</label>
          <select
            v-model="birthMonth"
            class="w-1/2 bg-[#0d121f] border border-slate-800 focus:border-blue-500 rounded-[20px] py-3 px-5 text-white outline-none font-sans not-italic font-semibold text-[13px] shadow-inner transition-colors appearance-none"
          >
            <option value="" disabled>Tháng...</option>
            <option v-for="m in 12" :key="m" :value="String(m)">Tháng {{ m }}</option>
          </select>
        </div>
        </template>

        <div class="text-left" :class="compactUi ? 'space-y-1.5' : 'space-y-2 mt-2'">
          <div class="flex items-center justify-between gap-2" :class="compactUi ? 'ml-0.5' : 'ml-1'">
            <label class="text-blue-400 font-black" :class="compactUi ? 'text-[12px] tracking-wider' : 'text-[11px] tracking-widest'">{{ compactUi ? 'ẢNH BẰNG CHỨNG *' : `ẢNH BẰNG CHỨNG * (TỐI ĐA ${MAX_PROOF_IMAGES} ẢNH)` }}</label>
            <span :class="['text-[10px] font-sans not-italic font-bold whitespace-nowrap', images.length >= MAX_PROOF_IMAGES ? 'text-rose-400' : 'text-slate-500']">
              Đã chọn {{ images.length }}/{{ MAX_PROOF_IMAGES }} ảnh
            </span>
          </div>
          <!-- Bản gọn: khung tải ảnh nhỏ chỉ hiện khi chưa có ảnh; có ảnh rồi thì thêm tiếp bằng ô "+" trong lưới bên dưới -->
          <div
            v-if="!compactUi || images.length === 0"
            @click="triggerFileInput"
            class="w-full border-2 border-dashed border-slate-700/60 hover:border-blue-500/50 bg-[#0d121f]/30 flex flex-col items-center justify-center cursor-pointer transition-all group"
            :class="compactUi ? 'h-[104px] rounded-xl px-4 gap-1' : 'rounded-[30px] py-12 px-6'"
          >
            <template v-if="compactUi">
              <span class="w-9 h-9 rounded-full bg-blue-500/10 border border-blue-500/25 flex items-center justify-center text-blue-400">
                <svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
              </span>
              <p class="text-slate-300 text-[13px] font-sans not-italic normal-case font-semibold">Chạm để tải ảnh bằng chứng</p>
              <p class="text-slate-500 text-[11px] font-sans not-italic normal-case font-medium">Tối đa {{ MAX_PROOF_IMAGES }} ảnh · JPG, PNG</p>
            </template>
            <template v-else>
              <div class="text-4xl group-hover:scale-110 transition-transform mb-3">📸</div>
              <p :class="[
                   'text-[11px] md:text-[12px] tracking-widest transition-colors uppercase text-center leading-relaxed font-black',
                   fourImageJobs.includes(selectedJob.id) || threeImageJobs.includes(selectedJob.id)
                     ? 'text-rose-400'
                     : 'text-slate-400 group-hover:text-white'
                 ]">
                {{ imageRequirementText }}
              </p>
            </template>
          </div>
          <input type="file" ref="fileInput" @change="handleFileUpload" multiple accept="image/jpeg, image/png, image/jpg" class="hidden" />

          <p v-if="imageError" class="text-rose-400 text-[11px] font-sans not-italic font-bold normal-case leading-relaxed">
            ⚠️ {{ imageError }}
          </p>

          <div v-if="jobSamples[selectedJob.id]" class="mt-4 p-4 bg-[#0d121f] border border-slate-800/80 rounded-2xl shadow-inner">
            <p class="text-[10px] md:text-[11px] text-yellow-400 font-black tracking-widest mb-3 uppercase italic leading-relaxed">
              ⚠️ Bạn phải gửi đủ {{ jobSamples[selectedJob.id].length }} ảnh mẫu này (Chạm để zoom to):
            </p>
            <div :class="['grid gap-2', jobSamples[selectedJob.id].length >= 4 ? 'grid-cols-4' : jobSamples[selectedJob.id].length === 2 ? 'grid-cols-2' : 'grid-cols-3']">
              <div v-for="(img, idx) in jobSamples[selectedJob.id]" :key="idx"
                   @click="openImage(baseUrl + img)"
                   class="relative rounded-xl overflow-hidden border border-slate-700/60 bg-slate-900 aspect-[3/4] cursor-zoom-in group hover:border-blue-500 transition-colors">
                <img class="w-full h-full object-cover group-hover:scale-105 transition-transform" :src="baseUrl + img" />
                <div class="absolute bottom-1 left-1 bg-black/70 backdrop-blur-sm text-white text-[8px] font-bold px-1.5 py-0.5 rounded shadow-sm">MẪU {{ idx + 1 }}</div>
              </div>
            </div>
          </div>

          <div v-if="images.length > 0" class="grid" :class="compactUi ? 'grid-cols-5 gap-2' : 'grid-cols-2 md:grid-cols-3 gap-4 mt-4'">
            <div v-for="(img, index) in images" :key="index"
                 @click="openImage(img)"
                 class="relative group overflow-hidden border border-slate-800 bg-[#0d121f] aspect-square cursor-zoom-in"
                 :class="compactUi ? 'rounded-lg' : 'rounded-[18px]'">
              <img class="w-full h-full object-cover opacity-90 group-hover:opacity-100 transition-opacity bg-white" :src="img" />
              <button class="absolute bg-red-500/80 hover:bg-red-600 rounded-full flex items-center justify-center text-white font-sans not-italic z-10 shadow-lg"
                      :class="compactUi ? 'top-1 right-1 w-5 h-5 text-[9px]' : 'top-1.5 right-1.5 w-6 h-6 text-[10px]'"
                      @click.stop="removeImage(index)">✕</button>
            </div>
            <!-- Ô thêm ảnh (bản gọn) — thay cho khung tải ảnh lớn khi đã có ảnh -->
            <button v-if="compactUi && images.length < MAX_PROOF_IMAGES" type="button" @click="triggerFileInput"
                    class="aspect-square rounded-lg border-2 border-dashed border-slate-700/60 bg-[#0d121f]/30 flex flex-col items-center justify-center gap-0.5 text-blue-400 active:bg-[#0d121f]/60 transition-colors">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m7-7H5"/></svg>
              <span class="text-[9px] font-sans not-italic normal-case font-bold text-slate-400">Thêm</span>
            </button>
          </div>
        </div>

        <button
          @click="submitReport"
          :disabled="isLoading"
          class="w-full bg-blue-600 hover:bg-blue-500 text-white font-black italic transition-all disabled:opacity-50"
          :class="compactUi ? 'h-12 rounded-xl text-[15px] inline-flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(37,99,235,0.3)] active:scale-[0.98]' : 'mt-4 py-5 rounded-[20px] text-xl shadow-[0_10px_30px_rgba(37,99,235,0.3)] active:scale-95'"
        >
          <span v-if="compactUi && isLoading" class="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin"></span>
          {{ submitStage === 'uploading' ? `ĐANG TẢI ẢNH ${uploadedCount}/${imageBlobs.length}...` : submitStage === 'saving' ? 'ĐANG GỬI BẰNG CHỨNG...' : isLoading ? 'ĐANG XỬ LÝ...' : 'XÁC NHẬN GỬI ĐƠN' }}
        </button>

      </div>
    </div>

    <!-- POPUP THÀNH CÔNG — job cơ bản (BASIC_JOB_IDS): popup mới có CTA KHÁM PHÁ CÔNG VIỆC VIP -->
    <BasicJobSuccessModal :show="showSuccessModal && isBasicSuccess" @close="closeBasicSuccess" @explore-vip="exploreVipJobs" />

    <!-- POPUP THÀNH CÔNG — job VIP dùng chung form: giữ nguyên popup cũ -->
    <Transition name="fade">
      <div class="fixed inset-0 z-[1000] flex items-center justify-center p-4 backdrop-blur-md" v-if="showSuccessModal && !isBasicSuccess">
        <div class="absolute inset-0 bg-black/80"></div>
        <div class="relative bg-[#111726] border border-blue-500/30 w-full max-w-sm rounded-[40px] p-8 text-center shadow-[0_0_50px_rgba(37,99,235,0.2)] animate-in zoom-in duration-300">
          <div class="w-20 h-20 bg-emerald-500/20 rounded-full flex items-center justify-center mx-auto mb-6 border border-emerald-500/30 shadow-[0_0_20px_rgba(16,185,129,0.2)]">
            <span class="text-4xl">✅</span>
          </div>
          <h2 class="text-2xl text-white font-black italic tracking-tighter mb-2 uppercase">Gửi đơn thành công!</h2>

          <div v-if="isFanpageTask">
            <p class="text-slate-400 text-[10px] normal-case font-bold leading-relaxed mb-6 italic uppercase">
              Bằng chứng đã được ghi nhận.<br/>
              Vui lòng <span class="text-[#1877F2] font-black">Nhắn tin Fanpage</span> để Admin duyệt đơn ngay nhé!
            </p>
            <button class="w-full bg-[#1877F2] flex items-center justify-center gap-2 text-white py-4 rounded-2xl text-sm font-black uppercase tracking-[2px] hover:bg-blue-600 transition-all active:scale-95 shadow-lg shadow-blue-900/40 mb-3" @click="openFanpage">
              <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
              NHẮN TIN FANPAGE
            </button>
            <button class="w-full bg-transparent text-slate-500 py-2 rounded-2xl text-[10px] font-black uppercase tracking-[2px] hover:text-white transition-all" @click="closeAndGoHome">
              ĐỂ SAU
            </button>
          </div>

          <div v-else>
            <p class="text-slate-400 text-[10px] normal-case font-bold leading-relaxed mb-8 italic uppercase">
              Hệ thống đã nhận được bằng chứng.<br/>
              Đợi khoảng <span class="text-blue-500 font-black">1 giờ</span> để Admin xét duyệt và cộng tiền nhé!
            </p>
            <button class="w-full bg-blue-600 text-white py-4 rounded-2xl text-sm font-black uppercase tracking-[2px] hover:bg-blue-500 transition-all active:scale-95 shadow-lg shadow-blue-900/40" @click="closeAndGoHome">
              ĐÃ HIỂU
            </button>
          </div>

        </div>
      </div>
    </Transition>

  </div>
</template>

<style scoped>
.fade-enter-active, .fade-leave-active { transition: opacity 0.3s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

select {
  background-image: url("data:image/svg+xml;charset=UTF-8,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3e%3cpolyline points='6 9 12 15 18 9'%3e%3c/polyline%3e%3c/svg%3e");
  background-repeat: no-repeat;
  background-position: right 1.5rem center;
  background-size: 0.8rem;
}
select:disabled { background-image: none; }
/* Bản gọn (job thường, mobile): mũi tên dropdown sát lề phải ô cao 44px */
.select-compact { background-position: right 0.875rem center; }

input[type=number]::-webkit-inner-spin-button,
input[type=number]::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
</style>
