const { state } = require('./session')

const positions = {
  chief_supervisor: '总监理工程师',
  prof_supervisor: '专业监理工程师',
  safety_supervisor: '安全监理工程师',
  inspector: '监理员',
}

function canViewTeam() {
  const { me, project, access } = state
  if (!me || me.user.mustChangePassword || !project || !access || !access.permissions.includes('project.home.view')) return false
  if (access.projectId !== project.projectId || access.tenantId !== project.tenantId) return false
  const tenant = me.tenants.find(item => item.tenantId === project.tenantId)
  if (!tenant || tenant.kind !== 'staff') return false
  if (access.via === 'company_admin') return tenant.role === 'company_admin'
  return access.via === 'member' && Object.prototype.hasOwnProperty.call(positions, project.position)
}

// 仅将当前列表所需字段传到视图层，团队与姓名不落本地缓存。
function teamView(data) {
  const totals = new Map()
  const indices = new Map()
  for (const item of data.members) totals.set(item.name, (totals.get(item.name) || 0) + 1)
  const members = data.members.map(item => {
    const next = (indices.get(item.name) || 0) + 1
    indices.set(item.name, next)
    return {
      id: item.id, title: totals.get(item.name) > 1 ? item.name + '（' + next + '）' : item.name,
      position: positions[item.position], chief: item.position === 'chief_supervisor',
      leads: [], assists: [], mine: item.id === data.meId,
    }
  })
  const people = new Map(members.map(item => [item.id, item]))
  const entries = []
  for (const area of data.areas) {
    for (const duty of area.scopes) {
      const title = area.name + ' · ' + duty.specialty
      const lead = people.get(duty.leadId)
      const helpers = duty.assistantIds.map(id => people.get(id)).filter(Boolean)
      if (lead) lead.leads.push(title)
      helpers.forEach(item => item.assists.push(title))
      const assigned = lead ? [lead, ...helpers] : helpers
      entries.push({
        id: duty.id, title, vacant: !lead, review: duty.needsReview,
        mine: lead && lead.mine ? '主责' : helpers.some(item => item.mine) ? '协作' : '',
        lead: lead ? lead.title : '待分配', helpers: helpers.map(item => item.title).join('、'),
        peers: helpers.filter(item => !item.mine).map(item => item.title).join('、'),
        expandable: assigned.length > 0,
        details: assigned.map(item => (lead === item ? '主责　' : '协作　') + item.title + ' · ' + item.position),
      })
    }
  }
  for (const member of members) member.expandable = member.leads.length + member.assists.length > 0
  return {
    members, entries, me: people.get(data.meId),
    chief: (members.find(person => person.chief) || {}).title || '待公司指定',
  }
}

function results(team, tab, search, vacant) {
  const query = search.trim().toLowerCase()
  if (tab === 'members') {
    return team.members.filter(member =>
      [member.title, member.position, ...member.leads, ...member.assists].some(value => value.toLowerCase().includes(query)))
  }
  return team.entries.filter(item => (tab !== 'mine' || item.mine) && (!vacant || item.vacant) &&
    [item.title, item.lead, item.helpers, ...item.details].some(value => value.toLowerCase().includes(query)))
}

module.exports = { canViewTeam, teamView, results }
