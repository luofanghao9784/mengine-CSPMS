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
function displayNames(list) {
  const totals = new Map()
  const indices = new Map()
  for (const item of list) totals.set(item.name, (totals.get(item.name) || 0) + 1)
  return list.map(item => {
    const next = (indices.get(item.name) || 0) + 1
    indices.set(item.name, next)
    return { ...item, name: totals.get(item.name) > 1 ? item.name + '（' + next + '）' : item.name }
  })
}

function summaryOf(people) {
  return people.length > 1 ? people.length + ' 人' : people.length ? people[0].title : ''
}

function personLabel(member) {
  return member.title + ' ' + member.position
}

function teamView(data) {
  const members = displayNames(data.members).map(item => {
    return {
      id: item.id, title: item.name,
      position: positions[item.position], chief: item.position === 'chief_supervisor',
      leads: [], assists: [], mine: item.id === data.meId,
    }
  })
  const people = new Map(members.map(item => [item.id, item]))
  const entries = []
  for (const area of data.areas) {
    for (const duty of area.scopes) {
      const title = area.name + '（' + duty.specialty + '）'
      const lead = people.get(duty.leadId)
      const helpers = duty.assistantIds.map(id => people.get(id)).filter(Boolean)
      if (lead) lead.leads.push(title)
      helpers.forEach(item => item.assists.push(title))
      const peers = helpers.filter(item => !item.mine)
      const assigned = lead ? [lead, ...helpers] : helpers
      entries.push({
        id: duty.id, title, area: area.name, specialty: duty.specialty, vacant: !lead, review: duty.needsReview,
        mine: lead && lead.mine ? '主责' : helpers.some(item => item.mine) ? '协作' : '',
        lead: lead ? lead.title : '待分配', helpers: helpers.map(item => item.title).join('、'),
        peers: peers.map(item => item.title).join('、'),
        helperSummary: summaryOf(helpers), peerSummary: summaryOf(peers),
        expandable: assigned.length > 0,
        details: assigned.map(item => ({
          id: item.id, role: lead === item ? '主责' : '协作', title: item.title, position: item.position,
        })),
      })
    }
  }
  for (const member of members) member.expandable = member.leads.length + member.assists.length > 0
  return {
    members, entries, me: people.get(data.meId),
    catalog: data.catalog || Array.from(new Set(data.areas.flatMap(a => a.scopes.map(s => s.specialty))), name => ({ id: name, name })),
    source: { ...data, candidates: displayNames(data.candidates || []) },
    chief: (members.find(person => person.chief) || {}).title || '待公司指定',
  }
}

function results(team, tab, search, filter = 'all') {
  const query = search.trim().toLowerCase()
  if (tab === 'areas' || tab === 'specialties') {
    const rows = tab === 'areas'
      ? team.source.areas.map(a => ({ id: a.id, title: a.name, links: a.scopes.map(s => s.specialty) }))
      : team.catalog.map(item => ({
        id: item.id, title: item.name,
        links: team.source.areas.filter(a => a.scopes.some(s => s.specialty === item.name)).map(a => a.name),
      }))
    return rows.filter(row => [row.title, ...row.links].some(value => value.toLowerCase().includes(query)))
  }
  if (tab === 'members') {
    return team.members.filter(member =>
      [member.title, member.position, ...member.leads, ...member.assists].some(value => value.toLowerCase().includes(query)))
  }
  return team.entries.filter(item => (filter === 'all' || item[filter]) &&
    [item.title, item.lead, item.helpers, ...item.details.map(person => person.role + '　' + personLabel(person))].some(value => value.toLowerCase().includes(query)))
}

module.exports = { canViewTeam, teamView, results, positions, personLabel }
