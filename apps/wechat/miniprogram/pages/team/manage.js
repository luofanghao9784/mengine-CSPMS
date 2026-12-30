const { state, request, checkSession, home, toast } = require('../../lib/session')
const { positions, personLabel } = require('../../lib/project-team')

const saved = {
  addMember: '监理已添加', removeMember: '已移出项目', position: '岗位已更新',
  area: '区域已保存', retire: '区域已删除', specialty: '专业已保存', removeSpecialty: '专业已删除', assign: '分工已保存',
}
const jobs = Object.keys(positions).filter(key => key !== 'chief_supervisor')
const editLabels = { areas: '区域', specialties: '专业', members: '监理' }
const checked = (options, ids) => options.map(o => ({ ...o, checked: ids.includes(o.id) }))

function form(team, tab, id) {
  const { areas, candidates = [] } = team.source
  const label = editLabels[tab]
  const editor = { id, title: (id ? '编辑' : '新增') + label, type: tab, name: '', choices: [], options: [], selected: [] }
  if (tab === 'areas') {
    const area = areas.find(a => a.id === id)
    if (id && !area) return
    const active = area ? area.scopes.map(s => s.specialty) : []
    const selected = team.catalog.filter(c => active.includes(c.name)).map(c => c.id)
    return { ...editor, name: area ? area.name : '', selected, choices: checked(team.catalog, selected), field: '适用专业' }
  }
  if (tab === 'specialties') {
    const item = team.catalog.find(c => c.id === id)
    if (id && !item) return
    const selected = item ? areas.filter(a => a.scopes.some(s => s.specialty === item.name)).map(a => a.id) : []
    const options = areas.map(a => ({ id: a.id, name: a.name }))
    return { ...editor, name: item ? item.name : '', selected, choices: checked(options, selected), field: '适用区域' }
  }
  if (tab === 'members') {
    const person = team.members.find(m => m.id === id)
    if (id && (!person || person.chief)) return
    const current = team.source.members.find(m => m.id === id)
    return {
      ...editor, title: person ? '调整岗位' : '添加监理', name: person ? person.title : '',
      index: current ? jobs.indexOf(current.position) + 1 : 0, options: ['请选择岗位', ...jobs.map(key => positions[key])],
      candidates: person ? [] : candidates, query: '', candidateId: '',
      duties: person ? [...person.leads.map(t => '主责　' + t), ...person.assists.map(t => '协作　' + t)] : [],
    }
  }
  const entry = team.entries.find(s => s.id === id)
  if (!entry) return
  const duty = areas.flatMap(a => a.scopes).find(s => s.id === id)
  const people = team.members.map(m => ({ id: m.id, name: m.title, position: m.position }))
  return {
    ...editor, title: entry.title, type: 'assign', field: '协作人', lead: duty.leadId, selected: duty.assistantIds,
    initialLead: duty.leadId, initialAssistants: duty.assistantIds,
    choices: checked(people, duty.assistantIds), index: people.findIndex(m => m.id === duty.leadId) + 1,
    options: ['暂不指定', ...team.members.map(personLabel)],
  }
}

function counted(editor) {
  const { selected, lead, initialLead, initialAssistants, choices } = editor
  if (editor.type !== 'assign') return { ...editor, selectedCount: selected.length }
  const previous = choices.find(person => person.id === initialLead && person.id !== lead)
  return {
    ...editor, selectedCount: selected.filter(id => id !== lead).length,
    previousLead: previous ? previous.name : '', promoted: initialAssistants.includes(lead),
    choices: choices.map(person => ({
      ...person, change: person.id === lead || person.checked === initialAssistants.includes(person.id)
        ? '' : person.checked ? '新增协作' : '取消协作',
    })),
  }
}

function buildChange(team, editor, remove) {
  const { type, id, selected, name, index, lead, candidateId } = editor
  if (type === 'members') {
    if (id && remove) return { action: 'removeMember', memberId: id }
    const position = jobs[index - 1]
    if (!position) throw new Error('请选择岗位')
    if (id) return { action: 'position', memberId: id, position }
    if (!candidateId) throw new Error('请选择公司人员')
    return { action: 'addMember', tenantMemberId: candidateId, position }
  }
  if (type === 'assign') {
    return { action: 'assign', scopeId: id, leadId: lead, assistantIds: selected.filter(value => value !== lead) }
  }
  if (!remove && !name.trim()) throw new Error('请填写名称')
  if (type === 'areas') {
    if (remove) return { action: 'retire', areaId: id }
    const specialties = team.catalog.filter(c => selected.includes(c.id)).map(c => c.name)
    return { action: 'area', areaId: id, name: name.trim(), specialties }
  }
  return remove ? { action: 'removeSpecialty', specialtyId: id }
    : { action: 'specialty', specialtyId: id, name: name.trim(), areaIds: selected }
}

function impact(team, editor, change, remove) {
  const { type, id, duties } = editor
  if (!id) return
  if (type === 'members') {
    return {
      title: remove ? '移出「' + editor.name + '」？' : '调整「' + editor.name + '」岗位？',
      content: [remove ? '将取消本项目访问权限，结束当前分工。' : '新岗位：' + positions[change.position] +
        (duties.length ? '，以下分工需复核。' : ''), ...duties].join('\n'),
    }
  }
  if (type === 'assign') {
    const entry = team.entries.find(s => s.id === id)
    const before = team.source.areas.flatMap(a => a.scopes).find(s => s.id === id)
    if (before.leadId && before.leadId !== change.leadId) {
      return {
        title: '确认变更主责？',
        content: [entry.title, '原主责 ' + entry.lead, '新主责 ' + editor.options[editor.index]].join('\n'),
      }
    }
    return
  }
  const { areas } = team.source
  const areaMode = type === 'areas'
  const old = (areaMode ? areas : team.catalog).find(o => o.id === id)
  const ids = new Set(areas.flatMap(a => a.scopes.filter(s => areaMode
    ? a.id === id && (remove || !change.specialties.includes(s.specialty))
    : old.name === s.specialty && (remove || !change.areaIds.includes(a.id))).map(s => s.id)))
  if (!ids.size && !remove) return
  const lines = team.entries.filter(entry => ids.has(entry.id)).map(entry => [
    entry.title, '主责 ' + entry.lead,
    ...entry.details.filter(person => person.role === '协作').map(person => '协作 ' + person.title),
  ].join('\n'))
  return {
    title: remove ? '删除「' + old.name + '」？' : '确认取消范围？',
    content: lines.length ? '将结束以下分工\n' + lines.join('\n\n') : '',
  }
}

module.exports = {
  editable() {
    if (this.hidden || !this.team || !this.data.canManage || this.data.saving) return false
    if (!checkSession() || !this.valid()) {
      this.clearTeam()
      return false
    }
    return true
  },
  openEdit(event) {
    if (!this.editable()) return
    const { kind, id } = event.currentTarget.dataset
    const { tab } = this.data
    if (tab === 'catalog' && kind !== 'areas' && kind !== 'specialties') return
    const editor = form(this.team, tab === 'catalog' ? kind : tab, id || null)
    if (!editor) return
    this.setData({ editor: counted(editor), issue: '' })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  cancelEdit() {
    if (!this.data.saving) this.setData({ editor: null, issue: '' })
  },
  updateEditor(values) {
    if (this.editable() && this.data.editor) this.setData({ editor: counted({ ...this.data.editor, ...values }), issue: '' })
  },
  editName(event) { this.updateEditor({ name: event.detail.value }) },
  findCandidate(event) {
    if (!this.editable()) return
    const query = event.detail.value
    const candidates = (this.team.source.candidates || []).filter(c => c.name.toLowerCase().includes(query.trim().toLowerCase()))
    this.updateEditor({ query, candidates, candidateId: '' })
  },
  chooseCandidate(event) { this.updateEditor({ candidateId: event.currentTarget.dataset.id }) },
  chooseOption(event) {
    if (!this.editable()) return
    const index = Number(event.detail.value)
    this.updateEditor({ index, lead: index && this.data.editor.type === 'assign' ? this.team.members[index - 1].id : null })
  },
  toggleChoice(event) {
    if (!this.editable()) return
    const id = event.currentTarget.dataset.id
    const { choices, selected } = this.data.editor
    const next = selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id]
    this.updateEditor({ selected: next, choices: checked(choices, next) })
  },
  async saveEdit(event) {
    if (!this.editable() || !this.data.editor) return
    const editor = this.data.editor
    const remove = !!(editor.id && event.currentTarget.dataset.remove)
    const team = this.team
    this.setData({ saving: true, issue: '' })
    let sent = false
    try {
      const change = buildChange(team, editor, remove)
      const warning = impact(team, editor, change, remove)
      if (warning) {
        const answer = await new Promise(resolve => this.selectComponent('#feedback').confirm({
          ...warning, confirmText: remove ? (editor.type === 'members' ? '移出' : '删除') : '确认',
          danger: remove, sheet: remove, success: resolve,
        }))
        if (!answer.confirm || this.team !== team) return
        if (!checkSession() || !this.valid()) return this.clearTeam()
      }
      sent = true
      const result = await request('/projects/' + this.project.projectId + '/team', 'POST', {
        ...change, version: team.source.version,
      })
      state.views.delete('dashboard')
      if (this.team !== team) return
      if (!this.valid()) return this.clearTeam()
      if (!result || !result.version) throw new Error('未收到最新团队信息')
      this.applyTeam(result, { search: '' })
      toast.success(saved[change.action])
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch (error) {
      if (this.team !== team) return
      if (!sent || error.status === 400) return this.setData({ issue: error.message })
      state.views.delete('dashboard')
      this.clearTeam()
      if (error.status === 401) return
      if (!this.valid() || error.status === 403 || error.status === 404) return home()
      this.setData({ error: error.status === 409 ? '团队已变化，请刷新后再操作' : '未确认保存结果，请刷新核对' })
    } finally {
      if (this.team === team) this.setData({ saving: false })
    }
  },
}
