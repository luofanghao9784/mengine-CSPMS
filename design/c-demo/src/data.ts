// 全部为明显的假数据（演示）
export type ProjectStatus = '待审批' | '商议中' | '进行中' | '结束申请中' | '已结束'

export const directors = ['张三（演示）', '赵六（演示）', '周八（演示）', '吴九（演示）', '陈二（演示）', '卫四（演示）', '杨七（演示）', '秦九（演示）', '尤十（演示）', '许一（演示）']
export const projects: { id: string; name: string; people: number; workers: number; start: string; status: ProjectStatus }[] = [
  { id: 'P-0001', name: '测试项目A', people: 6, workers: 18, start: '2026-03-02', status: '进行中' },
  { id: 'P-0002', name: '测试项目B', people: 4, workers: 9, start: '2026-04-15', status: '进行中' },
  { id: 'P-0003', name: '测试项目C', people: 3, workers: 0, start: '—', status: '待审批' },
  { id: 'P-0004', name: '测试项目D（演示）', people: 5, workers: 12, start: '2026-05-20', status: '商议中' },
  { id: 'P-0005', name: '测试项目E', people: 8, workers: 26, start: '2025-11-08', status: '结束申请中' },
  { id: 'P-0006', name: '测试项目F', people: 3, workers: 7, start: '2025-09-01', status: '已结束' },
  { id: 'P-0007', name: '测试项目G', people: 4, workers: 15, start: '2026-06-11', status: '进行中' },
  { id: 'P-0008', name: '测试项目H', people: 2, workers: 0, start: '—', status: '待审批' },
  { id: 'P-0009', name: '测试项目J（演示）', people: 7, workers: 21, start: '2026-01-19', status: '进行中' },
  { id: 'P-0010', name: '测试项目K', people: 3, workers: 4, start: '2025-07-23', status: '已结束' },
]

export const statusList: ProjectStatus[] = ['待审批', '商议中', '进行中', '结束申请中', '已结束']

export const overview = [
  { name: '测试项目A', status: '进行中' as ProjectStatus, place: '演示市演示区', diary: [18, 126], safe: [16, 126], danger: [2, 4], event: [1, 3], invest: 42, build: 36, contract: 3860000, fee: 520000, people: [['总监', '张三（演示）', '12/126', 18], ['专监', '李四（演示）', '10/126', 9], ['安监', '王五（演示）', '8/126', 7]], total: 34 },
  { name: '测试项目B', status: '进行中' as ProjectStatus, place: '演示市示例县', diary: [9, 64], safe: [9, 64], danger: [0, 0], event: [0, 1], invest: 18, build: 22, contract: 1250000, fee: 180000, people: [['总监', '赵六（演示）', '9/64', 11], ['专监', '孙七（演示）', '5/64', 6]], total: 17 },
  { name: '测试项目D（演示）', status: '商议中' as ProjectStatus, place: '演示市高新区', diary: [0, 0], safe: [0, 0], danger: [0, 0], event: [0, 0], invest: 0, build: 0, contract: 0, fee: 0, people: [['总监', '周八（演示）', '0/0', 0]], total: 0 },
  { name: '测试项目E', status: '结束申请中' as ProjectStatus, place: '演示市港口区', diary: [86, 90], safe: [88, 90], danger: [5, 5], event: [6, 6], invest: 97, build: 100, contract: 7420000, fee: 6980000, people: [['总监', '吴九（演示）', '86/90', 102], ['专监', '郑十（演示）', '80/90', 88], ['安监', '冯一（演示）', '84/90', 91]], total: 281 },
  { name: '测试项目G', status: '进行中' as ProjectStatus, place: '演示市新城', diary: [27, 51], safe: [25, 51], danger: [1, 2], event: [2, 4], invest: 55, build: 48, contract: 2310000, fee: 960000, people: [['总监', '陈二（演示）', '27/51', 36], ['安监', '褚三（演示）', '22/51', 29]], total: 65 },
  { name: '测试项目J（演示）', status: '进行中' as ProjectStatus, place: '演示市老城区', diary: [61, 130], safe: [58, 130], danger: [3, 6], event: [4, 5], invest: 71, build: 64, contract: 5180000, fee: 3300000, people: [['总监', '卫四（演示）', '61/130', 72], ['专监', '蒋五（演示）', '57/130', 60], ['监理员', '沈六（演示）', '40/130', 44]], total: 176 },
  { name: '测试项目L', status: '进行中' as ProjectStatus, place: '演示市滨江区', diary: [14, 40], safe: [14, 40], danger: [0, 1], event: [1, 2], invest: 33, build: 30, contract: 1860000, fee: 420000, people: [['总监', '杨七（演示）', '14/40', 20], ['专监', '朱八（演示）', '11/40', 15]], total: 35 },
  { name: '测试项目M', status: '商议中' as ProjectStatus, place: '演示市郊区', diary: [0, 0], safe: [0, 0], danger: [0, 0], event: [0, 0], invest: 0, build: 0, contract: 960000, fee: 0, people: [['总监', '秦九（演示）', '0/0', 0]], total: 0 },
  { name: '测试项目N', status: '进行中' as ProjectStatus, place: '演示市开发区', diary: [33, 72], safe: [30, 72], danger: [2, 3], event: [3, 4], invest: 61, build: 57, contract: 4050000, fee: 2100000, people: [['总监', '尤十（演示）', '33/72', 45], ['安监', '许一（演示）', '28/72', 31]], total: 76 },
]

export const groups = [
  '施工情况', '巡视检查', '旁站', '报验记录', '见证取样和平行检验', '审查审核',
  '验收情况', '检查', '会议情况', '工程款支付及索赔', '工程单据', '其他工作记录总结',
] as const

export const subTabs = ['巡视检查（质量）', '巡视检查（安全）', '巡视检查（危大）']

export const records = [
  { id: 1024, who: '张三（演示）', at: '2026-11-27 16:20', content: 'A 区 3 层梁板钢筋绑扎，间距抽查合格，发现 1 处箍筋偏位已通知整改（演示数据）', status: '已提交', level: '一般' },
  { id: 1023, who: '李四（演示）', at: '2026-11-27 10:05', content: '基坑北侧支护巡查，无明显位移，排水沟畅通（演示数据）', status: '已审批', level: '一般' },
  { id: 1022, who: '张三（演示）', at: '2026-11-26 15:42', content: '地下室外墙防水卷材搭接宽度不足，已要求返工（演示数据）', status: '已退回', level: '较重' },
  { id: 1021, who: '王五（演示）', at: '2026-11-26 09:30', content: '塔吊基础与附墙检查，螺栓紧固情况良好（演示数据）', status: '已审批', level: '一般' },
  { id: 1020, who: '李四（演示）', at: '2026-11-25 14:12', content: '二次结构砌筑垂直度抽查 6 点，合格 5 点（演示数据）', status: '暂存', level: '一般' },
  { id: 1019, who: '张三（演示）', at: '2026-11-25 08:50', content: '现场材料堆放区巡查，砂石分区标识缺失，已提醒（演示数据）', status: '已提交', level: '一般' },
]

// 统一的状态色：soft 底 + 同色系 20% 描边 + 700 字色，所有版本同一套语义
export type Tone = 'amber' | 'violet' | 'emerald' | 'sky' | 'gray' | 'rose'
export const toneClass: Record<Tone, string> = {
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/20',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  sky: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  gray: 'bg-zinc-50 text-zinc-600 ring-zinc-500/20',
  rose: 'bg-rose-50 text-rose-700 ring-rose-600/20',
}
export const toneDot: Record<Tone, string> = {
  amber: 'bg-amber-500', violet: 'bg-violet-500', emerald: 'bg-emerald-500', sky: 'bg-sky-500', gray: 'bg-zinc-400', rose: 'bg-rose-500',
}
export const statusTone: Record<ProjectStatus, Tone> = { 待审批: 'amber', 商议中: 'violet', 进行中: 'emerald', 结束申请中: 'sky', 已结束: 'gray' }
export const recordTone: Record<string, Tone> = { 已提交: 'sky', 已审批: 'emerald', 已退回: 'rose', 暂存: 'gray' }
export const statusCounts: Record<string, number> = { 全部: 65, 待审批: 8, 商议中: 5, 进行中: 38, 结束申请中: 3, 已结束: 11 }
export const groupCounts: Record<string, number> = { 施工情况: 42, 巡视检查: 36, 旁站: 18, 报验记录: 24, 见证取样和平行检验: 9, 审查审核: 6, 验收情况: 14, 检查: 11, 会议情况: 7, 工程款支付及索赔: 3, 工程单据: 12, 其他工作记录总结: 5 }
