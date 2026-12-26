import { z } from 'zod';
import { ARCHIVE_FOLDERS, isLeafArchiveFolderCode } from '../data/archive-catalog.ts';
import { HAZARD_UPLOAD_ITEMS } from '../data/hazard-upload-items.ts';
import { HAZARD_TYPES } from '../data/hazard-catalog.ts';
import { KNOWLEDGE_FOLDERS } from '../data/knowledge-catalog.ts';
import { DAILY_RECORD_GROUP_MODULES, DAILY_RECORD_WRITABLE_PROJECT_STATUSES } from '../data/daily-records-catalog.ts';
import type { Db } from '../data/db.ts';
import { LEDGER_DEFINITIONS } from '../data/ledgers.ts';
import { findActiveProjectMemberForUser } from '../data/project-access.ts';
import { localDateInUtc8 } from '../data/project-home.ts';
import { findProjectByIdGlobal } from '../data/projects.ts';
import { findUserById } from '../data/users.ts';
import { resolveProjectAccess, resolveTenantAccess } from '../permissions/resolve.ts';
import { BUSINESS_TOOLS, type BusinessTool, type Fields, type ToolField } from './catalog.ts';
import { labelFor, toolLabels } from './labels.ts';

export const workspaceSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('platform') }).strict(),
  z.object({ scope: z.literal('tenant'), id: z.uuid() }).strict(),
  z.object({ scope: z.literal('project'), id: z.uuid() }).strict(),
]);

type Workspace = z.infer<typeof workspaceSchema>;

// 只给当前身份返回可用入口。具体对象、所有权、审批版本和状态仍由各业务接口在执行时校验。
export async function toolsFor(db: Db, userId: string, workspace: Workspace) {
  const scoped = BUSINESS_TOOLS.filter((tool) => tool.scope === workspace.scope);
  if (workspace.scope === 'platform') {
    const user = await findUserById(db, userId);
    return user?.isActive && user.isPlatformAdmin ? scoped : null;
  }
  if (workspace.scope === 'tenant') {
    const access = await resolveTenantAccess(db, userId, workspace.id);
    if (!access || access.kind !== 'staff') return null;
    const visible = scoped.filter((tool) => {
      if (tool.id === 'project_create' && access.role !== 'company_admin') return false;
      if (tool.permission === 'company.project.delete' && !access.isOwner) return false;
      return access.permissions.includes(tool.permission);
    });
    return visible.map((tool) => {
      if (access.isOwner || !['member_create', 'member_role'].includes(tool.id)) return tool;
      const role = tool.body.roleCode!;
      const roleCode = { ...role, options: role.options?.filter((code) => code !== 'company_admin') };
      return { ...tool, body: { ...tool.body, roleCode } };
    });
  }
  const access = await resolveProjectAccess(db, userId, workspace.id);
  if (!access) return null;
  const can = (permission: string) => access.permissions.includes(permission);
  const project = await findProjectByIdGlobal(db, workspace.id);
  if (!project) return null;
  const writable = DAILY_RECORD_WRITABLE_PROJECT_STATUSES.some((status) => status === project.status);
  const contractor = access.position === 'external' &&
    (await findActiveProjectMemberForUser(db, userId, workspace.id))?.partyType === 'contractor';
  const manageStandards = can('project.archive.upload') ||
    (can('project.standard.view') && (await resolveTenantAccess(db, userId, access.tenantId))
      ?.permissions.includes('company.knowledge.manage'));
  return scoped.filter((tool) => {
    if (!can(tool.permission)) return false;
    if (['rectify', 'received_preview', 'received_download'].includes(tool.id)) return contractor;
    if (tool.id === 'standard_delete') return manageStandards;
    if (tool.id === 'weather_export' || tool.id === 'ledger_archive') {
      return writable && can('project.record.view') && can('project.archive.view') &&
        can(tool.id === 'ledger_archive' ? 'project.ledger.view' : 'project.home.view');
    }
    if (!writable && tool.kind === 'operation' && [
      '每日记录', '监理周报', '监理月报', '总监审批', '资料归档', '危大工程', '项目首页', '天气',
    ].includes(tool.group)) return false;
    return true;
  });
}

const ledgers = LEDGER_DEFINITIONS
  .filter((item) => item.source.kind !== 'files' && item.source.kind !== 'pending')
  .map(({ code, name, subTypes, folderCode }) => ({ code, name, subTypes, folderCode }));

export function manifest(tools: BusinessTool[]) {
  return {
    tools,
    labels: toolLabels(tools),
    hazards: tools.some((tool) => tool.id === 'hazards') ? HAZARD_TYPES : [],
    archiveFolders: tools.some((tool) => tool.id === 'archive_files' || tool.id === 'archive_upload')
      ? ARCHIVE_FOLDERS.map(({ name, code }) => ({ name, code, leaf: isLeafArchiveFolderCode(code) })) : [],
    knowledgeFolders: tools.some((tool) => ['standards', 'knowledge_files', 'platform_files'].includes(tool.id))
      ? KNOWLEDGE_FOLDERS : [],
    ledgers: tools.some((tool) => tool.id === 'ledger_records') ? ledgers : [],
  };
}

function inputFields(tool: BusinessTool): Fields {
  const fields: Fields = { ...tool.query, ...tool.body };
  for (const [, key] of tool.path.matchAll(/:(\w+)/gu)) {
    if (key && key !== 'pid') fields[key] = { type: 'string', required: true };
  }
  return fields;
}

// 身份确认、账号影响范围、富文本格式和文件均由本地表单收集，不能交给模型勾选。
const manual = new Set(['acknowledgeGlobalEffect', 'confirmEnableAccount', 'formatting', 'formUploads', 'rowSnapshot']);

function properties(fields: Fields): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(fields)) {
    if (manual.has(key)) continue;
    const item = field.fields ? { type: 'object', properties: properties(field.fields) } : { type: 'string' };
    const shape = field.type === 'list' || field.type === 'array'
      ? { type: 'array', items: item }
      : field.fields ? item : { type: field.type };
    result[key] = { ...shape, description: field.label ?? labelFor(key), enum: field.options };
  }
  return result;
}

const reference = z.object({
  rowNumber: z.number().int().min(1).max(1000).optional(),
  matchName: z.string().trim().min(1).max(200).optional(),
  continuePrevious: z.boolean().optional(),
});

export function modelTools(tools: BusinessTool[], conversation = false) {
  const references = conversation ? z.toJSONSchema(reference).properties : {};
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.id,
      description: `${tool.group} · ${tool.title}（${tool.kind === 'query' ? '查询' : '操作'}）`,
      parameters: { type: 'object', properties: { ...properties(inputFields(tool)), ...references }, additionalProperties: false },
    },
  }));
}

// 多步办理用一个函数描述整条流程，避免模型在第一次查询后停下等待业务数据。
export function workflowTool(tools: BusinessTool[]) {
  const catalog = modelTools(tools, true).map(({ function: tool }) =>
    `${tool.name} ${tool.description} ${JSON.stringify(tool.parameters.properties)}`);
  return {
    type: 'function',
    function: {
      name: 'prepare_workflow',
      description: '一次安排完整步骤。每步的 name 和 args 必须符合以下授权工具目录。\n' + catalog.join('\n'),
      parameters: {
        type: 'object', additionalProperties: false, required: ['steps'],
        properties: {
          steps: {
            type: 'array', minItems: 1, maxItems: 6,
            items: {
              type: 'object', additionalProperties: false, required: ['name', 'args'],
              properties: {
                name: { type: 'string', enum: tools.map((tool) => tool.id) },
                args: { type: 'object', description: '本步参数对象，含用户指定的字段、matchName 或 rowNumber。未知参数省略。' },
              },
            },
          },
        },
      },
    },
  };
}

const workflowSchema = z.object({
  steps: z.array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()) }).strict()).min(1).max(6),
}).strict();

export function workflowCalls(input: string) {
  try {
    const parsed = workflowSchema.safeParse(JSON.parse(input));
    if (!parsed.success) return null;
    return parsed.data.steps.map((step) => ({ name: step.name, arguments: JSON.stringify(step.args) }));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const recordTypes = DAILY_RECORD_GROUP_MODULES.map((group) => {
  const forms = group.subTypes.map((item) => {
    const schema = z.toJSONSchema(item.schema, { io: 'input', unrepresentable: 'any' });
    return `${item.code} ${item.label}(${Object.keys(schema.properties ?? {}).join(',')})`;
  });
  return `${group.code} ${group.label}：${forms.join('、')}`;
}).join('\n');

export function businessPrompt(
  tools: BusinessTool[],
  level: Workspace['scope'],
  tab?: { groupCode: string; subType: string },
  conversation = false,
  previous?: { id: string; pending: boolean; count: number },
) {
  const scope = { platform: '平台', tenant: '公司', project: '项目' }[level];
  const canFill = tools.some((tool) => tool.id === 'record_create');
  return [
    `你是岚云监理管理系统的小梦。当前在${scope}级，今天是 ${localDateInUtc8()}（北京时间）。`,
    conversation
      ? '你只做意图识别和表单预填。每个工具仅代表选择一张表单，不会执行写入，你也不会收到工具响应。系统自动执行查询。写入全部要用户在本地核对、补齐和点击确认。'
      : '用户要求查询或办理系统业务时，调用一个最匹配的授权工具生成待核对表单。工具只提供建议，你看不到结果，不能声称已查询、保存或提交。',
    conversation ? '引用上一步结果时，按用户指定的“第几条”填 rowNumber（从1开始），按名称精确选择填 matchName。没有明确对象时不要擅选第一条。追加同一查询条件或补填同一表单设 continuePrevious=true，换任务勿沿用。' : '',
    previous?.pending ? '用户在回答上一步追问时，调用同一个表单，continuePrevious 设为 true，只返回本次新增或更正的字段。原值由本地保留，不要重填编号、审核版本、身份快照或确认标记。用户明确改办其他业务时才切换工具。' : '',
    previous ? `上一步是 ${previous.id}，${previous.pending ? '等待用户补充或确认，补充时调用同一工具' : '已完成，本页有' + previous.count + '条结果'}。用户在聊天中说确认不能替代确认按钮。` : '',
    '没有合适工具时解释范围限制或追问。缺少必填字段也应先打开工具，让用户在表单补齐。不得编造现场事实、ID、审核版本、日期或授权。金额单位分需从元准确换算。',
    '仅使用当前授权的工具。用户只要求讲解、示例或起草文字时，不发起办理。',
    tab ? `当前每日记录页选中 groupCode=${tab.groupCode}、subType=${tab.subType}。此处的日报指每日记录。优先按用户明确说的分类填写，否则沿用当前分类。` : '',
    canFill ? '填写每日记录用 record_create。用户继续补充现场情况时合并同一条记录的事实，重新预填。不要按个人工作总结追问。没有指定日期时默认今天，未明确要求提交审批时选择 draft。仅使用用户提供的事实预填 content，未说明的天气和安全结论留空。字段直接放在 content 中，不以分组或子类再包一层。工程施工进展使用 constructionPart、workName、progressDescription。' : '',
    '平台重置密码只适用于启用中的公司管理员。用户未指定可选角色时省略 roleCode，不得替换成其他角色。新增单位并开通首位联系人时用 firstContact.name 和 firstContact.phone。',
    tools.some((t) => t.id === 'projects_close') ? '明确要求批量申请项目结束或办结必须用 projects_close 并填写 ids，即使列表里仅有一个编号。普通单个项目申请结束、办结、重开使用 project_transition。批量申请结束不等于最终办结。' : '',
    tools.some((t) => t.id === 'members_delete') ? '删除单个成员用 member_delete，只有明确批量删除才用 members_delete。' : '',
    '日期用 YYYY-MM-DD。办理业务时不要输出代码或链接。金额按参数的元或分填写，监理费进度款是元，不能填百分比。',
    conversation ? [
      '选择规则：先确定用户的最终意图。单个意图严格只返回一个对应最终目标的工具。即使是删除、停用、修改、上传、审批或重置密码，也必须直接选择该操作表单，不要自行先查详情、版本、权限、目录或候选项。',
      '参数不全时立即返回目标函数并省略未知参数，允许空对象。由系统自动追问和补齐。编号就是对应的对象ID。禁止因字段缺失、风险或需要确认而改选查询工具。',
      '只有用户明确要求多件事（如先查询再修改）才按顺序一次返回多个调用，最多6个。仅知道对象名称需要查找时，一并返回列表查询和目标工具，用 matchName 衔接，不能只返回前置查询。',
      '一句话跨业务时只列出用户要求的步骤。先查询再办理只列两步，系统会按真实回执核对结果。仅当用户明确要求回查时再列回查步骤，优先用详情工具并省略待返回的编号。删除后不能再查已删除的对象详情。整理、核对、等待用户确认不单列工具。后一项依赖前一步时省略未知 ID，不要用占位符。',
      '按名称修改时，列表按原名称过滤，操作只传明确修改的字段，matchName 填原名称，不要当成修改后的名称。未指定序号不要传 rowNumber。两个不同的写入操作各调用一次，不要重复同一个办理步骤。',
      '“列出目录里的文档、规范文件”意图是文件列表，缺少目录编码时选择文件列表工具并留空目录。“有哪些目录”才选择目录工具。上传只选对应的上传表单。',
      '工程进度比例 ratio 使用0到100的数字字符串，不带百分号。台账按台账名称映射 code，不能把它当对象ID。',
      '上下文中的“第一条”用 rowNumber=1，禁止填写猜测的对象ID。仅对明确要继续的任务沿用参数。',
    ].join('\n') : '若仅有对象名称而缺少 ID，先选对应的列表查询。',
    tools.some((t) => t.id === 'records') ? `查询每日记录用 records。每日记录 groupCode、subType 和 content 可用字段：\n${recordTypes}` : '',
    conversation && tools.some((t) => t.id === 'report_source')
      ? '要求把已通过的每日记录汇总填入周报或月报时，第一步用 report_source(kind,from,to)，第二步用 weekly_create 或 monthly_create，第三步如需回查用 weekly_detail 或 monthly_detail。不要再调用 records。周期一致，未明确提交时 action=draft。汇总字段由本地从真实素材填入，禁止写占位文字、推测工作和计划。'
        + '查询台账明细后归档用 ledger_records、ledger_archive，回查归档用 archive_files，保留相同的台账、子类与日期，归档目录由本地确定。' : '',
    tools.some((t) => t.id === 'hazard_upload')
      ? '危大资料 uploadItem：' + HAZARD_UPLOAD_ITEMS.map((item) => `${item.key} ${item.label}`).join('，')
        + '。未指定资料类别时省略 uploadItem。' : '',
    tools.some((t) => t.id === 'knowledge_upload' || t.id === 'platform_upload')
      ? '知识库目录 folderCode：' + KNOWLEDGE_FOLDERS.filter((f) => level === 'platform' || f.code !== 'kb270')
        .map((f) => `${f.code} ${f.name}`).join('，') + '。未指定目录时不要代选。' : '',
    tools.some((t) => t.id === 'archive_files') ? '资料目录 folder 或 folderCode：监理日志质量 f88、安全 f89、监理周报 f26、监理月报 f27、项目照片 f21。' : '',
    tools.some((t) => t.id === 'ledgers') ? ledgers.map((l) => `${l.code} ${l.name}`).join('，') : '',
  ].filter(Boolean).join('\n');
}

function candidateValue(value: unknown, field: ToolField): unknown {
  if (value === undefined || value === null) return undefined;
  if (field.options && !field.options.some((item) => item === value)) return undefined;
  if (field.type === 'list') return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined;
  if (field.type === 'array') {
    return Array.isArray(value) ? value.map((v) => candidateFields(v, field.fields ?? {})) : undefined;
  }
  if (field.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    // 每日记录正文的动态字段由对应子表单按字段定义读取、校验和重组。
    return field.fields ? candidateFields(value, field.fields) : value;
  }
  return typeof value === field.type ? value : undefined;
}

function candidateFields(raw: unknown, fields: Fields) {
  const values: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return values;
  for (const [key, field] of Object.entries(fields)) {
    if (manual.has(key) || !Object.hasOwn(raw, key)) continue;
    const value = candidateValue(Reflect.get(raw, key), field);
    if (value !== undefined) values[key] = value;
  }
  return values;
}

const roleNames: Record<string, RegExp> = {
  company_user: /普通用户|普通员工|普通成员|company_user/u,
  company_special: /特殊用户|特殊员工|特殊成员|company_special/u,
  company_readonly: /只读|company_readonly/u,
  company_admin: /公司管理员|company_admin/u,
};

export function makePlan(
  tools: readonly BusinessTool[], call: { name: string; arguments: string }, conversation = false, userText = '',
) {
  const tool = tools.find((item) => item.id === call.name);
  if (!tool) return null;
  try {
    const raw: unknown = JSON.parse(call.arguments);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const selection = reference.safeParse(conversation ? raw : {});
    if (!selection.success) return null;
    const args = candidateFields(raw, inputFields(tool));
    // 模型补填姓名、电话时可能擅自替换角色。未明确指定的角色由本地追问，不能降级代选。
    if (typeof args.roleCode === 'string' && !roleNames[args.roleCode]?.test(userText)) delete args.roleCode;
    if (tool.id === 'tenant_create' && /^(?:请|帮我)?(?:新增|新建|创建|开通)(?:一家|一个)?(?:测试)?监理公司[。！]?$/u.test(userText)) {
      delete args.name;
    }
    if (tool.id === 'hazard_create' || tool.id === 'hazard_edit') {
      // 按用户给出的完整条目还原字典原文，避免模型改动括号或空格后无法选中。
      const normalize = (value: string) => value.normalize('NFKC').replace(/\s/gu, '');
      const text = normalize(userText);
      const matches = HAZARD_TYPES
        .filter((category) => args.category === undefined || category.value === args.category)
        .flatMap((category) => category.children
          .filter((item) => text.includes(normalize(item.value)))
          .map((item) => ({ category: category.value, content: item.value, isSuperDanger: item.is_super_danger })));
      if (matches.length === 1) Object.assign(args, matches[0]);
    }
    if (tool.id === 'hazard_upload') {
      const matches = HAZARD_UPLOAD_ITEMS.filter((item) => userText.includes(item.label.replace(/上传$/u, '')));
      if (matches.length === 1) args.uploadItem = matches[0]!.key;
      else if (matches.length > 1) delete args.uploadItem;
    }
    if (tool.id.endsWith('contact_edit') && Array.isArray(args.projectIds)) {
      const explicit = args.projectIds.length ? args.projectIds.every((id) => userText.includes(id))
        : /清空|取消全部|移除全部|撤销全部|全部取消|全部移除|全部撤销/u.test(userText);
      if (!explicit) delete args.projectIds;
    }
    if ((tool.id === 'record_create' || tool.id === 'record_edit') &&
      typeof args.subType === 'string' && args.content && typeof args.content === 'object') {
      // 部分模型会在正文外再套一层子类名称。只展开唯一且匹配当前子类的对象。
      const child = Reflect.get(args.content, args.subType);
      if (Object.keys(args.content).length === 1 && Object.hasOwn(args.content, args.subType) &&
        child && typeof child === 'object' && !Array.isArray(child)) args.content = child;
    }
    return { id: tool.id, args, ...selection.data };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

type Plan = NonNullable<ReturnType<typeof makePlan>>;

// 有些模型把工具当作要等待结果的调用，只给出开头的查询。这里只补足用户明确要求、
// 且能由本地查询唯一确定的步骤。补出的工具仍须校验权限和参数，写入仍需逐步确认。
export function completeWorkflow(tools: BusinessTool[], plans: Plan[], text: string) {
  if (!plans.length || /不(?:要|用|必|需)|无需|禁止|暂不|别|仅查|只查|取消|如果|是否|如何|怎么|示例/u.test(text)) return plans;
  const first = plans[0]!;
  const additions: { name: string; args: Record<string, unknown> }[] = [];
  const readBack = /回查|核查结果|查看刚.{0,8}详情/u.test(text);
  // 对同一对象的“先查详情、再办理”，模型有时多列一次原查询。删除后重复查询会产生误报。
  const action = plans[1];
  const last = plans[2];
  if (plans.length === 3 && action && last?.id === first.id && first.id.endsWith('_detail') &&
      tools.some((tool) => tool.id === action.id && tool.kind === 'operation') &&
      !readBack && !/(?:最后|之后|完成后|再次|然后|再|并)(?:请|帮我)?(?:查|看|核对|检查|确认|打开)/u.test(text) &&
      !last.rowNumber && !last.matchName &&
      Object.entries(last.args).every(([key, value]) => first.args[key] === value)) {
    return plans.slice(0, 2);
  }
  if (first.id === 'report_source' && /每日记录/u.test(text) && /整理|汇总|填入|生成/u.test(text)) {
    const weekly = text.includes('周报');
    if (weekly === text.includes('月报')) return plans;
    const kind = weekly ? 'weekly' : 'monthly';
    const write = kind + '_create';
    if (plans.length === 1 && /暂存|存为草稿|提交审批/u.test(text)) {
      additions.push({ name: write, args: { action: text.includes('提交审批') ? 'submit' : 'draft' } });
    }
    if (readBack && (additions.length || (plans.length === 2 && plans[1]?.id === write))) {
      additions.push({ name: kind + '_detail', args: {} });
    }
  } else if (first.id === 'ledger_records' && /生成.{0,12}归档|再.{0,24}归档/u.test(text)) {
    if (plans.length === 1) additions.push({ name: 'ledger_archive', args: {} });
    if (readBack && (plans.length === 1 || (plans.length === 2 && plans[1]?.id === 'ledger_archive'))) {
      additions.push({ name: 'archive_files', args: {} });
    }
  } else if (first.id === 'members' && /角色.{0,3}(?:改|设|调整|变更)(?:成|为)/u.test(text)) {
    const roles = Object.keys(roleNames).filter((code) => roleNames[code]!.test(text));
    if (roles.length === 1 && plans.length === 1) additions.push({ name: 'member_role', args: { roleCode: roles[0] } });
    if (readBack && (additions.length || (plans.length === 2 && plans[1]?.id === 'member_role'))) {
      additions.push({ name: 'member_detail', args: {} });
    }
  }
  for (const { name, args } of additions) {
    const step = makePlan(tools, { name, arguments: JSON.stringify(args) }, true, text);
    if (!step || Object.keys(args).some((key) => step.args[key] !== args[key])) return null;
    plans.push(step);
  }
  return plans;
}
