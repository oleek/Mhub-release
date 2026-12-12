function apiBaseUrl() {
  let path = window.location.pathname || '/'
  path = path.replace(/\/index\.html?$/i, '')
  path = path.replace(/\/+$/, '')
  return path
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i)
  return outputArray
}

async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    alert('当前浏览器不支持推送，请用 Chrome 或 Edge');
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('/mhub/sw.js', { scope: '/mhub/' });
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      alert('需要允许通知才能响铃');
      return;
    }
    const res = await fetch('/mhub/api/vapid-public-key');
    const data = await res.json();
    if (!data.publicKey) {
      alert('服务端未配置 VAPID 公钥，请联系阿量');
      return;
    }
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.publicKey),
      });
    }
    if (!sub) {
      alert('订阅失败：浏览器未返回订阅对象。请检查：1) 是否允许通知；2) 是否使用 Chrome；3) 清除站点数据后重试。');
      return;
    }
    const payload = sub.toJSON ? sub.toJSON() : sub;
    await fetch('/mhub/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    alert('提醒已开启，有审批会响铃');
  } catch (e) {
    alert('开启失败：' + (e && e.message ? e.message : e));
  }
}

async function decide(id, action) {
  const reasonEl = document.getElementById('reason-' + id);
  const reason = reasonEl ? reasonEl.value.trim() : '';
  if (action === 'reject' && reason === '') {
    alert('驳回必须填写原因');
    return;
  }
  // 页面可能挂在 /mhub 前缀下；用当前路径前缀，避免绝对路径丢失前缀。
  const base = apiBaseUrl();
  const url = base + (action === 'approve' ? '/approve/' + id : '/reject/' + id);
  const body = action === 'reject' ? new URLSearchParams({ reason: reason }) : undefined;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: action === 'reject' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {},
      body: body,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      location.reload();
    } else {
      alert('操作失败：' + (data.error || ('HTTP ' + res.status)));
    }
  } catch (e) {
    alert('网络错误：' + e.message);
  }
}

function switchApprovalTab(name) {
  document.querySelectorAll('.approval-tab').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.tab === name)
  })
  document.querySelectorAll('.approval-pane').forEach(function (pane) {
    pane.style.display = pane.id === 'approval-pane-' + name ? '' : 'none'
  })
}

async function approvalAction(id, action) {
  if (action === 'archive' && !confirm('确认归档该审批？')) return
  const base = apiBaseUrl()
  try {
    const res = await fetch(base + '/' + action + '/' + encodeURIComponent(id), { method: 'POST' })
    const data = await res.json().catch(function () { return {} })
    if (res.ok && data.ok) {
      location.reload()
    } else {
      alert('操作失败：' + (data.error || ('HTTP ' + res.status)))
    }
  } catch (e) {
    alert('网络错误：' + e.message)
  }
}

async function submitApproval() {
  const titleEl = document.getElementById('new-approval-title');
  const riskEl = document.getElementById('new-approval-risk');
  const reasonEl = document.getElementById('new-approval-reason');
  const title = titleEl ? titleEl.value.trim() : '';
  if (!title) {
    alert('审批标题必填');
    return;
  }
  const body = new URLSearchParams({
    title,
    risk: riskEl ? riskEl.value : 'medium',
    reason: reasonEl ? reasonEl.value.trim() : '',
  });
  // 页面可能挂在 /mhub 前缀下；用当前路径前缀，部署环境即 /mhub/create-approval。
  const base = apiBaseUrl();
  try {
    const res = await fetch(base + '/create-approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      location.reload();
    } else {
      alert('提交失败：' + (data.error || ('HTTP ' + res.status)));
    }
  } catch (e) {
    alert('网络错误：' + e.message);
  }
}

// ---------------- 系统告警（每 8 秒轮询：open → investigating → resolved） ----------------
const ALERT_POLL_MS = 8000
const ALERT_STATE_TEXT = {
  open: '⚠️ 已通知阿量，等待处理',
  investigating: '🔍 阿量正在查找修复',
  resolved: '✅ 已闭环',
}
let alertPollTimer = null

function alertApiUrl() {
  // 兼容挂在 /mhub 前缀下；一次取三种状态用于展示
  return apiBaseUrl() + '/api/alerts?status=open,investigating,resolved'
}

function renderAlert(alert) {
  const status = alert.status || 'open'
  const box = document.createElement('div')
  box.className = 'alert alert-' + status
  box.dataset.alertId = alert.id
  box.dataset.status = status
  const head = document.createElement('div')
  head.className = 'alert-head'
  const type = document.createElement('span')
  type.className = 'alert-type'
  type.textContent = alert.type || 'unknown'
  const state = document.createElement('span')
  state.className = 'alert-state'
  state.textContent = ALERT_STATE_TEXT[status] || status
  head.append(type, state)
  const detail = document.createElement('div')
  detail.className = 'alert-detail'
  detail.textContent = alert.detail || ''
  box.append(head, detail)
  if (alert.resolution) {
    const resolution = document.createElement('div')
    resolution.className = 'alert-resolution'
    resolution.textContent = '处理结果：' + alert.resolution
    box.append(resolution)
  }
  const meta = document.createElement('div')
  meta.className = 'alert-meta'
  meta.textContent = '创建：' + (alert.created_at || '—') + (alert.resolved_at ? ' · 解决：' + alert.resolved_at : '')
  box.append(meta)
  return box
}

async function refreshAlerts() {
  const list = document.getElementById('alert-list')
  if (!list) return
  try {
    const res = await fetch(alertApiUrl(), { cache: 'no-store' })
    const alerts = await res.json()
    if (!Array.isArray(alerts)) return
    list.replaceChildren()
    if (alerts.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'muted'
      empty.id = 'alert-empty'
      empty.textContent = '暂无系统告警。'
      list.append(empty)
      return
    }
    for (const alert of alerts) list.append(renderAlert(alert))
  } catch (e) {
    // 网络异常静默，下一轮重试
  }
}

function startAlertPolling() {
  if (alertPollTimer) return
  alertPollTimer = setInterval(refreshAlerts, ALERT_POLL_MS)
}

function stopAlertPolling() {
  if (alertPollTimer) {
    clearInterval(alertPollTimer)
    alertPollTimer = null
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopAlertPolling()
  } else {
    refreshAlerts()
    startAlertPolling()
  }
})
startAlertPolling()

// ---------------- 阿量提问（轮询 + 回答） ----------------
const CONSULT_POLL_MS = 8000
let consultPollTimer = null
const knownConsultations = new Set()
const answeredConsultations = new Set()

function consultApiUrl(path) {
  // 兼容挂在 /mhub 前缀下：根路径时即 /api/...，/mhub/ 时为 /mhub/api/...
  return apiBaseUrl() + path
}

function ensureConsultEmptyHint() {
  const list = document.getElementById('consult-list')
  if (!list) return
  if (list.querySelector('.consult[data-consult-id]')) {
    const empty = document.getElementById('consult-empty')
    if (empty) empty.remove()
    return
  }
  if (!document.getElementById('consult-empty')) {
    const hint = document.createElement('p')
    hint.className = 'muted'
    hint.id = 'consult-empty'
    hint.textContent = '暂无待回答的问题。'
    list.append(hint)
  }
}

function addConsultationCard(item) {
  const list = document.getElementById('consult-list')
  if (!list || !item || !item.id) return
  if (list.querySelector('.consult[data-consult-id="' + item.id + '"]')) return
  const empty = document.getElementById('consult-empty')
  if (empty) empty.remove()
  const box = document.createElement('div')
  box.className = 'consult'
  box.dataset.consultId = item.id
  const question = document.createElement('div')
  question.className = 'consult-question'
  question.textContent = '❓ ' + (item.question || '')
  const form = document.createElement('div')
  form.className = 'consult-form'
  const input = document.createElement('input')
  input.type = 'text'
  input.id = 'consult-answer-' + item.id
  input.placeholder = '输入回答…'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'btn-approve'
  button.textContent = '提交回答'
  button.addEventListener('click', () => answerConsultation(item.id))
  form.append(input, button)
  box.append(question, form)
  list.append(box)
}

async function refreshConsultations() {
  try {
    const res = await fetch(consultApiUrl('/api/consultations'), { cache: 'no-store' })
    const list = await res.json()
    if (!Array.isArray(list)) return
    // 已由用户回答的提问不再受轮询旧响应影响（避免卡片被重新插回）
    const pendingList = list.filter((item) => item && item.id && !answeredConsultations.has(item.id))
    const pendingIds = new Set(pendingList.map((item) => item.id))
    // 已回答/消失的提问：移除卡片
    document.querySelectorAll('.consult[data-consult-id]').forEach((el) => {
      if (!pendingIds.has(el.dataset.consultId)) {
        el.remove()
      }
    })
    let hasNew = false
    for (const item of pendingList) {
      if (!item || !item.id || knownConsultations.has(item.id)) continue
      knownConsultations.add(item.id)
      addConsultationCard(item)
      hasNew = true
    }
    ensureConsultEmptyHint()
    // 有新问题：复用现有 beep 响铃（音频未解锁时静默，不弹窗）
    if (hasNew) beep()
  } catch (e) {
    // 网络异常静默，下一轮重试
  }
}

async function answerConsultation(id) {
  const input = document.getElementById('consult-answer-' + id)
  const answer = input ? input.value.trim() : ''
  if (!answer) {
    alert('回答不能为空')
    return
  }
  try {
    const res = await fetch(consultApiUrl('/consult/' + encodeURIComponent(id) + '/answer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ answer }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.ok) {
      alert('提交失败：' + (data.error || ('HTTP ' + res.status)))
      return
    }
    answeredConsultations.add(id)
    knownConsultations.add(id)
    const el = document.querySelector('.consult[data-consult-id="' + id + '"]')
    if (el) el.remove()
    ensureConsultEmptyHint()
  } catch (e) {
    alert('网络错误：' + e.message)
  }
}

function startConsultPolling() {
  if (consultPollTimer) return
  consultPollTimer = setInterval(refreshConsultations, CONSULT_POLL_MS)
}

function stopConsultPolling() {
  if (consultPollTimer) {
    clearInterval(consultPollTimer)
    consultPollTimer = null
  }
}

// 页面不可见时暂停轮询，回到前台立即刷新并恢复
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopConsultPolling()
  } else {
    refreshConsultations()
    startConsultPolling()
  }
})
document.querySelectorAll('.consult[data-consult-id]').forEach((el) => {
  knownConsultations.add(el.dataset.consultId)
})
startConsultPolling()

// ---------------- 任务队列局部刷新（每 10 秒，不重建 DOM、不刷新页面） ----------------
const TASK_STATUS_TEXT = {
  open: '待受理',
  in_progress: '执行中',
  review: '待确认',
  revision: '修改中',
  approval: '待审批',
  done: '已完成',
  cancelled: '已取消',
  todo: '待办',
  doing: '执行中',
  failed: '失败',
}
let taskPollTimer = null
let taskRefreshing = false

function taskApiUrl() {
  // 兼容挂在 /mhub 前缀下：根路径时即 /api/tasks，/mhub/ 时为 /mhub/api/tasks
  return apiBaseUrl() + '/api/tasks'
}

async function refreshTasks() {
  if (taskRefreshing) return
  taskRefreshing = true
  try {
    const res = await fetch(taskApiUrl(), { cache: 'no-store' })
    if (!res.ok) return
    const tasks = await res.json()
    if (!Array.isArray(tasks)) return
    for (const t of tasks) {
      const el = document.querySelector('.task-item[data-task-id="' + t.id + '"]')
      if (!el || el.dataset.status === t.status) continue
      // 只改状态属性与徽章文字/样式，DOM 结构不重建
      el.dataset.status = t.status
      const badge = el.querySelector('.task-status-badge')
      if (badge) {
        badge.dataset.status = t.status
        badge.textContent = TASK_STATUS_TEXT[t.status] || t.status
      }
    }
  } catch (e) {
    // 网络异常静默，下一轮重试
  } finally {
    taskRefreshing = false
  }
}

function startTaskPolling() {
  if (taskPollTimer) return
  taskPollTimer = setInterval(refreshTasks, 10000)
}

function stopTaskPolling() {
  if (taskPollTimer) {
    clearInterval(taskPollTimer)
    taskPollTimer = null
  }
}

// 页面不可见时暂停轮询，回到前台立即刷新并恢复，省资源
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopTaskPolling()
  } else {
    refreshTasks()
    startTaskPolling()
  }
})
startTaskPolling()

// ---------------- 页面内声音提醒（自动开启，无需按钮 / 不依赖 Web Push） ----------------
const SOUND_STORAGE_KEY = 'mhub_sound_enabled'
const APPROVAL_POLL_MS = 8000
const APPROVAL_REMINDER_KEY = 'mhub_approval_reminders_v1'
const REMINDER_INTERVAL_MS = 10 * 60 * 1000
const MAX_REMINDERS = 3
let audioCtx = null
let reminderState = loadReminderState()
let reloadTimer = null
let approvalPollTimer = null
let soundUnlocked = false
let interactionArmed = false

function beep(times = 3) {
  if (!audioCtx) return
  for (let i = 0; i < times; i++) {
    const start = audioCtx.currentTime + i * 0.35
    const osc = audioCtx.createOscillator()
    const gain = audioCtx.createGain()
    osc.connect(gain)
    gain.connect(audioCtx.destination)
    osc.type = 'sine'
    // 频率交替 880/1175，声音更醒目
    osc.frequency.setValueAtTime(i % 2 === 0 ? 880 : 1175, start)
    gain.gain.setValueAtTime(0.0001, start)
    // 峰值 0.9（< 1.0，不削波爆音）；20ms 短起音避免咔哒声
    gain.gain.exponentialRampToValueAtTime(0.9, start + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.33)
    osc.start(start)
    osc.stop(start + 0.35)
  }
}

function loadReminderState() {
  // 从 localStorage 恢复每个审批的已提醒次数与最近提醒时间（刷新不重置）
  try {
    const raw = localStorage.getItem(APPROVAL_REMINDER_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out = {}
    for (const id of Object.keys(parsed)) {
      const item = parsed[id]
      if (!item || typeof item !== 'object') continue
      const count = Number(item.count)
      const lastAt = Number(item.lastAt)
      if (Number.isFinite(count) && count > 0 && count <= MAX_REMINDERS
          && Number.isFinite(lastAt) && lastAt > 0) {
        out[id] = { count: Math.floor(count), lastAt }
      }
    }
    return out
  } catch (e) {
    return {}
  }
}

function saveReminderState() {
  // 返回是否持久化成功；失败（隐私模式等）时不触发自动刷新，避免刷新循环
  try {
    localStorage.setItem(APPROVAL_REMINDER_KEY, JSON.stringify(reminderState))
    return true
  } catch (e) {
    return false
  }
}

function reminderDue(state, nowMs) {
  // 首次提醒总是到期；之后每 10 分钟一次，最多 3 次
  if (!state) return true
  return state.count < MAX_REMINDERS && (nowMs - state.lastAt) >= REMINDER_INTERVAL_MS
}

function fireReminder(titles) {
  beep()
  if (navigator.vibrate) navigator.vibrate([200, 100, 200])
  if (window.Notification && Notification.permission === 'granted') {
    try {
      new Notification('MHub 待审批提醒', {
        body: titles.join('、'),
        icon: '/mhub/static/icon.svg',
      })
    } catch (e) {}
  }
}

function scheduleReloadOnce() {
  if (reloadTimer) return
  reloadTimer = setTimeout(() => location.reload(), 1500)
}

async function checkApprovals() {
  try {
    const res = await fetch('/mhub/api/approvals', { cache: 'no-store' })
    const list = await res.json()
    const pending = list.filter(a => a.status === 'pending')
    const pendingIds = new Set(pending.map(a => a.id))
    let changed = false
    // 已批准/驳回/执行（或消失）的审批：停止提醒并清理状态
    for (const id of Object.keys(reminderState)) {
      if (!pendingIds.has(id)) {
        delete reminderState[id]
        changed = true
      }
    }
    const now = Date.now()
    const dueTitles = []
    let hasFirstReminder = false
    for (const a of pending) {
      const state = reminderState[a.id]
      if (!reminderDue(state, now)) continue
      if (state) {
        state.count += 1
        state.lastAt = now
      } else {
        reminderState[a.id] = { count: 1, lastAt: now }
        hasFirstReminder = true
      }
      dueTitles.push(a.title)
      changed = true
    }
    const persisted = changed ? saveReminderState() : false
    if (dueTitles.length > 0) {
      fireReminder(dueTitles)
      // 沿用原行为：首次提醒（新 pending）后刷新列表；重复提醒不刷新页面。
      // 持久化失败时不刷新，避免隐私模式下来回重载。
      if (hasFirstReminder && persisted) scheduleReloadOnce()
    }
  } catch (e) {
    // 网络异常时静默，下一轮重试
  }
}

function setSoundStatus(text) {
  const el = document.getElementById('sound-status')
  if (!el) return
  const enabled = String(text || '').includes('已开启')
  el.textContent = enabled ? '🔔' : '🔕'
  el.title = enabled ? '声音提醒：已开启' : '声音提醒：已关闭'
  el.setAttribute('aria-label', el.title)
}

function startApprovalPolling() {
  if (approvalPollTimer) return
  approvalPollTimer = setInterval(checkApprovals, APPROVAL_POLL_MS)
}

function stopApprovalPolling() {
  if (approvalPollTimer) {
    clearInterval(approvalPollTimer)
    approvalPollTimer = null
  }
}

async function unlockAudio() {
  if (soundUnlocked) return true
  try {
    if (!audioCtx) {
      const Ctor = window.AudioContext || window.webkitAudioContext
      if (!Ctor) return false
      audioCtx = new Ctor()
    }
    if (audioCtx.state !== 'running') {
      try { await audioCtx.resume() } catch (e) {}
    }
    // 浏览器自动播放策略下，无用户手势时 resume 后仍可能是 suspended
    if (audioCtx.state !== 'running') return false
    soundUnlocked = true
    try { localStorage.setItem(SOUND_STORAGE_KEY, '1') } catch (e) {}
    setSoundStatus('🔔 声音提醒：已开启')
    // 立即检查一次待审批：提醒次数由 localStorage 持久化状态决定，刷新不会重置
    checkApprovals()
    startApprovalPolling()
    return true
  } catch (e) {
    return false
  }
}

function armFirstInteraction() {
  if (interactionArmed || soundUnlocked) return
  interactionArmed = true
  const events = ['click', 'touchstart', 'keydown', 'scroll']
  const onFirst = () => {
    events.forEach((name) => window.removeEventListener(name, onFirst, true))
    interactionArmed = false
    unlockAudio().then((ok) => {
      // 极少数环境需要更晚的交互才能解锁：继续静默等待，绝不弹窗
      if (!ok) armFirstInteraction()
    })
  }
  events.forEach((name) =>
    window.addEventListener(name, onFirst, { once: true, capture: true, passive: true }))
}

async function autoStartAudio() {
  // localStorage 记录"历史上开启过"；刷新后无论是否记得都先自动尝试恢复，
  // 恢复失败则静默等待首次用户操作（不弹窗、不提示、无需找按钮）。
  try { localStorage.getItem(SOUND_STORAGE_KEY) } catch (e) {}
  const ok = await unlockAudio()
  if (!ok) armFirstInteraction()
}

// 页面加载即自动尝试；被浏览器拦截时静默等待首次交互
if (document.readyState === 'complete') {
  autoStartAudio()
} else {
  window.addEventListener('load', autoStartAudio, { once: true })
}

// 切后台暂停审批轮询，回前台立即恢复
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopApprovalPolling()
  } else if (soundUnlocked) {
    checkApprovals()
    startApprovalPolling()
  }
})

// ---------------- 项目路线图 · 双线任务树（数据来自 /api/tasks/lines） ----------------
const TASK_STAGE_META = [
  { key: 'research', label: '研究' },
  { key: 'deploy', label: '部署' },
  { key: 'trade', label: '交易' },
  { key: 'position', label: '持仓' },
  { key: 'review', label: '复盘' },
  { key: 'uncategorized', label: '未分组' },
]
const TASK_LINES = [
  {
    key: 'engineering',
    containerId: 'task-tree-engineering',
    bootstrapId: 'task-tree-bootstrap-engineering',
    progressId: 'line-progress-engineering',
    bodyId: 'task-tree-body-engineering',
    foldButtonId: 'tree-fold-engineering',
    statePrefix: 'line:engineering',
    emptyText: '暂无工程线任务',
  },
  {
    key: 'trading',
    containerId: 'task-tree-trading',
    bootstrapId: 'task-tree-bootstrap-trading',
    progressId: 'line-progress-trading',
    bodyId: 'task-tree-body-trading',
    foldButtonId: 'tree-fold-trading',
    statePrefix: 'line:trading',
    emptyText: '暂无交易线任务',
  },
]
const TASK_SOURCE_META = {
  boss: { icon: '👤', label: '老板' },
  agent: { icon: '🤖', label: '阿量' },
  system: { icon: '⚙️', label: '系统' },
}
const TASK_STATUS_META = {
  open: { icon: '⬜', label: '待受理' },
  in_progress: { icon: '🔄', label: '执行中' },
  review: { icon: '👀', label: '待确认' },
  revision: { icon: '✏️', label: '修改中' },
  approval: { icon: '📋', label: '待审批' },
  done: { icon: '✅', label: '已完成' },
  cancelled: { icon: '🚫', label: '已取消' },
  todo: { icon: '⬜', label: '待办' },
  doing: { icon: '🔄', label: '进行中' },
  failed: { icon: '❌', label: '失败' },
  blocked: { icon: '⛔', label: '阻断' },
}
const TASK_TREE_STATE_KEY = 'mhub_task_tree_state_v2_lines'
const TASK_TREE_POLL_MS = 10000
let taskTreeTimer = null
const taskTreePayloads = {}
let taskTreeExpandedState = loadTaskTreeState()

function loadTaskTreeState() {
  try {
    const raw = localStorage.getItem(TASK_TREE_STATE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (e) {
    return {}
  }
}

function saveTaskTreeState(key, open) {
  taskTreeExpandedState[key] = open
  try {
    localStorage.setItem(TASK_TREE_STATE_KEY, JSON.stringify(taskTreeExpandedState))
  } catch (e) {}
}

function doneCount(tasks) {
  return tasks.filter(function (task) { return task && task.status === 'done' }).length
}

function allTreeTasks(groups) {
  const tasks = []
  for (const stage of TASK_STAGE_META) {
    const items = Array.isArray(groups[stage.key]) ? groups[stage.key] : []
    for (const task of items) tasks.push(task)
  }
  return tasks
}

function truncateResult(value, maxLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > maxLength ? text.slice(0, maxLength) + '…' : text
}

function addTreeProgress(summary, done, total) {
  const wrap = document.createElement('span')
  wrap.className = 'tree-progress-wrap'
  const percent = total > 0 ? Math.round(done * 100 / total) : 0
  const text = document.createElement('span')
  text.className = 'tree-progress'
  text.textContent = done + '/' + total + ' · ' + percent + '%'
  const bar = document.createElement('span')
  bar.className = 'tree-progress-bar'
  const fill = document.createElement('span')
  fill.className = 'tree-progress-fill'
  fill.style.width = percent + '%'
  bar.append(fill)
  wrap.append(text, bar)
  summary.append(wrap)
}

function bindTreeToggle(details, key, defaultOpen) {
  details.open = Object.prototype.hasOwnProperty.call(taskTreeExpandedState, key)
    ? taskTreeExpandedState[key] === true
    : defaultOpen
  details.addEventListener('toggle', function () {
    saveTaskTreeState(key, details.open)
  })
}

const TASK_FOLD_STATE_KEY = 'mhub_task_tree_fold_v1'

function loadTaskFoldState() {
  try {
    const raw = localStorage.getItem(TASK_FOLD_STATE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (e) {
    return {}
  }
}

function bindTaskTreeFold(line) {
  const body = document.getElementById(line.bodyId)
  const button = document.getElementById(line.foldButtonId)
  if (!body || !button) return
  const storage = loadTaskFoldState()
  let collapsed = storage[line.key] === true
  const apply = (value, persist) => {
    body.hidden = value
    button.textContent = value ? '展开任务树' : '收起任务树'
    button.setAttribute('aria-expanded', value ? 'false' : 'true')
    if (persist) {
      storage[line.key] = value
      try { localStorage.setItem(TASK_FOLD_STATE_KEY, JSON.stringify(storage)) } catch (e) {}
    }
  }
  apply(collapsed, false)
  button.addEventListener('click', () => {
    collapsed = !collapsed
    apply(collapsed, true)
  })
}

function renderTreeTaskRow(task) {
  const row = document.createElement('div')
  row.className = 'tree-task'
  row.dataset.taskId = task.id || ''
  row.dataset.status = task.status || 'todo'
  if (task.status === 'doing' || task.status === 'in_progress') {
    const doingDot = document.createElement('span')
    doingDot.className = 'tree-doing-dot'
    doingDot.title = '执行中'
    row.append(doingDot)
  }
  const statusMeta = TASK_STATUS_META[task.status] || TASK_STATUS_META.todo
  const status = document.createElement('span')
  status.className = 'tree-task-status'
  status.dataset.s = task.status || 'todo'
  status.textContent = statusMeta.icon + ' ' + statusMeta.label
  const title = document.createElement('span')
  title.className = 'tree-task-title'
  title.textContent = task.title || task.id || '未命名任务'
  const sourceMeta = TASK_SOURCE_META[task.source] || TASK_SOURCE_META.agent
  const source = document.createElement('span')
  source.className = 'tree-task-source'
  source.textContent = sourceMeta.icon + ' ' + sourceMeta.label + '安排'
  row.append(status, title, source)
  if (Number(task.needs_approval) === 1) {
    const lock = document.createElement('span')
    lock.className = 'tree-task-lock'
    lock.textContent = '🔒'
    lock.title = '需要审批'
    row.append(lock)
  }
  const resultText = task.status === 'done' ? truncateResult(task.result, 120) : ''
  if (resultText) {
    const result = document.createElement('div')
    result.className = 'tree-task-result'
    result.textContent = '结果：' + resultText
    result.title = String(task.result || '')
    row.append(result)
  }
  return row
}

function appendParentGroups(container, stageKey, tasks, byId, line) {
  const parentGroups = new Map()
  for (const task of tasks) {
    const parentId = task && task.parent_id ? String(task.parent_id) : ''
    if (!parentId) continue
    if (!parentGroups.has(parentId)) parentGroups.set(parentId, [])
    parentGroups.get(parentId).push(task)
  }
  for (const [parentId, childTasks] of parentGroups) {
    const parentTask = byId.get(parentId)
    const parentTitle = parentTask && parentTask.title ? parentTask.title : parentId
    const details = document.createElement('details')
    details.className = 'tree-parent'
    const summary = document.createElement('summary')
    const title = document.createElement('span')
    title.className = 'tree-parent-title'
    title.textContent = '📁 ' + parentTitle
    summary.append(title)
    addTreeProgress(summary, doneCount(childTasks), childTasks.length)
    bindTreeToggle(details, line.key + ':parent:' + stageKey + ':' + parentId, false)
    details.append(summary)
    const body = document.createElement('div')
    body.className = 'tree-parent-body'
    for (const task of childTasks) body.append(renderTreeTaskRow(task))
    details.append(body)
    container.append(details)
  }
}

function updateLineProgress(line, groups) {
  const progress = document.getElementById(line.progressId)
  if (!progress) return
  const tasks = allTreeTasks(groups)
  const done = doneCount(tasks)
  const total = tasks.length
  const percent = total > 0 ? Math.round(done * 100 / total) : 0
  const text = progress.querySelector('.line-progress-text')
  const fill = progress.querySelector('.line-progress-bar i')
  if (text) text.textContent = done + '/' + total + ' · ' + percent + '%'
  if (fill) fill.style.width = percent + '%'
}

function renderTaskTree(groups, line) {
  const root = document.getElementById(line.containerId)
  if (!root) return
  root.replaceChildren()
  const tasks = allTreeTasks(groups)
  const byId = new Map(tasks.filter(function (task) { return task && task.id }).map(function (task) { return [task.id, task] }))

  TASK_STAGE_META.forEach(function (stage, index) {
    const stageTasks = Array.isArray(groups[stage.key]) ? groups[stage.key] : []
    const details = document.createElement('details')
    details.className = 'tree-stage'
    const summary = document.createElement('summary')
    const title = document.createElement('span')
    title.className = 'tree-stage-title'
    title.textContent = stage.label
    summary.append(title)
    addTreeProgress(summary, doneCount(stageTasks), stageTasks.length)
    bindTreeToggle(details, line.key + ':stage:' + stage.key, index === 0)
    details.append(summary)

    const body = document.createElement('div')
    body.className = 'tree-stage-body'
    for (const task of stageTasks.filter(function (task) { return !task || !task.parent_id })) {
      body.append(renderTreeTaskRow(task))
    }
    appendParentGroups(body, stage.key, stageTasks, byId, line)
    if (stageTasks.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'tree-empty'
      empty.textContent = '暂无任务'
      body.append(empty)
    }
    details.append(body)
    root.append(details)
  })
  updateLineProgress(line, groups)
}

async function refreshTaskTrees() {
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks/lines', { cache: 'no-store' })
    const data = await res.json()
    if (!data || typeof data !== 'object') return
    for (const line of TASK_LINES) {
      const groups = data[line.key]
      if (!groups || typeof groups !== 'object') continue
      const payload = JSON.stringify(groups)
      if (payload === taskTreePayloads[line.key]) continue
      taskTreePayloads[line.key] = payload
      renderTaskTree(groups, line)
    }
  } catch (e) {
    for (const line of TASK_LINES) {
      if (taskTreePayloads[line.key]) continue
      const root = document.getElementById(line.containerId)
      if (root) root.textContent = '任务树加载失败，稍后重试。'
    }
  }
}

function applyTaskTreeBootstrap(line) {
  const el = document.getElementById(line.bootstrapId)
  if (!el) return false
  try {
    const groups = JSON.parse(el.textContent || '{}')
    if (!groups || typeof groups !== 'object') return false
    taskTreePayloads[line.key] = JSON.stringify(groups)
    renderTaskTree(groups, line)
    return true
  } catch (e) {
    return false
  }
}

if (document.getElementById('task-tree-engineering') || document.getElementById('task-tree-trading')) {
  TASK_LINES.forEach(applyTaskTreeBootstrap)
  TASK_LINES.forEach(bindTaskTreeFold)
  void refreshTaskTrees()
  taskTreeTimer = setInterval(refreshTaskTrees, TASK_TREE_POLL_MS)
}

// ---------------- 用户任务 / Mplan 需求受理 ----------------
const MP_STATUS_META = {
  draft: { label: '待补充', cls: 'pending', icon: '✍️' },
  clarifying: { label: '待补充', cls: 'pending', icon: '✍️' },
  awaiting: { label: '待复盘', cls: 'waiting', icon: '🔍' },
  dispatching: { label: '发布中', cls: 'dispatching', icon: '🚀' },
  reviewing: { label: '待审核', cls: 'reviewing', icon: '👀' },
  approved: { label: '审核通过', cls: 'approved', icon: '👍' },
  rejected: { label: '已驳回', cls: 'rejected', icon: '🚫' },
  revision: { label: '修改中', cls: 'revision', icon: '✏️' },
  executing: { label: '执行中', cls: 'executing', icon: '⚙️' },
  done: { label: '已完成', cls: 'confirmed', icon: '✅' },
  confirmed: { label: '已确认', cls: 'confirmed', icon: '✅' },
  task_created: { label: '已确认', cls: 'confirmed', icon: '✅' },
  archived: { label: '已归档', cls: 'archived', icon: '📦' },
}
const MP_KIND_LABEL = { global: '全局任务', temp: '临时任务' }
const MP_PRIORITY_LABEL = { high: '高', medium: '中', low: '低' }
let mpPlans = []
let mpActivePlan = null

function mpEsc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function mpApiUrl(path) {
  return apiBaseUrl() + path
}

async function mpJson(path, options) {
  const res = await fetch(mpApiUrl(path), Object.assign({ cache: 'no-store' }, options || {}))
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
  return data
}

function mpStatusMeta(status) {
  return MP_STATUS_META[status] || MP_STATUS_META.draft
}

function mpCurrentDateTime() {
  const d = new Date()
  return '今天 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

function mpShowToast(message) {
  const toast = document.getElementById('mp-toast')
  if (!toast) return
  toast.textContent = message
  toast.classList.add('is-visible')
  if (mpToastTimer) clearTimeout(mpToastTimer)
  mpToastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2600)
}
let mpToastTimer = null

function mpBadge(plan) {
  const meta = mpStatusMeta(plan.status)
  return '<span class="mp-badge mp-badge-' + meta.cls + '">' + meta.icon + ' ' + meta.label + '</span>'
}

function mpRenderCard(plan) {
  const meta = mpStatusMeta(plan.status)
  const questions = Array.isArray(plan.need_more) ? plan.need_more : []
  let actions = ''
  if (['draft', 'clarifying', 'revision'].includes(plan.status)) {
    actions = `<button class="mp-btn mp-btn-ghost mp-btn-sm" type="button" data-mp-open="${mpEsc(plan.id)}">继续补充</button>`
  } else if (plan.status === 'awaiting') {
    actions = '<span class="mp-wait-note">⏳ 待阿量复盘</span>'
  } else if (plan.status === 'dispatching') {
    actions = '<span class="mp-wait-note">🚀 发布中…</span>'
  } else if (plan.status === 'reviewing') {
    actions = `<button class="mp-btn mp-btn-primary mp-btn-sm" type="button" data-mp-open="${mpEsc(plan.id)}">老板审核</button>`
  } else {
    actions = `<button class="mp-btn mp-btn-ghost mp-btn-sm" type="button" data-mp-open="${mpEsc(plan.id)}">查看详情</button>`
  }
  return `
    <article class="mp-card status-${meta.cls}" data-plan-id="${mpEsc(plan.id)}">
      <div class="mp-card-top">
        <span class="mp-card-id">${mpEsc(plan.id)}</span>
        ${mpBadge(plan)}
        <span class="mp-card-time">${mpEsc(plan.created_at || '')}</span>
      </div>
      <h3 class="mp-card-title">${mpEsc(plan.title || '待阿量整理')}</h3>
      <p class="mp-card-desc">${mpEsc(plan.description || plan.raw_text || '暂无描述')}</p>
      <div class="mp-card-meta">
        ${plan.task_code ? `<span class="mp-chip">任务 ${mpEsc(plan.task_code)}</span>` : ''}
        <span class="mp-chip">分类 ${mpEsc(MP_KIND_LABEL[plan.kind] || plan.kind || '待定')}</span>
        <span class="mp-chip">优先级 ${mpEsc(MP_PRIORITY_LABEL[plan.priority] || plan.priority || '待定')}</span>
      </div>
      ${questions.length && !['awaiting', 'reviewing', 'executing'].includes(plan.status) ? `<div class="mp-question">待补充：${mpEsc(questions[0])}</div>` : ''}
      <div class="mp-card-actions">${actions}</div>
    </article>
  `
}

function mpRenderList() {
  const list = document.getElementById('mp-list')
  const count = document.getElementById('mp-count')
  if (!list) return
  if (!mpPlans.length) {
    list.innerHTML = '<p class="muted small mp-empty">暂无需求单，点右上角「发布需求」提交给阿量。</p>'
  } else {
    list.innerHTML = mpPlans.map(mpRenderCard).join('')
  }
  if (count) count.textContent = mpPlans.length + ' 条'
}

function mpFindPlan(id) {
  return mpPlans.find((plan) => plan.id === id) || null
}

function mpUpdatePlan(plan) {
  const index = mpPlans.findIndex((item) => item.id === plan.id)
  if (index >= 0) mpPlans.splice(index, 1, plan)
  else mpPlans.unshift(plan)
  mpRenderList()
}

function mpShowView(name) {
  const views = { form: 'mp-view-form', loading: 'mp-view-loading', result: 'mp-view-result', detail: 'mp-view-user-detail' }
  Object.values(views).forEach((id) => {
    const el = document.getElementById(id)
    if (el) el.hidden = true
  })
  const target = document.getElementById(views[name])
  if (target) target.hidden = false
  const panel = document.querySelector('#mp-modal .mp-modal-panel')
  if (panel) {
    panel.scrollTop = 0
    panel.classList.toggle('is-ut-detail', name === 'detail')
  }
}

function mpOpenModal() {
  const modal = document.getElementById('mp-modal')
  if (!modal) return
  modal.hidden = false
  document.body.style.overflow = 'hidden'
}

function mpCloseModal() {
  const modal = document.getElementById('mp-modal')
  if (!modal) return
  modal.hidden = true
  document.body.style.overflow = ''
  const panel = document.querySelector('#mp-modal .mp-modal-panel')
  if (panel) panel.classList.remove('is-ut-detail')
  mpActivePlan = null
}

function mpSetTitle(text) {
  const title = document.getElementById('mp-modal-title')
  if (title) title.textContent = text
}

function mpOpenForm() {
  const form = document.getElementById('mp-form')
  if (!form) return
  form.reset()
  document.getElementById('mp-f-priority').value = '中'
  document.getElementById('mp-title-error').classList.remove('is-visible')
  mpActivePlan = null
  mpSetTitle('发布需求')
  mpShowView('form')
  mpOpenModal()
  setTimeout(() => document.getElementById('mp-f-title').focus(), 80)
}

function mpOpenPlan(plan) {
  if (!plan) return
  mpActivePlan = plan
  const titleMap = { awaiting: '等待阿量复盘', reviewing: '老板审核', dispatching: '发布中', executing: '需求执行中', done: '需求已完成', rejected: '需求已驳回', revision: '修改中' }
  mpSetTitle(titleMap[plan.status] || (['clarifying', 'draft'].includes(plan.status) ? '补充需求' : '需求单详情'))
  mpRenderResult(plan)
  mpOpenModal()
}

function mpQuestionsFor(title, description, acceptance) {
  const questions = []
  if (!String(acceptance || '').trim()) {
    questions.push('验收标准：怎样算完成？请给出可检查的结果或指标。')
  }
  if (String(description || '').trim().length < 10) {
    questions.push('使用场景：这个需求要解决什么问题？希望什么时候使用？')
  }
  return questions
}

function mpKindForType(type) {
  return (type === '优化' || type === '修复') ? 'temp' : 'global'
}

function mpPriorityForLabel(priority) {
  return priority === '高' ? 'high' : (priority === '低' ? 'low' : 'medium')
}

function mpEvaluation(needMore, hasSupplement) {
  if (!needMore.length) return hasSupplement ? '完整度 91%：补充信息已收到，可以进入复盘。' : '完整度 93%：需求目标与验收标准清晰，可以进入复盘。'
  return '完整度 ' + Math.max(45, 96 - needMore.length * 24) + '%：还缺 ' + needMore.length + ' 项关键信息，补充后即可进入确认。'
}

function mpScore(plan) {
  const match = String(plan.evaluation || '').match(/(\d+)%/)
  if (match) return Math.max(5, Math.min(100, Number(match[1])))
  const questions = Array.isArray(plan.need_more) ? plan.need_more : []
  return questions.length ? 58 : 92
}

function mpRenderResult(plan) {
  const view = document.getElementById('mp-view-result')
  if (!view) return
  const meta = mpStatusMeta(plan.status)
  const questions = Array.isArray(plan.need_more) ? plan.need_more : []
  const score = mpScore(plan)
  const kindLabel = MP_KIND_LABEL[plan.kind] || plan.kind || '待定'
  const priorityLabel = MP_PRIORITY_LABEL[plan.priority] || plan.priority || '待定'
  const classificationReason = plan.kind === 'temp'
    ? '一次性调整，验收完成后可清理，建议作为临时任务。'
    : '功能或长期需求可能产生后续依赖，建议作为全局任务追踪。'
  const canSupplement = ['draft', 'clarifying', 'revision'].includes(plan.status)

  let actionHtml = ''
  if (canSupplement) {
    const isRevision = plan.status === 'revision'
    const needTitle = isRevision ? '✍️ 补充修改内容并重新复盘' : `✍️ 需要补充 ${questions.length} 项信息`
    const needList = questions.length
      ? `<ul class="mp-need-list">${questions.map((q) => `<li>${mpEsc(q)}</li>`).join('')}</ul>`
      : ''
    actionHtml = `
      <div class="mp-need">
        <div class="mp-need-title">${needTitle}</div>
        ${needList}
        <label class="mp-need-label" for="mp-supplement">${isRevision ? '修改/补充说明' : '补充说明'}</label>
        <textarea class="mp-textarea" id="mp-supplement" rows="3" placeholder="${isRevision ? '说明需要调整的内容，提交后阿量会重新整理并进入待复盘…' : '补充验收标准、使用场景或边界条件…'}"></textarea>
        <div class="mp-actions" style="margin-top:9px">
          <button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">稍后补充</button>
          <button class="mp-btn mp-btn-primary" type="button" data-mp-action="supplement">${isRevision ? '提交补充并重新复盘' : '提交补充'}</button>
        </div>
      </div>`
  } else if (plan.status === 'awaiting') {
    actionHtml = `
      <div class="mp-banner"><strong>等待阿量复盘检查</strong><br>阿量会检查需求完整性；通过后自动进入发布流程，无需老板操作。</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else if (plan.status === 'dispatching') {
    actionHtml = `
      <div class="mp-banner"><strong>正在发布任务…</strong><br>阿量正在创建正式任务，发布后进入老板审核。</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else if (plan.status === 'reviewing') {
    actionHtml = `
      <div class="mp-banner"><strong>任务已发布，等待老板审核</strong><br>${plan.task_code ? '任务编号：' + mpEsc(plan.task_code) : ''} 审核通过后任务进入执行。</div>
      <label class="mp-need-label" for="mp-decision-note" style="margin-top:10px">审核备注（可选）</label>
      <textarea class="mp-textarea" id="mp-decision-note" rows="2" placeholder="填写驳回/修改原因，同意可留空"></textarea>
      <div class="mp-need" id="mp-revision-box" hidden style="margin-top:10px">
        <label class="mp-need-label" for="mp-revision-input">修改内容（提交后退回修改）</label>
        <textarea class="mp-textarea" id="mp-revision-input" rows="3" placeholder="说明需要修改什么，提交后会进入“修改中”"></textarea>
        <div class="mp-actions" style="margin-top:9px">
          <button class="mp-btn mp-btn-ghost" type="button" data-mp-action="cancel-revision">取消</button>
          <button class="mp-btn mp-btn-primary" type="button" data-mp-action="submit-revision">提交修改</button>
        </div>
      </div>
      <div class="mp-result-actions">
        <button class="mp-btn mp-btn-danger" type="button" data-mp-action="decide-rejected">驳回</button>
        <button class="mp-btn mp-btn-ghost" type="button" data-mp-action="open-revision">修改</button>
        <button class="mp-btn mp-btn-green" type="button" data-mp-action="decide-approved">同意</button>
      </div>`
  } else if (plan.status === 'executing') {
    actionHtml = `
      <div class="mp-banner"><strong>任务执行中</strong><br>${plan.task_code ? '任务编号：' + mpEsc(plan.task_code) : ''} 任务完成后需求单自动闭环。</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else if (plan.status === 'done' || plan.status === 'confirmed' || plan.status === 'task_created') {
    actionHtml = `
      <div class="mp-banner">✅ <strong>需求已完成</strong><br>${plan.task_code ? '任务编号：' + mpEsc(plan.task_code) : ''} 整个 Mplan 流程已闭环。</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else if (plan.status === 'rejected') {
    actionHtml = `
      <div class="mp-banner mp-banner-rejected">🚫 <strong>需求已驳回</strong><br>对应任务已取消，如需继续请重新提交需求。</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else if (plan.status === 'revision') {
    actionHtml = `
      <div class="mp-banner mp-banner-revision">✏️ <strong>需求处于修改中</strong><br>${questions.length ? '请补充说明后重新提交复盘。' : '等待阿量/老板补充修改。'}</div>
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  } else {
    actionHtml = `
      <div class="mp-result-actions"><button class="mp-btn mp-btn-ghost" type="button" data-mp-action="close">关闭</button></div>`
  }

  view.innerHTML = `
    <div class="mp-result-top">
      <span class="mp-card-id">${mpEsc(plan.id)}</span>
      ${mpBadge(plan)}
      <span class="mp-card-time">${mpEsc(plan.confirmed_at || plan.created_at || '')}</span>
    </div>
    <h3 class="mp-result-title">${mpEsc(plan.title || '待整理需求')}</h3>
    <div class="mp-ai-block">
      <div class="mp-ai-label">🤖 阿量复述</div>
      <p>${mpEsc(plan.restatement || ('我理解你要「' + (plan.title || '这个需求') + '」。'))}</p>
      <div class="mp-summary-grid">
        <div class="mp-summary-cell"><span>来源</span><b>用户 · 老板</b></div>
        <div class="mp-summary-cell"><span>分类建议</span><b>${mpEsc(kindLabel)}</b></div>
        <div class="mp-summary-cell"><span>优先级</span><b>${mpEsc(priorityLabel)}</b></div>
        <div class="mp-summary-cell"><span>验收标准</span><b>${mpEsc(plan.acceptance || '待补充')}</b></div>
        ${plan.task_code ? `<div class="mp-summary-cell"><span>关联任务</span><b>${mpEsc(plan.task_code)}</b></div>` : ''}
      </div>
    </div>
    <div class="mp-eval">
      <div class="mp-eval-row">
        <span>信息完整度</span>
        <span class="mp-eval-bar"><i class="mp-eval-fill" style="width:${score}%"></i></span>
        <span class="mp-eval-score">${score}%</span>
      </div>
      <p>${mpEsc(plan.evaluation || mpEvaluation(questions, Boolean(plan.acceptance)))}</p>
    </div>
    <div class="mp-classify">
      <div><span>阿量分类建议</span><b>${mpEsc(kindLabel)}</b></div>
      <p>${mpEsc(classificationReason)}</p>
    </div>
    ${actionHtml}
  `
  const titleMap = { awaiting: '等待阿量复盘', reviewing: '老板审核', dispatching: '发布中', executing: '需求执行中', done: '需求已完成', rejected: '需求已驳回', revision: '修改中' }
  mpSetTitle(titleMap[plan.status] || (canSupplement ? '补充需求' : '需求单详情'))
  mpShowView('result')
}

async function mpRefreshPlans() {
  try {
    const res = await fetch(mpApiUrl('/api/mplan'), { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data)) return
    mpPlans = data
    mpRenderList()
  } catch (e) {}
}

async function mpParsePlan(planId, fields, needMore) {
  const data = await mpJson('/api/mplan/' + encodeURIComponent(planId) + '/parse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, fields, { need_more: needMore })),
  })
  return data.plan
}

async function mpSubmitForm(event) {
  event.preventDefault()
  const title = document.getElementById('mp-f-title').value.trim()
  const error = document.getElementById('mp-title-error')
  if (!title) {
    error.classList.add('is-visible')
    document.getElementById('mp-f-title').focus()
    return
  }
  error.classList.remove('is-visible')
  const description = document.getElementById('mp-f-desc').value.trim()
  const type = document.getElementById('mp-f-type').value
  const priorityLabel = document.getElementById('mp-f-priority').value
  const acceptance = document.getElementById('mp-f-acceptance').value.trim()
  const kind = mpKindForType(type)
  const priority = mpPriorityForLabel(priorityLabel)
  const needMore = mpQuestionsFor(title, description, acceptance)
  const rawText = [
    title,
    '需求类型：' + type,
    '优先级：' + priorityLabel,
    '描述：' + (description || '未填写'),
    '验收标准：' + (acceptance || '未填写'),
  ].join('\n')

  mpShowView('loading')
  mpSetTitle('阿量整理中')
  try {
    const created = await mpJson('/api/mplan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text: rawText, source: 'boss' }),
    })
    const planId = created.id
    const plan = await mpParsePlan(planId, {
      restatement: '我理解你要「' + title + '」：' + (description || '暂无详细描述') + '。类型：' + type + '；优先级：' + priorityLabel + '；验收标准：' + (acceptance || '待补充'),
      title,
      description,
      kind,
      priority,
      acceptance,
      evaluation: mpEvaluation(needMore, false),
    }, needMore)
    mpUpdatePlan(plan)
    mpActivePlan = plan
    mpRenderResult(plan)
  } catch (err) {
    mpShowView('form')
    mpShowToast('提交失败：' + (err && err.message ? err.message : err))
  }
}

async function mpSubmitSupplement() {
  if (!mpActivePlan) return
  const input = document.getElementById('mp-supplement')
  const text = input ? input.value.trim() : ''
  if (!text) {
    mpShowToast('请先填写补充说明。')
    if (input) input.focus()
    return
  }
  mpShowView('loading')
  mpSetTitle('阿量重新整理中')
  try {
    await mpJson('/api/mplan/' + encodeURIComponent(mpActivePlan.id) + '/supplement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text: text }),
    })
    const acceptance = mpActivePlan.acceptance || text
    const plan = await mpParsePlan(mpActivePlan.id, {
      restatement: mpActivePlan.restatement || ('我理解你要「' + (mpActivePlan.title || '这个需求') + '」。'),
      title: mpActivePlan.title || '',
      description: mpActivePlan.description || '',
      kind: mpActivePlan.kind || 'global',
      priority: mpActivePlan.priority || 'medium',
      acceptance,
      evaluation: mpEvaluation([], true),
    }, [])
    mpUpdatePlan(plan)
    mpActivePlan = plan
    mpRenderResult(plan)
    mpShowToast('补充已收到，需求进入待复盘。')
  } catch (err) {
    mpShowView('result')
    mpShowToast('补充失败：' + (err && err.message ? err.message : err))
  }
}

async function mpSubmitRevision() {
  const input = document.getElementById('mp-revision-input')
  const text = input ? input.value.trim() : ''
  if (!text) {
    mpShowToast('请先填写修改内容。')
    if (input) input.focus()
    return
  }
  await mpDecideActive('revision', text)
}

async function mpDecideActive(decision, noteOverride) {
  if (!mpActivePlan) return
  const noteEl = document.getElementById('mp-decision-note')
  const note = typeof noteOverride === 'string'
    ? noteOverride.trim()
    : (noteEl ? noteEl.value.trim() : '')
  if (decision === 'revision' && !note) {
    mpShowToast('请先填写修改内容。')
    const input = document.getElementById('mp-revision-input')
    if (input) input.focus()
    return
  }
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(mpActivePlan.id) + '/decide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, note }),
    })
    const task = result.task || {}
    mpShowToast('审核已提交：' + (decision === 'approved' ? '同意' : decision === 'rejected' ? '驳回' : '退回修改') + (task.code ? '（' + task.code + '）' : ''))
    mpCloseModal()
    await mpRefreshPlans()
    await refreshBossTasks()
  } catch (err) {
    mpShowToast('审核失败：' + (err && err.message ? err.message : err))
  }
}

async function mpConfirmActive() {
  if (!mpActivePlan) return
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(mpActivePlan.id) + '/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: mpActivePlan.kind || 'global',
        title: mpActivePlan.title || '',
        description: mpActivePlan.description || '',
        acceptance: mpActivePlan.acceptance || '',
      }),
    })
    const task = result.task || {}
    mpShowToast('已确认，创建任务 ' + (task.code || task.id || ''))
    mpCloseModal()
    await mpRefreshPlans()
    await refreshBossTasks()
  } catch (err) {
    mpShowToast('确认失败：' + (err && err.message ? err.message : err))
  }
}

async function refreshBossTasks() {
  const list = document.getElementById('jk-task-list')
  if (!list) return
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks', { cache: 'no-store' })
    if (!res.ok) return
    const tasks = await res.json()
    if (!Array.isArray(tasks)) return
    const bossTasks = tasks.filter((t) => t && t.source === 'boss')
    if (!bossTasks.length) {
      list.innerHTML = '<p class="muted">暂无用户任务。</p>'
      return
    }
    list.innerHTML = bossTasks.map((task) => {
      const statusLabel = (typeof TASK_STATUS_TEXT !== 'undefined' && TASK_STATUS_TEXT[task.status]) || task.status || ''
      return `<div class="jk-task" data-task-id="${mpEsc(task.id)}" data-status="${mpEsc(task.status || '')}">
        <span class="jk-code">${mpEsc(task.code || task.id)}</span>
        <span class="jk-title">${mpEsc(task.title || '')}</span>
        <span class="jk-status" data-status="${mpEsc(task.status || '')}">${mpEsc(statusLabel)}</span>
        <span class="jk-time">${mpEsc(task.created_at || '')}</span>
      </div>`
    }).join('')
  } catch (e) {}
}

function mpInit() {
  const bootstrap = document.getElementById('mplan-bootstrap')
  if (bootstrap) {
    try {
      const seed = JSON.parse(bootstrap.textContent || '[]')
      if (Array.isArray(seed)) mpPlans = seed
    } catch (e) {}
  }
  mpRenderList()
  void mpRefreshPlans()

  const open = document.getElementById('mp-open')
  if (open) open.addEventListener('click', mpOpenForm)
  const close = document.getElementById('mp-close')
  if (close) close.addEventListener('click', mpCloseModal)
  const cancel = document.getElementById('mp-cancel')
  if (cancel) cancel.addEventListener('click', mpCloseModal)
  const form = document.getElementById('mp-form')
  if (form) form.addEventListener('submit', mpSubmitForm)
  const list = document.getElementById('mp-list')
  if (list) list.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-mp-open]')
    if (!btn) return
    mpOpenPlan(mpFindPlan(btn.getAttribute('data-mp-open')))
  })
  const result = document.getElementById('mp-view-result')
  if (result) result.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-mp-action]')
    if (!btn) return
    const action = btn.getAttribute('data-mp-action')
    if (action === 'close') mpCloseModal()
    if (action === 'supplement') mpSubmitSupplement()
    if (action === 'confirm') mpConfirmActive()
    if (action === 'decide-approved') mpDecideActive('approved')
    if (action === 'decide-rejected') mpDecideActive('rejected')
    if (action === 'open-revision') {
      const box = document.getElementById('mp-revision-box')
      if (box) {
        box.hidden = false
        const input = document.getElementById('mp-revision-input')
        if (input) input.focus()
      }
    }
    if (action === 'cancel-revision') {
      const box = document.getElementById('mp-revision-box')
      if (box) box.hidden = true
    }
    if (action === 'submit-revision') mpSubmitRevision()
  })
  const modal = document.getElementById('mp-modal')
  if (modal) modal.addEventListener('click', (event) => {
    if (event.target === modal) mpCloseModal()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modal && !modal.hidden) mpCloseModal()
  })
}

if (document.getElementById('mp-list')) {
  mpInit()
  setInterval(() => {
    void mpRefreshPlans()
    void refreshBossTasks()
  }, 10000)
}

// ---------------- 任务回收站（软删除 / 恢复 / 永久删除） ----------------
let recycleTasks = []
let recycleToastTimer = null

function taskToast(message) {
  const toast = document.getElementById('task-toast')
  if (!toast) return
  toast.textContent = message
  toast.classList.add('is-visible')
  if (recycleToastTimer) clearTimeout(recycleToastTimer)
  recycleToastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2600)
}

function recycleEsc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function recycleStatusLabel(status) {
  try {
    return (typeof TASK_STATUS_TEXT !== 'undefined' && TASK_STATUS_TEXT[status]) || status || ''
  } catch (e) {
    return status || ''
  }
}

function recycleSourceLabel(source) {
  return ({ boss: '老板', agent: '阿量', system: '系统' })[source] || source || '—'
}

function recycleDaysLeft(deletedAt) {
  const deleted = new Date(deletedAt)
  if (Number.isNaN(deleted.getTime())) return null
  const expire = deleted.getTime() + 30 * 86400000
  return Math.max(0, Math.ceil((expire - Date.now()) / 86400000))
}

function renderRecycleList() {
  const list = document.getElementById('recycle-list')
  const count = document.getElementById('recycle-count')
  if (!list) return
  if (count) count.textContent = recycleTasks.length
  if (!recycleTasks.length) {
    list.innerHTML = '<p class="muted">回收站为空，删除的任务会在这里保留 30 天。</p>'
    return
  }
  list.innerHTML = recycleTasks.map((task) => {
    const days = recycleDaysLeft(task.deleted_at)
    const daysText = days === null ? '—' : (days > 0 ? days + ' 天后自动清理' : '即将清理')
    return `<div class="recycle-item" data-recycle-id="${recycleEsc(task.id)}">
      <div class="recycle-item-main">
        <span class="jk-code">${recycleEsc(task.code || task.id)}</span>
        <span class="recycle-title">${recycleEsc(task.title || '')}</span>
        <span class="jk-status" data-status="${recycleEsc(task.status || '')}">${recycleEsc(recycleStatusLabel(task.status))}</span>
        <span class="recycle-source">${recycleEsc(recycleSourceLabel(task.source))}</span>
      </div>
      <div class="recycle-meta">删除于 ${recycleEsc(task.deleted_at || '—')} · ${daysText}</div>
      <div class="recycle-actions">
        <button class="btn-task-restore" type="button" data-recycle-action="restore" data-recycle-id="${recycleEsc(task.id)}">恢复</button>
        <button class="btn-task-purge" type="button" data-recycle-action="purge" data-recycle-id="${recycleEsc(task.id)}">永久删除</button>
      </div>
    </div>`
  }).join('')
}

async function refreshRecycleBin() {
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks/recycle', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data)) return
    recycleTasks = data
    renderRecycleList()
  } catch (e) {}
}

async function recycleAction(id, action) {
  if (!id) return
  if (action === 'purge' && !window.confirm('永久删除后不可恢复，确认继续？')) return
  try {
    const url = apiBaseUrl() + '/api/tasks/' + encodeURIComponent(id) + (action === 'restore' ? '/restore' : '/purge')
    const res = await fetch(url, { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
    taskToast(action === 'restore' ? '任务已恢复，正在刷新…' : '任务已永久删除。')
    setTimeout(() => window.location.reload(), 450)
  } catch (err) {
    taskToast('操作失败：' + (err && err.message ? err.message : err))
  }
}

async function softDeleteTask(id) {
  if (!id) return
  if (!window.confirm('删除后进入回收站，30 天后自动清理。确认删除？')) return
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks/' + encodeURIComponent(id), { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
    taskToast('任务已移入回收站，正在刷新…')
    setTimeout(() => window.location.reload(), 450)
  } catch (err) {
    taskToast('删除失败：' + (err && err.message ? err.message : err))
  }
}

function initRecycleBin() {
  const bootstrap = document.getElementById('recycle-bootstrap')
  if (bootstrap) {
    try {
      const seed = JSON.parse(bootstrap.textContent || '[]')
      if (Array.isArray(seed)) recycleTasks = seed
    } catch (e) {}
  }
  renderRecycleList()
  void refreshRecycleBin()

  document.addEventListener('click', (event) => {
    const del = event.target.closest('[data-task-delete]')
    if (del) {
      void softDeleteTask(del.getAttribute('data-task-delete'))
      return
    }
    const action = event.target.closest('[data-recycle-action]')
    if (action) {
      void recycleAction(action.getAttribute('data-recycle-id'), action.getAttribute('data-recycle-action'))
    }
  })
}

if (document.getElementById('recycle-list')) {
  initRecycleBin()
}

// ---------------- 定时任务看板（每 30 秒刷新） ----------------
let scheduledTasks = []
const SCHEDULED_STATUS_META = {
  success: { icon: '✅', label: '成功', cls: 'success' },
  failed: { icon: '❌', label: '失败', cls: 'failed' },
  running: { icon: '🔄', label: '执行中', cls: 'running' },
}

function scheduledEsc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderScheduledTasks() {
  const list = document.getElementById('scheduled-list')
  if (!list) return
  const openNames = new Set(
    Array.from(list.querySelectorAll('details[open]')).map((el) => el.dataset.scheduledName),
  )
  if (!scheduledTasks.length) {
    list.innerHTML = '<p class="muted">暂无定时任务记录。脚本/worker 执行后会在这里显示状态。</p>'
    return
  }
  list.innerHTML = scheduledTasks.map((task) => {
    const meta = SCHEDULED_STATUS_META[task.status] || { icon: '•', label: task.status || '未知', cls: 'unknown' }
    return `<details class="scheduled-item status-${meta.cls}" data-scheduled-name="${scheduledEsc(task.name)}" ${openNames.has(task.name) ? 'open' : ''}>
      <summary>
        <span class="scheduled-icon">${meta.icon}</span>
        <span class="scheduled-name">${scheduledEsc(task.name)}</span>
        <span class="scheduled-state">${meta.label}</span>
        <span class="scheduled-last">最近 ${scheduledEsc(task.last_run_at || '—')}</span>
      </summary>
      <div class="scheduled-body">
        <div class="scheduled-desc">${scheduledEsc(task.description || '无说明')}</div>
        <div class="scheduled-detail">${scheduledEsc(task.detail || '无结果摘要')}</div>
        <div class="scheduled-next">下次执行：${scheduledEsc(task.next_run_at || '未设置')}</div>
      </div>
    </details>`
  }).join('')
}

async function refreshScheduledTasks() {
  try {
    const res = await fetch(apiBaseUrl() + '/api/scheduled-tasks', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data)) return
    scheduledTasks = data
    renderScheduledTasks()
  } catch (e) {}
}

function initScheduledTasks() {
  const bootstrap = document.getElementById('scheduled-bootstrap')
  if (bootstrap) {
    try {
      const seed = JSON.parse(bootstrap.textContent || '[]')
      if (Array.isArray(seed)) scheduledTasks = seed
    } catch (e) {}
  }
  renderScheduledTasks()
  void refreshScheduledTasks()
  setInterval(refreshScheduledTasks, 30000)
}

if (document.getElementById('scheduled-list')) {
  initScheduledTasks()
}

// ---------------- 用户任务：标题 + 状态指示条 + 详情 ----------------
const UT_STEPS = [
  { key: 'published', label: '任务已发布', icon: '📝' },
  { key: 'executing', label: '正在执行', icon: '⚙️' },
  { key: 'waiting', label: '等待回复', icon: '❓' },
  { key: 'executed', label: '执行完毕', icon: '✅' },
  { key: 'reviewing', label: '待审核', icon: '👀' },
  { key: 'reviewed', label: '审核完毕', icon: '🏁' },
  { key: 'archived', label: '归档', icon: '📦' },
]
const UT_VERSION_PREFIX = 'mhub_user_task_versions_v1:'
let utPlans = []
let utTasks = []
let utActivePlan = null
let utActiveTask = null
let utModifyStage = 0
let utModifyText = ''
let utModifyRestate = ''
let utBusy = false

function utEsc(value) { return mpEsc(value) }

function utNowText() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function utTaskFor(plan) {
  if (!plan || !plan.task_id) return null
  return utTasks.find((task) => task && task.id === plan.task_id) || null
}

function utStepIndex(plan, task) {
  if (!plan) {
    if (!task) return 0
    if (task.status === 'done') return 6
    if (task.status === 'review') return 4
    if (task.status === 'revision') return 0
    if (task.status === 'in_progress' || task.status === 'doing') return 1
    if (task.status === 'approval') return 2
    return 0
  }
  const status = plan.status || ''
  if (status === 'done') return 6
  if (status === 'archived') return 6
  if (status === 'executing') {
    if (task && task.status === 'done') return 3
    if (task && task.status === 'review') return 4
    if (task && task.status === 'approval') return 2
    return 1
  }
  if (status === 'reviewing') return 4
  if (status === 'approved' || status === 'confirmed' || status === 'task_created') return 5
  if (status === 'rejected') return 5
  return 0
}

function utStepMeta(plan, index) {
  if (plan && plan.status === 'revision' && index === 0) {
    return { label: '修改中', icon: '✏️', key: 'revision' }
  }
  return UT_STEPS[index]
}

function utStripHtml(current, plan) {
  const renderItem = (index, kind) => {
    if (index < 0 || index >= UT_STEPS.length) return '<div class="ut-slot ' + kind + '"></div>'
    const step = utStepMeta(plan, index)
    const active = kind === 'active'
    const reviewActive = active && plan && plan.status === 'reviewing'
    const revisionActive = active && plan && plan.status === 'revision'
    const icon = index < current ? '✓' : step.icon
    const cls = active ? 'ut-item active' : 'ut-item adjacent ' + kind
    const item = '<div class="' + cls + (reviewActive ? ' review-active' : '') + (revisionActive ? ' revision-active' : '') + '"' + (active ? ' aria-current="step"' : '') + ' title="' + utEsc(step.label) + '">' +
      '<span class="ut-icon">' + icon + '</span><span class="ut-label">' + utEsc(step.label) + '</span></div>'
    return active ? item : '<div class="ut-slot ' + kind + '">' + item + '</div>'
  }
  return '<div class="ut-strip">' + renderItem(current - 1, 'left') + renderItem(current, 'active') + renderItem(current + 1, 'right') + '</div>'
}

function utStripRow(plan, task, extraClass) {
  const current = utStepIndex(plan, task)
  return '<div class="ut-card-strip-row ' + (extraClass || '') + '">' + utStripHtml(current, plan) + '<span class="ut-count">' + (current + 1) + '/7</span></div>'
}

function utVersionKey(plan) {
  return UT_VERSION_PREFIX + (plan && plan.id ? plan.id : 'unknown')
}

function utLoadVersions(plan) {
  try {
    const raw = localStorage.getItem(utVersionKey(plan))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    return []
  }
}

function utSaveVersions(plan, versions) {
  try { localStorage.setItem(utVersionKey(plan), JSON.stringify(versions)) } catch (e) {}
}

function utGetVersions(plan) {
  let versions = utLoadVersions(plan)
  if (!versions.length) {
    // 后端暂无独立版本表；从原始 raw_text 的“补充：”段落兜底重建版本，
    // 保证换浏览器后原始需求仍是首次发布内容，而不是最后一次补充后的文本。
    const raw = String(plan.raw_text || plan.description || '暂无原始需求内容')
    const parts = raw.split(/\n(?=补充：)/)
    const original = parts.shift() || '暂无原始需求内容'
    versions = [{
      version: 1,
      label: '原始需求',
      time: plan.created_at || utNowText(),
      content: original,
      aiRestate: plan.restatement || '',
    }]
    parts.forEach((part, index) => {
      versions.push({
        version: index + 2,
        label: 'v' + (index + 2) + ' 修改记录',
        time: '',
        content: part.replace(/^补充：/, ''),
        aiRestate: index === parts.length - 1 ? (plan.restatement || '') : '',
      })
    })
    utSaveVersions(plan, versions)
  }
  return versions
}

function utAddVersion(plan, content, aiRestate) {
  const versions = utGetVersions(plan)
  const next = versions.length + 1
  versions.push({
    version: next,
    label: 'v' + next + ' 修改记录',
    time: utNowText(),
    content: content,
    aiRestate: aiRestate,
  })
  utSaveVersions(plan, versions)
  return versions
}

function utTaskCode(plan, task) {
  if (plan && plan.task_code) return plan.task_code
  if (task && task.code) return task.code
  return '待编号'
}

function utAgentChip(plan) {
  if (!plan || !['draft', 'awaiting', 'revision'].includes(plan.status)) return ''
  let timeout = plan.agent_state === 'timeout'
  if (!timeout && plan.agent_wait_seconds == null && plan.created_at) {
    const created = Date.parse(plan.created_at)
    if (Number.isFinite(created)) timeout = (Date.now() - created) >= 10 * 60 * 1000
  }
  return timeout
    ? '<span class="ut-agent-chip timeout" title="超过 10 分钟未处理">⚠️ 待处理超时</span>'
    : '<span class="ut-agent-chip" title="等待阿量解析/复盘">⏳ 待阿量处理</span>'
}

function utCardHtml(plan, archived) {
  const task = utTaskFor(plan)
  const meta = mpStatusMeta(plan.status)
  const title = plan.title || '待阿量整理'
  const archiveBtn = plan.status === 'done' && !archived
    ? '<button class="ut-card-archive-btn" type="button" data-ut-archive="' + utEsc(plan.id) + '">归档</button>'
    : ''
  return '<article class="ut-card status-' + meta.cls + (archived ? ' is-archived' : '') + '" data-ut-plan="' + utEsc(plan.id) + '" tabindex="0" role="button" aria-label="打开用户任务：' + utEsc(title) + '">' +
    '<div class="ut-card-top"><span class="ut-card-code">' + utEsc(utTaskCode(plan, task)) + '</span><span class="ut-card-title" title="' + utEsc(title) + '">' + utEsc(title) + '</span>' + utAgentChip(plan) + archiveBtn + '<span class="ut-card-chevron">›</span></div>' +
    utStripRow(plan, task) +
    '</article>'
}

function utRenderList() {
  const list = document.getElementById('user-task-list')
  if (!list) return
  const active = utPlans.filter((plan) => plan && plan.status !== 'archived')
  const archived = utPlans.filter((plan) => plan && plan.status === 'archived')
  list.innerHTML = active.length
    ? active.map((plan) => utCardHtml(plan, false)).join('')
    : '<p class="muted small ut-empty">暂无活跃用户任务，点右上角「发布需求」提交给阿量。</p>'

  const section = document.getElementById('user-task-archive')
  const archiveList = document.getElementById('user-task-archived')
  const count = document.getElementById('ut-archived-count')
  if (!section || !archiveList) return
  if (archived.length) {
    section.hidden = false
    if (count) count.textContent = String(archived.length)
    archiveList.innerHTML = archived.map((plan) => utCardHtml(plan, true)).join('')
  } else {
    section.hidden = true
    archiveList.innerHTML = ''
    if (count) count.textContent = '0'
  }
}

async function utRefresh() {
  try {
    const [plansRes, tasksRes] = await Promise.all([
      fetch(mpApiUrl('/api/mplan'), { cache: 'no-store' }),
      fetch(apiBaseUrl() + '/api/tasks', { cache: 'no-store' }),
    ])
    if (plansRes.ok) {
      const plans = await plansRes.json()
      if (Array.isArray(plans)) utPlans = plans.filter((plan) => plan && plan.source === 'boss')
    }
    if (tasksRes.ok) {
      const tasks = await tasksRes.json()
      if (Array.isArray(tasks)) utTasks = tasks
    }
    utRenderList()
  } catch (e) {}
}

function utActiveTaskForPlan(plan) {
  utActiveTask = utTaskFor(plan)
}

function utOpenDetail(planId) {
  const plan = utPlans.find((item) => item && item.id === planId)
  if (!plan) return
  utActivePlan = plan
  utActiveTaskForPlan(plan)
  utModifyStage = 0
  utModifyText = ''
  utModifyRestate = ''
  mpSetTitle('用户任务详情')
  mpShowView('detail')
  mpOpenModal()
  utRenderDetail()
}

function utReviewHtml(plan) {
  return '<div class="ut-review">' +
    '<div class="ut-review-title">老板审核</div>' +
    '<textarea id="ut-review-note" placeholder="可填写审核备注；修改时说明需要调整什么"></textarea>' +
    '<div class="ut-review-actions">' +
    '<button class="ut-btn ut-btn-danger" type="button" data-ut-action="reject">驳回</button>' +
    '<button class="ut-btn ut-btn-ghost" type="button" data-ut-action="modify">修改</button>' +
    '<button class="ut-btn ut-btn-green" type="button" data-ut-action="approve">同意</button>' +
    '</div></div>'
}

function utModifyHtml() {
  if (utModifyStage === 1) {
    return '<div class="ut-modify">' +
      '<div class="ut-panel-kicker">修改需求 · 第一步</div>' +
      '<p class="ut-phase-sub">说明需要调整什么。原始需求不会被覆盖，确认后会生成新版本并重新发布。</p>' +
      '<textarea id="ut-modify-input" placeholder="例如：收益趋势卡片增加按策略切换，并支持导出图片…">' + utEsc(utModifyText) + '</textarea>' +
      '<div class="ut-modify-actions">' +
      '<button class="ut-btn ut-btn-ghost" type="button" data-ut-action="cancel-modify">取消</button>' +
      '<button class="ut-btn ut-btn-primary" type="button" data-ut-action="submit-modify">提交给阿量复述</button>' +
      '</div></div>'
  }
  return '<div class="ut-modify">' +
    '<div class="ut-panel-kicker">修改需求 · 第二步</div>' +
    '<div class="ut-ai-restate"><div class="ut-ai-label">🤖 阿量复述修改点</div><p>' + utEsc(utModifyRestate) + '</p></div>' +
    '<div class="ut-modify-actions">' +
    '<button class="ut-btn ut-btn-ghost" type="button" data-ut-action="back-modify">返回修改</button>' +
    '<button class="ut-btn ut-btn-green" type="button" data-ut-action="confirm-modify">确认修改并重新发布</button>' +
    '</div></div>'
}

function utPhaseHtml(plan, task, stepIndex) {
  const step = utStepMeta(plan, stepIndex)
  let note = ''
  if (plan.status === 'awaiting' || plan.status === 'clarifying' || plan.status === 'draft') note = '等待阿量复盘。复盘通过后会发布任务并进入审核。'
  else if (plan.status === 'dispatching') note = '阿量正在发布任务，发布后进入老板审核。'
  else if (plan.status === 'executing') note = '任务执行中' + (task ? '：' + (task.code || task.id) + ' · ' + (task.status || '') : '。')
  else if (plan.status === 'approved' || plan.status === 'confirmed' || plan.status === 'task_created') note = '审核已通过，任务进入执行。'
  else if (plan.status === 'rejected') note = '老板已驳回本次需求。'
  else if (plan.status === 'revision') note = '需求处于修改中，可继续补充修改内容并重新复盘。'
  else if (plan.status === 'done') note = '任务已完成，需求单闭环。'
  else if (plan.status === 'archived') note = '需求单已归档，所有信息只读保留。'
  else if (plan.status === 'reviewing') note = '阿量已完成任务，等待老板审核。'
  let actions = ''
  if (plan.status === 'reviewing') actions += utReviewHtml(plan)
  if (plan.status === 'revision') {
    const bossNote = (plan.boss_note || '').trim()
    const agentReply = (plan.agent_reply || '').trim()
    actions += '<div class="ut-reject-note"><div class="ut-review-title">老板驳回原因</div><p>' + utEsc(bossNote || '老板要求修改（未填写原因）') + '</p></div>' +
      '<div class="ut-agent-reply"><div class="ut-panel-kicker">阿量回复</div>' +
      '<textarea id="ut-agent-reply-input" placeholder="说明修改方案或回复老板…">' + utEsc(agentReply) + '</textarea>' +
      '<div class="ut-review-actions">' +
      '<button class="ut-btn ut-btn-primary" type="button" data-ut-action="save-agent-reply">保存回复</button>' +
      '<button class="ut-btn ut-btn-green" type="button" data-ut-action="resubmit" ' + (agentReply ? '' : 'disabled') + '>重新提交审核</button>' +
      '</div></div>'
  }
  if (plan.status === 'done') {
    actions += '<div class="ut-review-actions"><button class="ut-btn ut-btn-primary" type="button" data-ut-action="archive">归档需求</button></div>'
  }
  if (plan.status === 'archived') {
    actions += '<div class="ut-review-actions"><button class="ut-btn ut-btn-ghost" type="button" data-ut-action="unarchive">恢复归档</button></div>'
  }
  if (utModifyStage > 0) actions += utModifyHtml()
  return '<div class="ut-panel">' +
    '<div class="ut-panel-kicker">当前阶段</div>' +
    '<div class="ut-phase-head"><span class="ut-phase-icon">' + step.icon + '</span><div><h4>' + utEsc(step.label) + '</h4><p class="ut-phase-sub">' + utEsc(note) + '</p></div></div>' +
    '<div class="ut-info-grid">' +
    '<div class="ut-info"><span>关联任务</span><b>' + utEsc(plan.task_code || (task && (task.code || task.id)) || '尚未发布') + '</b></div>' +
    '<div class="ut-info"><span>当前版本</span><b>v' + utGetVersions(plan).length + '</b></div>' +
    '<div class="ut-info"><span>优先级</span><b>' + utEsc(MP_PRIORITY_LABEL[plan.priority] || plan.priority || '中') + '</b></div>' +
    '<div class="ut-info"><span>来源</span><b>' + utEsc(plan.source === 'boss' ? '用户 · 老板' : (plan.source || '用户')) + '</b></div>' +
    '</div>' +
    (actions || '<div class="ut-phase-note">' + utEsc(plan.evaluation || '当前阶段没有待处理操作。') + '</div>') +
    '</div>'
}

function utRenderDetail() {
  const view = document.getElementById('mp-view-user-detail')
  if (!view || !utActivePlan) return
  const plan = utActivePlan
  const task = utActiveTask || utTaskFor(plan)
  const stepIndex = utStepIndex(plan, task)
  const versions = utGetVersions(plan)
  const currentVersion = versions.length
  const original = versions[0]
  const versionHtml = versions.slice().reverse().map((version) => {
    const current = version.version === currentVersion
    return '<details class="ut-version" ' + (current ? 'open' : '') + '>' +
      '<summary><span class="ut-version-no">v' + version.version + '</span><span class="ut-version-label">' + utEsc(version.label) + '</span>' + (current ? '<span class="ut-version-time">当前</span>' : '') + '<span class="ut-version-time">' + utEsc(version.time || '') + '</span></summary>' +
      '<div class="ut-version-body"><p><b>内容：</b>' + utEsc(version.content) + '</p><p><b>阿量复述：</b>' + utEsc(version.aiRestate || '—') + '</p></div></details>'
  }).join('')

  view.innerHTML = '<div class="ut-detail-head">' +
    '<div class="ut-detail-top"><span class="ut-detail-code">' + utEsc(utTaskCode(plan, task)) + '</span>' + mpBadge(plan) + utAgentChip(plan) + '</div>' +
    '<h3 class="ut-detail-title">' + utEsc(plan.title || '待阿量整理') + '</h3>' +
    '<div class="ut-detail-meta"><span>创建于 <b>' + utEsc(plan.created_at || '—') + '</b></span><span>·</span><span>版本 <b>v' + currentVersion + '</b></span><span>·</span><span>任务编号 <b>' + utEsc(plan.task_code || '—') + '</b></span></div>' +
    '<div class="ut-detail-strip-row">' + utStripHtml(stepIndex, plan) + '<span class="ut-count">' + (stepIndex + 1) + '/7</span></div>' +
    '</div>' +
    '<div class="ut-detail-grid">' +
    '<div class="ut-detail-main">' + utPhaseHtml(plan, task, stepIndex) +
    '<div class="ut-panel"><div class="ut-panel-kicker">状态流程</div><p class="ut-phase-sub">当前第 ' + (stepIndex + 1) + ' / 7 步：' + utEsc(utStepMeta(plan, stepIndex).label) + '。状态条会自动居中显示当前阶段，左右相邻阶段仅作上下文提示。</p></div>' +
    '</div>' +
    '<aside class="ut-detail-side">' +
    '<div class="ut-panel"><div class="ut-panel-kicker">原始需求 · 永久保留</div><div class="ut-original-text">' + utEsc(original.content) + '</div>' +
    '<div class="ut-kv"><span>提出人</span><b>' + utEsc(plan.source === 'boss' ? '用户 · 老板' : (plan.source || '用户')) + '</b></div>' +
    '<div class="ut-kv"><span>验收标准</span><b>' + utEsc(plan.acceptance || '—') + '</b></div></div>' +
    '<div class="ut-panel"><div class="ut-panel-kicker">版本历史 · ' + versions.length + ' 个版本</div><div class="ut-versions">' + versionHtml + '</div></div>' +
    '</aside></div>'
}

function utSetBusy(busy) {
  utBusy = busy
  const view = document.getElementById('mp-view-user-detail')
  if (view) view.classList.toggle('ut-busy', busy)
}

async function utDecide(decision) {
  if (!utActivePlan || utBusy) return
  const noteEl = document.getElementById('ut-review-note')
  const note = noteEl ? noteEl.value.trim() : ''
  utSetBusy(true)
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(utActivePlan.id) + '/decide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: decision, note: note }),
    })
    utActivePlan = result.plan || utActivePlan
    utActiveTaskForPlan(utActivePlan)
    utModifyStage = 0
    utRenderDetail()
    void utRefresh()
    mpShowToast(decision === 'approved' ? '审核通过，任务进入执行' : '已驳回并退回修改')
  } catch (err) {
    mpShowToast('审核失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

async function utSaveAgentReply() {
  if (!utActivePlan || utBusy) return
  const input = document.getElementById('ut-agent-reply-input')
  const reply = input ? input.value.trim() : ''
  if (!reply) {
    mpShowToast('请先填写阿量回复。')
    if (input) input.focus()
    return
  }
  utSetBusy(true)
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(utActivePlan.id) + '/agent-reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reply: reply }),
    })
    utActivePlan = result.plan || utActivePlan
    utRenderDetail()
    void utRefresh()
    mpShowToast('阿量回复已保存，可以重新提交审核')
  } catch (err) {
    mpShowToast('保存回复失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

async function utResubmit() {
  if (!utActivePlan || utBusy) return
  utSetBusy(true)
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(utActivePlan.id) + '/resubmit', {
      method: 'POST',
    })
    utActivePlan = result.plan || utActivePlan
    utActiveTaskForPlan(utActivePlan)
    utRenderDetail()
    void utRefresh()
    mpShowToast('已重新提交，等待老板审核')
  } catch (err) {
    mpShowToast('重新提交失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

async function utArchivePlan(planId) {
  const id = planId || (utActivePlan && utActivePlan.id)
  if (!id || utBusy) return
  const plan = utPlans.find((item) => item && item.id === id)
  if (!plan || plan.status !== 'done') {
    mpShowToast('仅已完成需求单可以归档。')
    return
  }
  utSetBusy(true)
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(id) + '/archive', { method: 'POST' })
    const archived = result.plan || Object.assign({}, plan, { status: 'archived', archived_at: utNowText() })
    const index = utPlans.findIndex((item) => item && item.id === id)
    if (index >= 0) utPlans[index] = archived
    if (utActivePlan && utActivePlan.id === id) utActivePlan = archived
    utRenderList()
    if (utActivePlan && utActivePlan.id === id) utRenderDetail()
    void utRefresh()
    mpShowToast('需求单已归档')
  } catch (err) {
    mpShowToast('归档失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

async function utUnarchivePlan() {
  if (!utActivePlan || utBusy) return
  utSetBusy(true)
  try {
    const result = await mpJson('/api/mplan/' + encodeURIComponent(utActivePlan.id) + '/unarchive', { method: 'POST' })
    utActivePlan = result.plan || Object.assign({}, utActivePlan, { status: 'done', archived_at: null })
    utActiveTaskForPlan(utActivePlan)
    utRenderDetail()
    void utRefresh()
    mpShowToast('已恢复归档，需求单回到已完成')
  } catch (err) {
    mpShowToast('恢复失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

function utStartModify() {
  utModifyStage = 1
  utModifyText = ''
  utModifyRestate = ''
  utRenderDetail()
}

function utSubmitModify() {
  const input = document.getElementById('ut-modify-input')
  const text = input ? input.value.trim() : ''
  if (!text) {
    mpShowToast('请先填写修改内容。')
    if (input) input.focus()
    return
  }
  const next = utGetVersions(utActivePlan).length + 1
  utModifyText = text
  utModifyRestate = '我理解本次修改点是：' + text + '。原始需求与历史版本保持不变，我会生成 v' + next + ' 版本并重新提交复盘。'
  utModifyStage = 2
  utRenderDetail()
}

async function utConfirmModify() {
  if (!utActivePlan || utBusy) return
  const plan = utActivePlan
  const text = utModifyText.trim()
  const restate = utModifyRestate
  if (!text) return
  utSetBusy(true)
  try {
    let updated = plan
    if (plan.status === 'reviewing') {
      const decisionData = await mpJson('/api/mplan/' + encodeURIComponent(plan.id) + '/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'revision', note: text }),
      })
      updated = decisionData.plan || updated
    }
    await mpJson('/api/mplan/' + encodeURIComponent(plan.id) + '/supplement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text: text }),
    })
    const parseData = await mpJson('/api/mplan/' + encodeURIComponent(plan.id) + '/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restatement: updated.restatement || plan.restatement || '',
        title: updated.title || plan.title || '',
        description: updated.description || plan.description || '',
        kind: updated.kind || plan.kind || 'global',
        priority: updated.priority || plan.priority || 'medium',
        acceptance: updated.acceptance || plan.acceptance || '',
        evaluation: updated.evaluation || plan.evaluation || '',
        need_more: [],
      }),
    })
    updated = parseData.plan || updated
    const versions = utAddVersion(plan, text, restate)
    utActivePlan = updated
    utActiveTaskForPlan(updated)
    utModifyStage = 0
    utModifyText = ''
    utModifyRestate = ''
    utRenderDetail()
    void utRefresh()
    mpShowToast('已生成 v' + versions.length + '，重新进入待复盘')
  } catch (err) {
    mpShowToast('修改提交失败：' + (err && err.message ? err.message : err))
  } finally {
    utSetBusy(false)
  }
}

function utHandleDetailAction(action) {
  if (action === 'approve' || action === 'reject') {
    void utDecide(action === 'approve' ? 'approved' : 'rejected')
  } else if (action === 'modify' || action === 'start-modify') {
    utStartModify()
  } else if (action === 'cancel-modify') {
    utModifyStage = 0
    utModifyText = ''
    utModifyRestate = ''
    utRenderDetail()
  } else if (action === 'submit-modify') {
    utSubmitModify()
  } else if (action === 'back-modify') {
    utModifyStage = 1
    utRenderDetail()
  } else if (action === 'confirm-modify') {
    void utConfirmModify()
  } else if (action === 'save-agent-reply') {
    void utSaveAgentReply()
  } else if (action === 'resubmit') {
    void utResubmit()
  } else if (action === 'archive') {
    void utArchivePlan()
  } else if (action === 'unarchive') {
    void utUnarchivePlan()
  }
}

function utInit() {
  const bootstrap = document.getElementById('mplan-bootstrap')
  if (bootstrap) {
    try {
      const seed = JSON.parse(bootstrap.textContent || '[]')
      if (Array.isArray(seed)) utPlans = seed.filter((plan) => plan && plan.source === 'boss')
    } catch (e) {}
  }
  utRenderList()
  void utRefresh()
  setInterval(utRefresh, 10000)

  const board = document.getElementById('user-task-card')
  if (board) {
    board.addEventListener('click', (event) => {
      const archiveBtn = event.target.closest('[data-ut-archive]')
      if (archiveBtn) {
        event.stopPropagation()
        void utArchivePlan(archiveBtn.getAttribute('data-ut-archive'))
        return
      }
      const card = event.target.closest('[data-ut-plan]')
      if (card) utOpenDetail(card.getAttribute('data-ut-plan'))
    })
    board.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      const card = event.target.closest('[data-ut-plan]')
      if (!card) return
      event.preventDefault()
      utOpenDetail(card.getAttribute('data-ut-plan'))
    })
  }

  const detail = document.getElementById('mp-view-user-detail')
  if (detail) {
    detail.addEventListener('click', (event) => {
      const button = event.target.closest('[data-ut-action]')
      if (!button) return
      utHandleDetailAction(button.getAttribute('data-ut-action'))
    })
  }
}

if (document.getElementById('user-task-list')) {
  utInit()
}

// ---------------- 控制台二级导航：工程 / 交易 / 设置 ----------------
function initConsoleSubnav() {
  const nav = document.getElementById('subnav')
  if (!nav) return
  const pages = ['engineering', 'trading', 'settings']
  const labels = { engineering: '工程', trading: '交易', settings: '设置' }

  function applyPage(page, pushHash) {
    if (!pages.includes(page)) page = 'engineering'
    document.body.setAttribute('data-active-page', page)
    document.querySelectorAll('#subnav .subnav-btn').forEach((btn) => {
      const active = btn.getAttribute('data-page') === page
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-current', active ? 'page' : 'false')
    })
    if (pushHash) {
      const hash = '#' + page
      if (window.location.hash !== hash) {
        try { window.history.pushState({ page: page }, '', hash) } catch (e) { window.location.hash = hash }
      }
    }
    // 切页时立即刷新该页数据；隐藏模块的轮询定时器保持运行。
    if (page === 'engineering') {
      if (typeof refreshTaskTrees === 'function') void refreshTaskTrees()
      if (typeof utRefresh === 'function') void utRefresh()
    } else if (page === 'settings') {
      if (typeof refreshScheduledTasks === 'function') void refreshScheduledTasks()
    }
  }

  nav.addEventListener('click', (event) => {
    const btn = event.target.closest('.subnav-btn')
    if (!btn) return
    applyPage(btn.getAttribute('data-page'), true)
  })
  window.addEventListener('popstate', () => {
    applyPage((window.location.hash || '').replace(/^#/, ''), false)
  })
  window.addEventListener('hashchange', () => {
    applyPage((window.location.hash || '').replace(/^#/, ''), false)
  })

  const initial = (window.location.hash || '').replace(/^#/, '')
  applyPage(pages.includes(initial) ? initial : 'engineering', false)
}

if (document.getElementById('subnav')) {
  initConsoleSubnav()
}


// ---------------- 对话任务：状态机 + 持久列表 ----------------
const DIALOG_STATUS_META = {
  pending_confirmed: { icon: '🟡', label: '待确认', cls: 'pending_confirmed' },
  confirmed: { icon: '🔵', label: '已确认', cls: 'confirmed' },
  in_progress: { icon: '🔄', label: '执行中', cls: 'in_progress' },
  paused: { icon: '⏸️', label: '暂停中', cls: 'paused' },
  done: { icon: '✅', label: '已完成', cls: 'done' },
  terminated: { icon: '❌', label: '终止', cls: 'terminated' },
  archived: { icon: '📦', label: '归档', cls: 'archived' },
}

const DIALOG_ACTIONS = {
  pending_confirmed: [
    { status: 'confirmed', label: '确认', cls: 'ut-btn-primary' },
    { status: 'terminated', label: '终止', cls: 'ut-btn-danger' },
  ],
  confirmed: [
    { status: 'in_progress', label: '开始执行', cls: 'ut-btn-primary' },
    { status: 'terminated', label: '终止', cls: 'ut-btn-danger' },
  ],
  in_progress: [
    { status: 'paused', label: '暂停', cls: 'ut-btn-ghost' },
    { status: 'done', label: '完成', cls: 'ut-btn-green' },
    { status: 'terminated', label: '终止', cls: 'ut-btn-danger' },
  ],
  paused: [
    { status: 'in_progress', label: '继续', cls: 'ut-btn-primary' },
    { status: 'terminated', label: '终止', cls: 'ut-btn-danger' },
  ],
  done: [{ status: 'archived', label: '归档', cls: 'ut-btn-ghost' }],
  terminated: [{ status: 'archived', label: '归档', cls: 'ut-btn-ghost' }],
  archived: [],
}

let dialogTasks = []
let dialogTaskBusy = false

function dialogEsc(value) { return mpEsc(value) }

function dialogTaskHtml(task) {
  const meta = DIALOG_STATUS_META[task.status] || { icon: '•', label: task.status || '未知', cls: 'unknown' }
  const actions = DIALOG_ACTIONS[task.status] || []
  const actionHtml = actions.map((action) => (
    '<button class="ut-btn ' + action.cls + '" type="button" data-dialog-id="' + dialogEsc(task.id) + '" data-dialog-status="' + dialogEsc(action.status) + '">' + action.label + '</button>'
  )).join('')
  return '<article class="dialog-task" data-status="' + dialogEsc(task.status) + '" data-dialog-task="' + dialogEsc(task.id) + '">' +
    '<div class="dialog-task-body">' +
    '<div class="dialog-task-title">' + dialogEsc(task.title || '未命名对话任务') + '</div>' +
    (task.description ? '<div class="dialog-task-desc">' + dialogEsc(task.description) + '</div>' : '') +
    '<div class="dialog-task-meta"><span class="dialog-task-status" data-s="' + dialogEsc(meta.cls) + '">' + meta.icon + ' ' + meta.label + '</span><span>' + dialogEsc(task.code || task.id) + '</span><span>· ' + dialogEsc(task.created_at || '') + '</span></div>' +
    (actionHtml ? '<div class="dialog-task-actions">' + actionHtml + '</div>' : '') +
    '</div></article>'
}

function renderDialogTasks() {
  const list = document.getElementById('dialog-task-list')
  const count = document.getElementById('dialog-task-count')
  if (!list) return
  if (count) count.textContent = dialogTasks.filter((task) => task.status !== 'archived').length + ' 条'
  if (!dialogTasks.length) {
    list.innerHTML = '<p class="muted small">暂无对话任务。对话中达成任务后，阿量会在这里记录。</p>'
    return
  }
  list.innerHTML = dialogTasks.map(dialogTaskHtml).join('')
}

async function refreshDialogTasks() {
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks/dialog', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data)) return
    dialogTasks = data
    renderDialogTasks()
  } catch (e) {}
}

async function updateDialogTask(taskId, status) {
  if (dialogTaskBusy) return
  const task = dialogTasks.find((item) => item && item.id === taskId)
  if (!task) return
  dialogTaskBusy = true
  try {
    const res = await fetch(apiBaseUrl() + '/api/tasks/' + encodeURIComponent(taskId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: status }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status))
    // 乐观更新，保证点击后状态立即变化；随后再拉取服务端权威数据。
    if (data && data.id) {
      dialogTasks = dialogTasks.map((item) => item.id === taskId ? data : item)
      renderDialogTasks()
    }
    await refreshDialogTasks()
    if (typeof mpShowToast === 'function') mpShowToast('对话任务状态已更新：' + (DIALOG_STATUS_META[status]?.label || status))
  } catch (err) {
    if (typeof mpShowToast === 'function') mpShowToast('对话任务更新失败：' + (err && err.message ? err.message : err))
  } finally {
    dialogTaskBusy = false
  }
}

function initDialogTasks() {
  const list = document.getElementById('dialog-task-list')
  if (!list) return
  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-dialog-id][data-dialog-status]')
    if (!button) return
    void updateDialogTask(button.getAttribute('data-dialog-id'), button.getAttribute('data-dialog-status'))
  })
  renderDialogTasks()
  void refreshDialogTasks()
  setInterval(refreshDialogTasks, 10000)
}

if (document.getElementById('dialog-task-list')) {
  initDialogTasks()
}

// ---------------- 阿量在线状态（mhub-console 心跳） ----------------
function renderAgentStatus(info) {
  const pill = document.getElementById('agent-status')
  const text = document.getElementById('agent-status-text')
  if (!pill) return
  const online = Boolean(info && info.online)
  pill.dataset.online = online ? '1' : '0'
  if (text) text.textContent = online ? '阿量在线' : '阿量离线'
  const ts = info && info.updated_at ? String(info.updated_at).replace('T', ' ').slice(0, 19) : ''
  pill.title = (online ? '阿量在线' : '阿量离线') + (ts ? ' · 心跳 ' + ts : '')
}

async function refreshAgentStatus() {
  try {
    const res = await fetch(apiBaseUrl() + '/api/agent-status', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    renderAgentStatus(data)
  } catch (e) {}
}

if (document.getElementById('agent-status')) {
  void refreshAgentStatus()
  setInterval(refreshAgentStatus, 10000)
}

window.__MHUB_DASHBOARD_READY__ = true;
