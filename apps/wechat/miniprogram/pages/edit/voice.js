const { state, context, projectRequest, toast } = require('../../lib/session')
const { valuesFromRecord } = require('../../lib/fields')
const { parseChecklistValue } = require('../../lib/catalog')
const { rememberChoices, voiceChanges } = require('./record-voice-fields')

// 微信录音器是单例。只绑定一组事件，直到上一段录音结束才允许下一次开始。
let recorder
let capture

function readRecording(filePath) {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath, encoding: 'base64',
    success: ({ data }) => data ? resolve(data) : reject(new Error('未录到声音，请重新录音')),
    fail: () => reject(new Error('读取录音失败，请重新录音')),
  }))
}

function microphone() {
  if (recorder) return recorder
  recorder = wx.getRecorderManager()
  recorder.onStart(() => {
    if (capture && capture.stopping) return
    if (!capture || capture.cancelled) return recorder.stop()
    capture.started = true
    capture.ready()
  })
  recorder.onError(() => {
    const previous = capture
    capture = null
    if (previous) previous.reject(new Error('无法使用麦克风，请检查录音权限'))
  })
  recorder.onStop(async ({ tempFilePath }) => {
    const previous = capture
    capture = null
    if (!tempFilePath) {
      if (previous) previous.reject(new Error('未录到声音，请重试'))
      return
    }
    try {
      if (previous && !previous.cancelled) {
        previous.processing()
        previous.resolve(await readRecording(tempFilePath))
      }
    } catch (error) {
      previous.reject(error)
    } finally {
      // 不将临时录音转存到本机草稿或项目附件。
      wx.getFileSystemManager().unlink({ filePath: tempFilePath })
    }
  })
  if (recorder.onInterruptionBegin) recorder.onInterruptionBegin(() => {
    if (capture) capture.cancel()
  })
  return recorder
}

function captureAudio(page, run) {
  return new Promise((resolve, reject) => {
    if (!wx.getRecorderManager) return reject(new Error('当前设备无法录音，请手动填写'))
    const manager = microphone()
    if (capture) return reject(new Error('上一段录音正在结束，请稍后重试'))
    capture = {
      run, resolve, reject,
      cancel: () => page.cancelVoice(),
      ready() {
        const started = Date.now()
        run.started = started
        page.setData({ voicePhase: 'recording' })
      },
      processing() {
        page.setData({ voicePhase: 'processing' })
      },
    }
    try {
      manager.start({ duration: 90000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3' })
    } catch (error) {
      capture = null
      reject(new Error('无法启动录音，请检查麦克风权限'))
    }
  })
}

function allowed(page) {
  const { row, data } = page
  return page.session === state.session && page.project === state.project && row &&
    !row.pending && !row.conflict && !data.loading && !data.busy && !data.comparing &&
    (row.id ? context().canUpdate : context().canCreate)
}

function apply(page, suggested, rowChoices, timeEdits) {
  const { row, form } = page
  if (row.groupCode === 'material_inspection' &&
    row.uploads.some(file => file.material && file.material !== suggested.values.category)) {
    suggested = { ...suggested, values: { ...suggested.values, category: undefined } }
  }
  const patch = voiceChanges(form.fields, row, suggested, {
    fresh: !row.id && !page.data.local, touched: page.voiceAnswered, checklist: parseChecklistValue, previous: page.voiceLast, rowChoices, timeEdits,
  })
  if (patch.count) {
    if (patch.after.values.recordDate) page.setRecordDate(patch.after.values.recordDate)
    Object.assign(row.values, patch.after.values)
    // 微信编辑器会原位修改表格，保留独立快照以便识别后续的手动修改。
    for (const [key, rows] of Object.entries(patch.after.tables)) {
      row.tables[key] = rows.map(item => ({ ...item }))
    }
    page.changed()
    page.render()
  }
  return patch
}

// 表单捕获和按钮本身都能收到结束事件。只处理按下麦克风的那根手指。
function endedPress(run, event) {
  if (!event || !run.press || run.press.identifier == null) return true
  if (event.changedTouches && event.changedTouches.some(point => point.identifier === run.press.identifier)) return true
  return !event.touches || !event.touches.some(point => point.identifier === run.press.identifier)
}

const voice = {
  startVoice(event) {
    const touches = event && event.touches
    // 若系统漏发了上一次手势的结束事件，再按一次立即丢弃旧录音。
    if (touches && capture && capture.run === this.voiceRun && !capture.stopping) return this.cancelVoice()
    if (touches && touches.length !== 1) return
    return this.fillRecord(touches && touches[0])
  },
  moveVoice(event) {
    const run = this.voiceRun
    if (!run || !run.press) return
    const point = event.touches[0]
    if (event.touches.length !== 1 || Math.hypot(point.clientX - run.press.clientX, point.clientY - run.press.clientY) > 44) {
      this.cancelVoice()
    }
  },
  stopVoice(event) {
    if (!capture || capture.run !== this.voiceRun || capture.stopping) return
    if (!endedPress(this.voiceRun, event)) return
    if (!capture.started || Date.now() - this.voiceRun.started < 300) return this.cancelVoice()
    capture.stopping = true
    this.setData({ voicePhase: 'processing' })
    recorder.stop()
  },
  cancelVoice(event) {
    const run = this.voiceRun
    if (!run) return
    if (event && (!capture || capture.run !== run || capture.stopping || !endedPress(run, event))) return
    this.voiceRun = null
    this.setData({ voicePhase: '' })
    if (capture && capture.run === run) {
      capture.cancelled = true
      capture.resolve('')
      if (capture.started && !capture.stopping) {
        capture.stopping = true
        recorder.stop()
      }
    }
  },
  async fillRecord(press) {
    if (!allowed(this) || this.voiceRun) return
    const run = { press }
    const row = this.row
    const date = row.date
    const items = JSON.stringify(row.tables.items)
    const personnel = JSON.stringify(row.tables.personnel)
    const current = () => this.voiceRun === run && this.row === row && row.date === date && allowed(this)
    this.voiceRun = run
    this.setData({ voicePhase: 'opening' })
    try {
      const audio = await captureAudio(this, run)
      if (!current()) return
      const result = await projectRequest('/daily-records/voice-fill', 'POST', {
        groupCode: row.groupCode, subType: row.typeCode, recordDate: date,
        ...(row.id ? { recordId: row.id } : {}), audio,
      })
      if (!current()) return
      if (!result || result.retryText || typeof result.polishedText !== 'string' || !result.polishedText.trim() ||
        !result.content || typeof result.content !== 'object' || Array.isArray(result.content)) {
        throw new Error('未能整理这段描述，请重新录音')
      }
      const rowChoices = items === JSON.stringify(row.tables.items) ? result.rowChoices : undefined
      const timeEdits = personnel === JSON.stringify(row.tables.personnel) ? result.timeEdits
        : { ...result.timeEdits, personnelDates: undefined }
      const patch = apply(this, valuesFromRecord(result, this.form), rowChoices, timeEdits)
      if (patch.count) this.voiceLast = rememberChoices(this.voiceLast, patch)
      else if (!Object.keys(result.content).length && !(timeEdits && timeEdits.recordDate)) toast('未识别到可填写的内容，请重新录音', { source: this })
    } catch (error) {
      if (current()) toast.error(error.message, { source: this })
    } finally {
      if (this.voiceRun === run) {
        this.voiceRun = null
        if (this.project === state.project && this.session === state.session) this.setData({ voicePhase: '' })
      }
    }
  },
}

module.exports = { voice }
